import assert from 'node:assert/strict'
import { act, openPage, screenSize, screenshot, shownSize } from '../../daemon/src/desktop.ts'
import { registerDesktopLinks } from '../../daemon/src/desktop-direct.ts'
import { serveTerminals } from '../../daemon/src/direct.ts'
import { Rpc } from '../../daemon/src/rpc.ts'

// The daemon's desktop tools on the image's own screen, browser and input:
// open a page that is one big button, look at it, click it, type in it.
const clicked = Promise.withResolvers<void>()
const typed = Promise.withResolvers<void>()
const opened = Promise.withResolvers<void>()
const page = `<body style="margin:0;height:100vh;background:#0a0"><script>
  onload = () => fetch('/opened')
  onclick = () => fetch('/clicked')
  let keys = ''
  onkeydown = (event) => (keys += event.key).includes('hi') && fetch('/typed')
</script>`
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/opened') opened.resolve()
    if (pathname === '/clicked') clicked.resolve()
    if (pathname === '/typed') typed.resolve()
    return new Response(page, { headers: { 'content-type': 'text/html' } })
  },
})
const within = <T,>(what: string, promise: Promise<T>, ms = 30_000) =>
  Promise.race([promise, Bun.sleep(ms).then(() => Promise.reject(new Error(`Timed out: ${what}`)))])

// As core starts it (core/src/services/desktop-service.ts).
const screen = Bun.spawn(
  [
    'bash',
    '-c',
    `printf 'smoke\\nsmoke\\n' | kasmvncpasswd -u smoke -w /tmp/kasmpasswd >/dev/null 2>&1
exec Xvnc :99 -geometry 1600x1000 -depth 24 -interface 127.0.0.1 -websocketPort 6901 -httpd /usr/share/kasmvnc/www \\
  -sslOnly 0 -SecurityTypes None -KasmPasswordFile /tmp/kasmpasswd -AlwaysShared -nolisten tcp`,
  ],
  { stdout: 'inherit', stderr: 'inherit' },
)
let exited: number | null = null
void screen.exited.then((code) => (exited = code))
try {
  let size: Awaited<ReturnType<typeof screenSize>> | null = null
  let last: unknown = null
  const until = Date.now() + 30_000
  while (!size && exited === null && Date.now() < until) {
    size = await screenSize().catch((error: unknown) => ((last = error), Bun.sleep(200).then(() => null)))
  }
  if (!size) {
    // What the screen said, for whoever reads the log.
    const probe = Bun.spawnSync(['bash', '-c', 'DISPLAY=:99 xdpyinfo 2>&1 | head -5; ls -la /tmp/.X11-unix 2>&1; pgrep -a Xvnc; id'])
    console.error(
      `No screen: ${exited === null ? 'Xvnc still running' : `Xvnc exited with ${exited}`}; last: ${last instanceof Error ? last.message : String(last)}\n${probe.stdout}`,
    )
  }
  assert.deepEqual(size, { width: 1600, height: 1000 })
  await openPage(`http://127.0.0.1:${server.port}`)
  await within('the page opening', opened.promise)
  await Bun.sleep(1000)
  const { base64, shown } = await screenshot()
  assert.deepEqual(shown, shownSize({ width: 1600, height: 1000 }))
  const image = Buffer.from(base64, 'base64')
  assert.ok(image.length > 1000 && image[0] === 0xff && image[1] === 0xd8, 'Expected a JPEG of the screen')
  await act({ type: 'click', x: 400, y: 400 })
  await within('the click', clicked.promise)
  await act({ type: 'type', text: 'hi' })
  await within('the typing', typed.promise)
  console.log('Desktop screenshot, click and typing passed')

  // The stream straight to a browser: the screen's own greeting, past its password, for a link's token only.
  const rpc = new Rpc()
  registerDesktopLinks(rpc)
  const port = serveTerminals('smoke-token')
  const authorization = `Basic ${Buffer.from('smoke:smoke').toString('base64')}`
  const link = await rpc.call('desktop.link', { port: 6901, authorization, ttlMs: 60_000 })
  assert.ok(link.ok)
  const greeting = (path: string) =>
    new Promise<string>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, ['binary'])
      socket.binaryType = 'arraybuffer'
      socket.onmessage = (event) => (resolve(Buffer.from(event.data as ArrayBuffer).toString()), socket.close())
      socket.onerror = () => resolve('refused')
    })
  assert.match(await within('the stream', greeting((link.result as { path: string }).path)), /^RFB /)
  assert.equal(await within('the refusal', greeting('/desktop/wrong')), 'refused')
  console.log('Desktop stream straight from the daemon passed')
} finally {
  screen.kill('SIGKILL')
  await server.stop(true)
}
process.exit(0)
