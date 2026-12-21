import assert from 'node:assert/strict'
import {
  DAEMON_PATH,
  HEARTBEAT_MS,
  parseDaemonMessage,
  PROTOCOL_VERSION,
  type CoreMessage,
  type DaemonHealth,
} from '../../shared/src/daemon-protocol.ts'

// Stand in for core on the container's loopback interface. The real daemon
// must start, introduce itself, and answer a health RPC without external access.
const token = 'sandbox-ci-smoke'
const health = Promise.withResolvers<void>()
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request, server) {
    if (new URL(request.url).pathname === DAEMON_PATH && server.upgrade(request)) return
    return new Response(null, { status: 404 })
  },
  websocket: {
    message(socket, raw) {
      try {
        assert.ok(typeof raw === 'string', 'Expected a text frame')
        const message = parseDaemonMessage(raw)
        assert.ok(message, 'Expected a valid daemon message')
        const send = (reply: CoreMessage) => socket.send(JSON.stringify(reply))

        if (message.type === 'hello') {
          assert.equal(message.token, token)
          assert.equal(message.protocol, PROTOCOL_VERSION)
          send({ type: 'welcome', sandboxId: 'ci', heartbeatMs: HEARTBEAT_MS })
          send({ type: 'request', id: 'ci-health', method: 'health' })
        } else if (message.type === 'response' && message.id === 'ci-health') {
          assert.ok(message.ok, 'Expected a successful daemon health response')
          const result = message.result as Partial<DaemonHealth> | null
          assert.equal(result?.protocol, PROTOCOL_VERSION)
          assert.equal(result?.platform, 'linux')
          assert.equal(result?.arch, 'x64')
          health.resolve()
        }
      } catch (error) {
        health.reject(error)
      }
    },
  },
})

const daemon = Bun.spawn(['/usr/local/bin/lunal-daemon'], {
  env: { ...process.env, LUNAL_URL: `http://127.0.0.1:${server.port}`, LUNAL_TOKEN: token },
  stdout: 'inherit',
  stderr: 'inherit',
})
const timeout = setTimeout(() => health.reject(new Error('Daemon health check timed out')), 10_000)

try {
  await Promise.race([
    health.promise,
    daemon.exited.then((code) => {
      throw new Error(`Daemon exited before reporting health (exit code ${code})`)
    }),
  ])
  console.log('Sandbox daemon handshake and health check passed')
} finally {
  clearTimeout(timeout)
  daemon.kill('SIGKILL')
  await daemon.exited
  await server.stop(true)
}
