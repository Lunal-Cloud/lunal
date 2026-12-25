import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { afterAll, expect, test, vi } from 'vitest'

/* DAEMON_DIR: sandboxes get the daemon built on this machine, over this server. */

const folder = mkdtempSync(join(tmpdir(), 'lunal-daemon-'))
writeFileSync(join(folder, 'lunal-daemon-linux-x64'), 'built here')
const app = express()
const server = createServer(app)
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `127.0.0.1:${(server.address() as AddressInfo).port}`
process.env.DAEMON_DIR = folder
process.env.SANDBOX_API_URL = `ws://${base}`

vi.mock('../src/lib/crypto.js', () => ({ verifyDaemonToken: async (token: string) => (token === 'test' ? { status: 'RUNNING' } : null) }))
vi.mock('../src/lib/prisma.js', () => ({ prisma: {} }))
const { daemonBinaryRouter, daemonManifest } = await import('../src/services/daemon-binary.js')
app.use('/daemon', daemonBinaryRouter)

afterAll(() => {
  server.close()
  rmSync(folder, { recursive: true, force: true })
})

test('a sandbox downloads the binary built here, matching its hash', async () => {
  const manifest = await daemonManifest()
  expect(Object.keys(manifest!.sha256)).toEqual(['linux-x64'])
  const ask = (token: string) => fetch(`http://${base}/daemon/binary/linux-x64`, { headers: { authorization: `Bearer ${token}` } })
  expect((await ask('wrong')).status).toBe(401)
  const link = await (await ask('test')).text()
  const body = Buffer.from(await (await fetch(link)).arrayBuffer())
  expect(createHash('sha256').update(body).digest('hex')).toBe(manifest!.sha256['linux-x64'])
})

test('nothing else in the folder can be had', async () => {
  writeFileSync(join(folder, 'secret'), 'no')
  expect((await fetch(`http://${base}/daemon/local/secret`)).status).toBe(404)
  expect((await fetch(`http://${base}/daemon/local/..%2Fsecret`)).status).toBe(404)
})
