import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { WebSocketServer } from 'ws'

/* Each provider's URL for the daemon's port, and the check that one carries WebSockets before a browser gets it. */

const sdk = vi.hoisted(() => ({
  tensorlake: { info: vi.fn(), update: vi.fn() },
  superserve: { publishPreviewPort: vi.fn(async () => {}), getPreviewUrl: (port: number) => `https://${port}-box.superserve.example` },
  northflank: { get: vi.fn(), update: vi.fn(async (_: unknown) => ({})) },
  boat: vi.fn(async (_: unknown) => ({ url: 'https://box-47680.on.boat.example' })),
  codesandbox: vi.fn(async (..._args: unknown[]) => ({ token: 'tok', sandboxId: 'box' })),
}))
vi.mock('@tensorlakeai/tensorlake', async (original) => ({
  ...(await original<object>()),
  Sandbox: { connect: async () => sdk.tensorlake },
}))
vi.mock('@superserve/sdk', async (original) => ({ ...(await original<object>()), Sandbox: { connect: async () => sdk.superserve } }))
vi.mock('@northflank/js-client', () => ({
  ApiClientInMemoryContextProvider: class {
    async addContext() {}
  },
  ApiClient: class {
    get = { service: { ports: sdk.northflank.get } }
    update = { service: { ports: sdk.northflank.update } }
  },
}))
// Its SDK takes hold of fetch as it loads, so a stand-in for that wouldn't be used.
vi.mock('@boatdev/sdk', async (original) => ({
  ...(await original<object>()),
  BoatApi: class {
    hostPort = sdk.boat
  },
}))
vi.mock('@codesandbox/sdk', async (original) => ({
  ...(await original<object>()),
  CodeSandbox: class {
    hosts = {
      createToken: sdk.codesandbox,
      getUrl: (token: { token: string }, port: number) => `https://box-${port}.csb.app?preview_token=${token.token}`,
    }
  },
}))

const { getProvider } = await import('../src/sandbox/registry.ts')
const { socketOpens } = await import('../src/lib/socket-probe.ts')
const { daemonSocketUrl } = await import('../src/services/sandbox-service.ts')

const PORT = 47680
const urlFrom = (provider: string) => getProvider(provider)!.getBrowserUrl!({ apiKey: 'key', projectId: 'p', workspace: 'w' }, 'box', PORT)

/** Answers each request by `METHOD path`, in turn where there's a list; anything else is a 404. */
const answering = (answers: Record<string, unknown[]>) => {
  const sent: { call: string; body?: unknown }[] = []
  vi.stubGlobal('fetch', async (input: URL | string | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const call = `${init.method ?? 'GET'} ${url.pathname}${url.search}`
    sent.push({ call, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) })
    const left = answers[call]
    if (!left?.length) return Response.json({ error: { code: 'not_found', message: 'No such thing.' } }, { status: 404 })
    return Response.json(left.length > 1 ? left.shift() : left[0])
  })
  return sent
}
const posts = (sent: { call: string }[]) => sent.filter(({ call }) => call.startsWith('POST'))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('opens the daemon’s port once, and finds it again', () => {
  test('Instabox', async () => {
    const sent = answering({ 'POST /v1/machines/box/ports': [{ url: 'https://47680-box.example' }] })
    await expect(urlFrom('instabox')).resolves.toEqual({ url: 'https://47680-box.example' })
    expect(sent[0]!.body).toEqual({ port: PORT, name: 'Lunal', access: 'public' })
  })

  test('Agent37', async () => {
    const open = { port: PORT, url: 'https://slug.agent37.example' }
    const sent = answering({
      'GET /v1/instances/box': [
        { id: 'box', status: 'running' },
        { id: 'box', status: 'running', public_ports: [open] },
      ],
      'POST /v1/instances/box/public-ports': [open],
    })
    await expect(urlFrom('agent37')).resolves.toEqual({ url: open.url })
    await expect(urlFrom('agent37')).resolves.toEqual({ url: open.url })
    expect(posts(sent)).toHaveLength(1)
  })

  test('Boat', async () => {
    await expect(urlFrom('boat')).resolves.toEqual({ url: 'https://box-47680.on.boat.example' })
    expect(sdk.boat).toHaveBeenCalledWith({ sandboxId: 'box', hostPortRequest: { port: PORT, _public: true, title: 'Lunal' } })
  })

  test('Freestyle, whose other rules are left alone', async () => {
    const other = { domain: 'mine.style.dev', source: { public: true }, destination: { vmId: 'box', port: 3000 } }
    const ours = { domain: 'lunal-1.style.dev', source: { public: true }, destination: { vmId: 'box', port: PORT } }
    const sent = answering({ 'GET /v5/tls?vmId=box': [{ rules: [other] }, { rules: [other, ours] }], 'POST /v5/tls': [{}] })
    const made = await urlFrom('freestyle')
    expect(made!.url).toMatch(/^https:\/\/lunal-[0-9a-f]{20}\.style\.dev$/)
    expect(posts(sent)[0]).toMatchObject({
      body: { action: 'allow', domain: new URL(made!.url).host, destination: { vmId: 'box', port: PORT } },
    })
    await expect(urlFrom('freestyle')).resolves.toEqual({ url: 'https://lunal-1.style.dev' })
    expect(posts(sent)).toHaveLength(1)
  })

  test('Morph', async () => {
    const service = { name: 'lunal', port: PORT, url: 'https://lunal-box.morph.example' }
    const sent = answering({
      'GET /api/instance/box': [{ id: 'box' }, { id: 'box', networking: { http_services: [service] } }],
      'POST /api/instance/box/http': [{}],
    })
    await expect(urlFrom('morph')).resolves.toEqual({ url: service.url })
    await expect(urlFrom('morph')).resolves.toEqual({ url: service.url })
    expect(posts(sent)).toHaveLength(1)
  })

  test('Blaxel', async () => {
    const preview = { spec: { port: PORT, url: 'https://p.preview.example' } }
    const sent = answering({ 'POST /v0/sandboxes/box/previews': [preview] })
    await expect(urlFrom('blaxel')).resolves.toEqual({ url: preview.spec.url })
    expect(posts(sent)[0]).toMatchObject({ body: { metadata: { name: 'lunal' }, spec: { port: PORT, public: true } } })
    const again = answering({ 'GET /v0/sandboxes/box/previews/lunal': [preview] })
    await expect(urlFrom('blaxel')).resolves.toEqual({ url: preview.spec.url })
    expect(posts(again)).toHaveLength(0)
  })

  test('Superserve', async () => {
    await expect(urlFrom('superserve')).resolves.toEqual({ url: `https://${PORT}-box.superserve.example` })
    expect(sdk.superserve.publishPreviewPort).toHaveBeenCalledWith(PORT, { access: 'public' })
  })

  test('CodeSandbox, with a token that ends', async () => {
    const found = await urlFrom('codesandbox')
    expect(found).toEqual({ url: `https://box-${PORT}.csb.app?preview_token=tok`, expiresAt: expect.any(Number) })
    // The token stays on what the browser opens.
    expect(daemonSocketUrl(found!.url, '/terminal')).toBe(`wss://box-${PORT}.csb.app/terminal?preview_token=tok`)
  })
})

