/*
 * The viewer the web app frames for a Windows screen: draws the video, sends
 * the mouse and keyboard, and keeps the two clipboards alike. It tells the page
 * framing it how its connection goes the way KasmVNC's viewer does
 * (connection_state, disconnectrx, clipboardsnd). Messages: protocol.ts.
 */

const SCRIPT = String.raw`
const FRAME = 1, CONFIG = 2, CURSOR = 3, DRAWN = 1, KEY = 4, MOUSE = 5, CLIPBOARD = 6
const canvas = document.querySelector('canvas')
const context = canvas.getContext('2d', { alpha: false, desynchronized: true })
const mac = /Mac|iPhone|iPad/.test(navigator.platform)
const tell = (action, value) => parent !== window && parent.postMessage({ action, value }, '*')
const encoder = new TextEncoder(), text = new TextDecoder()

let socket = null, decoder = null, drawn = false, failures = 0
const send = (bytes) => { if (socket && socket.readyState === 1) socket.send(bytes) }
const withText = (kind, value) => { const data = encoder.encode(value); const out = new Uint8Array(1 + data.length); out[0] = kind; out.set(data, 1); return out }

// ── The picture ──
const show = (frame) => {
  if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
    canvas.width = frame.displayWidth
    canvas.height = frame.displayHeight
    fit()
  }
  context.drawImage(frame, 0, 0)
  // The number it was sent with: the server lets only so much be on its way.
  const ack = new DataView(new ArrayBuffer(5))
  ack.setUint8(0, DRAWN)
  ack.setUint32(1, frame.timestamp)
  frame.close()
  send(ack.buffer)
  if (drawn) return
  drawn = true
  failures = 0
  tell('connection_state', 'connected')
}
const configure = (avcc) => {
  if (decoder && decoder.state !== 'closed') decoder.close()
  const hex = (at) => avcc[at].toString(16).padStart(2, '0')
  decoder = new VideoDecoder({ output: show, error: () => socket.close() })
  decoder.configure({ codec: 'avc1.' + hex(1) + hex(2) + hex(3), description: avcc, optimizeForLatency: true })
}
/** As big as fits, on whole pixels, never bigger than it is unless there's room for the whole of it. */
const fit = () => {
  const scale = Math.min(innerWidth / canvas.width, innerHeight / canvas.height)
  canvas.style.width = Math.round(canvas.width * scale) + 'px'
  canvas.style.height = Math.round(canvas.height * scale) + 'px'
}
addEventListener('resize', fit)

// ── The connection ──
/** The stream straight from the sandbox, when core found a way; else it comes the way this page did. */
const direct = /^wss?:/.test(new URLSearchParams(location.search).get('direct') ?? '') ? new URLSearchParams(location.search).get('direct') : null
const connect = () => {
  drawn = false
  const url = new URL(direct ?? 'websockify', location.href)
  if (!direct) url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  socket = new WebSocket(url)
  socket.binaryType = 'arraybuffer'
  socket.onmessage = ({ data }) => {
    const bytes = new Uint8Array(data)
    if (bytes[0] === FRAME) {
      if (!decoder || decoder.state !== 'configured') return
      const timestamp = new DataView(data).getUint32(2)
      decoder.decode(new EncodedVideoChunk({ type: bytes[1] ? 'key' : 'delta', timestamp, data: bytes.subarray(6) }))
    } else if (bytes[0] === CONFIG) configure(bytes.slice(1))
    else if (bytes[0] === CURSOR) canvas.style.cursor = text.decode(bytes.subarray(1))
    else if (bytes[0] === CLIPBOARD) {
      known = text.decode(bytes.subarray(1))
      navigator.clipboard?.writeText(known).catch(() => {})
    }
  }
  socket.onclose = () => {
    pressed.clear()
    // The page framing this has the other way: it takes over.
    if (direct) tell('connection_state', 'reconnecting')
    if (++failures > 5) return tell('disconnectrx')
    tell('connection_state', 'connecting')
    setTimeout(connect, Math.min(4000, 250 * 2 ** failures))
  }
}

// ── The mouse ──
let last = { x: 0, y: 0, buttons: 0 }, wheelX = 0, wheelY = 0, wheelTimer = null
const mouse = (x = 0, y = 0) => {
  const data = new DataView(new ArrayBuffer(10))
  data.setUint8(0, MOUSE)
  data.setUint8(1, last.buttons)
  data.setUint16(2, last.x)
  data.setUint16(4, last.y)
  data.setInt16(6, x)
  data.setInt16(8, y)
  send(data.buffer)
}
const point = (event) => {
  const box = canvas.getBoundingClientRect()
  const part = (at, size) => Math.round(Math.max(0, Math.min(1, at / size)) * 65535)
  last = { x: part(event.clientX - box.left, box.width), y: part(event.clientY - box.top, box.height), buttons: event.buttons & 7 }
  mouse()
}
canvas.addEventListener('pointermove', point)
canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId)
  canvas.focus()
  point(event)
  event.preventDefault()
})
canvas.addEventListener('pointerup', point)
canvas.addEventListener('pointercancel', (event) => { last.buttons = 0; mouse() })
addEventListener('contextmenu', (event) => event.preventDefault())
canvas.addEventListener('wheel', (event) => {
  event.preventDefault()
  // Lines and pages as pixels; Windows counts 120 to a notch, which browsers call 100 pixels.
  const unit = [1, 33, 800][event.deltaMode] * 1.2
  wheelX += event.deltaX * unit
  wheelY -= event.deltaY * unit
  wheelTimer ??= requestAnimationFrame(() => {
    const limit = (value) => Math.max(-32000, Math.min(32000, Math.trunc(value)))
    const x = limit(wheelX), y = limit(wheelY)
    wheelX -= x
    wheelY -= y
    wheelTimer = null
    if (x || y) mouse(x, y)
  })
}, { passive: false })

// ── The clipboard ──
let known = null
/** This computer's clipboard to the sandbox's, where the browser lets it be read without asking each time. */
const copyUp = async () => {
  try {
    const { state } = await navigator.permissions.query({ name: 'clipboard-read' })
    if (state === 'denied') return
    const value = await navigator.clipboard.readText()
    if (!value || value === known) return
    known = value
    const message = withText(CLIPBOARD, value)
    if (message.length <= 1048577) send(message)
  } catch {}
}
addEventListener('message', ({ source, data }) => {
  if (source !== parent || data?.action !== 'clipboardsnd' || typeof data.value !== 'string') return
  known = data.value
  const message = withText(CLIPBOARD, known)
  if (message.length <= 1048577) send(message)
})

// ── The keyboard ──
/** Keys down, by code. */
const pressed = new Map()
/** Keys go in order, also while one waits for the clipboard. */
let turn = Promise.resolve()
const later = (fn) => { turn = turn.then(fn).catch(() => {}) }
const key = (down, code, name, typed = false) => {
  const codeBytes = encoder.encode(code), nameBytes = encoder.encode(name)
  const out = new Uint8Array(4 + codeBytes.length + nameBytes.length)
  out.set([KEY, down ? 1 : 0, typed ? 1 : 0, codeBytes.length])
  out.set(codeBytes, 4)
  out.set(nameBytes, 4 + codeBytes.length)
  send(out)
}
/** A Mac's Command is Ctrl there: the shortcuts people know. */
const COMMAND = { MetaLeft: 'ControlLeft', MetaRight: 'ControlRight' }
const named = (event) => (mac && COMMAND[event.code] ? { code: COMMAND[event.code], name: 'Control' } : { code: event.code, name: event.key })
const letGo = (code) => {
  const name = pressed.get(code)
  if (name === undefined) return
  pressed.delete(code)
  later(() => key(false, code, name))
}
addEventListener('keydown', (event) => {
  if (event.isComposing || !event.code) return
  event.preventDefault()
  const { code, name } = named(event)
  // What Option or AltGr made is only a character.
  const typed = [...event.key].length === 1 && (event.getModifierState('AltGraph') || (mac && event.altKey && !event.metaKey && !event.ctrlKey))
  pressed.set(code, name)
  if (event.code === 'KeyV' && (event.ctrlKey || event.metaKey)) later(() => Promise.race([copyUp(), new Promise((done) => setTimeout(done, 300))]))
  later(() => key(true, code, name, typed))
})
addEventListener('keyup', (event) => {
  event.preventDefault()
  const { code } = named(event)
  letGo(code)
  // A Mac says nothing of the other keys let go while Command was down.
  if (mac && COMMAND[event.code]) for (const other of [...pressed.keys()]) letGo(other)
})
addEventListener('blur', () => {
  for (const code of [...pressed.keys()]) letGo(code)
})

if (!('VideoDecoder' in window)) tell('disconnectrx')
else {
  tell('connection_state', 'connecting')
  connect()
  canvas.focus()
  addEventListener('focus', () => canvas.focus())
}
`

export const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Desktop</title>
<style>
  html, body { height: 100%; margin: 0; background: #000; overflow: hidden }
  body { display: grid; place-items: center }
  canvas { display: block; outline: none; touch-action: none }
</style>
<canvas tabindex="0" width="16" height="10"></canvas>
<script>${SCRIPT}</script>
</html>
`