describe('never opens a port the user kept closed', () => {
  test('Tensorlake: one setting opens them all', async () => {
    sdk.tensorlake.update.mockImplementation(async (change: object) => ({ sandboxId: 'id1', ...change }))
    sdk.tensorlake.info.mockResolvedValueOnce({ sandboxId: 'id1', exposedPorts: [], allowUnauthenticatedAccess: false })
    await expect(urlFrom('tensorlake')).resolves.toEqual({ url: `https://${PORT}-id1.sandbox.tensorlake.ai` })
    sdk.tensorlake.info.mockResolvedValueOnce({ sandboxId: 'id1', exposedPorts: [3000], allowUnauthenticatedAccess: true })
    await urlFrom('tensorlake')
    expect(sdk.tensorlake.update).toHaveBeenLastCalledWith({ allowUnauthenticatedAccess: true, exposedPorts: [3000, PORT] })
    sdk.tensorlake.update.mockClear()
    sdk.tensorlake.info.mockResolvedValueOnce({ sandboxId: 'id1', exposedPorts: [3000], allowUnauthenticatedAccess: false })
    await expect(urlFrom('tensorlake')).resolves.toBeNull()
    expect(sdk.tensorlake.update).not.toHaveBeenCalled()
  })

  test('Northflank: setting ports replaces them', async () => {
    const ours = { internalPort: PORT, public: true, dns: 'lunal--box.code.run' }
    sdk.northflank.get.mockResolvedValueOnce({ data: { ports: [] } }).mockResolvedValueOnce({ data: { ports: [ours] } })
    await expect(urlFrom('northflank')).resolves.toEqual({ url: 'https://lunal--box.code.run' })
    expect(sdk.northflank.update).toHaveBeenCalledOnce()
    sdk.northflank.get.mockResolvedValue({ data: { ports: [{ internalPort: 3000, public: false }] } })
    await expect(urlFrom('northflank')).resolves.toBeNull()
    expect(sdk.northflank.update).toHaveBeenCalledOnce()
  })
})

describe('checks a URL before a browser gets it', () => {
  const servers: Server[] = []
  afterEach(() => {
    for (const server of servers.splice(0)) server.close()
  })
  /** A server whose nth WebSocket request is refused with that status, or let in when there's none left. */
  const serving = async (...refusals: number[]) => {
    const server = createServer((_, res) => res.end())
    const sockets = new WebSocketServer({ noServer: true })
    let asked = 0
    server.on('upgrade', (req, socket, head) => {
      const status = refusals.length === 1 ? refusals[0] : refusals[asked]
      asked++
      if (status) return socket.end(`HTTP/1.1 ${status} No\r\nLocation: http://127.0.0.1/\r\nContent-Length: 0\r\n\r\n`)
      sockets.handleUpgrade(req, socket, head, () => {})
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/terminal`, asked: () => asked }
  }

  test('one that opens, also only after a moment', async () => {
    await expect(socketOpens((await serving()).url, 3000)).resolves.toBe(true)
    const late = await serving(404, 503)
    await expect(socketOpens(late.url, 5000)).resolves.toBe(true)
    expect(late.asked()).toBe(3)
  })

  test('not one that refuses, sends elsewhere, or isn’t there', async () => {
    await expect(socketOpens((await serving(401)).url, 700)).resolves.toBe(false)
    await expect(socketOpens((await serving(302)).url, 700)).resolves.toBe(false)
    await expect(socketOpens('ws://127.0.0.1:1/terminal', 700)).resolves.toBe(false)
  })
})
