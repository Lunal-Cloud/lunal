import { connect } from 'node:net'
import type { AccessMode } from '@lunal/shared'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const desktop = vi.hoisted(() => {
  // Bun's own, under Node: the desktop's sleep, and the program the bridge is started as.
  ;(globalThis as { Bun?: unknown }).Bun = { sleep: async () => {}, main: '/daemon/src/main.ts' }
  return {
    size: { width: 2560, height: 1600 },
    act: vi.fn(async () => {}),
    openPage: vi.fn(async () => {}),
    startDesktop: vi.fn(async () => {}),
  }
})
const terminal = vi.hoisted(() => ({
  shells: [] as { id: string; kind: string | null; cwd: string | null; command: string | null }[],
  typeInShell: vi.fn(async () => true),
  readShell: vi.fn(async (id: string, lines: number) => `${id} ${lines}`),
}))
vi.mock('../src/desktop.ts', () => ({
  act: desktop.act,
  openPage: desktop.openPage,
  startDesktop: desktop.startDesktop,
  screenSize: async () => desktop.size,
  screenshot: async () => ({ base64: 'AAAA', screen: desktop.size, shown: { width: 1280, height: 800 } }),
}))
const previewLink = vi.hoisted(() => vi.fn(async (port: number) => `https://box-${port}.preview.example.com`))
vi.mock('../src/preview-links.ts', () => ({ previewLink }))
vi.mock('../src/terminal.ts', () => ({ listShells: () => terminal.shells, readShell: terminal.readShell, typeInShell: terminal.typeInShell }))

const { describeLunalTool, goesAhead, LOOKING_TOOLS, lunalStep, lunalToolName, lunalTools } = await import('../src/agents/lunal-tools.ts')
const { ToolBridge } = await import('../src/agents/tool-bridge.ts')

let access: AccessMode = 'confirm'
/** The tools on Linux, where the desktop is. */
const linuxTools = () => {
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  try {
    return lunalTools(() => access)
  } finally {
    platform.mockRestore()
  }
}
let tools: ReturnType<typeof lunalTools>
const call = async (name: string, args: unknown = {}) => {
  const { isError, content } = await tools.find((tool) => tool.name === name)!.run(args)
  return { failed: isError === true, text: content.map((part) => (part.type === 'text' ? part.text : `[${part.type}]`)).join(' ') }
}

beforeEach(() => {
  vi.clearAllMocks()
  access = 'confirm'
  desktop.size = { width: 2560, height: 1600 }
  terminal.shells = []
  tools = linuxTools()
})

const shell = (id: string, command: string | null = null) => ({ id, kind: null, cwd: '/work', command })

describe('terminal tools', () => {
  test('with none open, says to use its own shell', async () => {
    expect(await call('terminal_read')).toMatchObject({ failed: true, text: expect.stringContaining('no terminal open') })
  })

  test('the only one needs no id; of several, one must be named', async () => {
    terminal.shells = [shell('aaaaaaaa-1')]
    expect(await call('terminal_read')).toEqual({ failed: false, text: 'aaaaaaaa-1 100' })
    terminal.shells.push(shell('bbbbbbbb-2', 'pnpm dev'))
    expect(await call('terminal_read')).toMatchObject({ failed: true, text: expect.stringContaining('aaaaaaaa, bbbbbbbb') })
    expect(await call('terminal_read', { id: 'bbbbbbbb', lines: 5 })).toEqual({ failed: false, text: 'bbbbbbbb-2 5' })
    expect((await call('terminal_list')).text).toContain('bbbbbbbb  /work  running: pnpm dev')
  })

  test('types with Enter unless told not to, and never control characters', async () => {
    terminal.shells = [shell('aaaaaaaa-1')]
    await call('terminal_type', { text: 'ls\x1b[A\x03\necho' })
    expect(terminal.typeInShell).toHaveBeenLastCalledWith('aaaaaaaa-1', 'ls[A\recho\r')
    await call('terminal_type', { text: 'r', enter: false })
    expect(terminal.typeInShell).toHaveBeenLastCalledWith('aaaaaaaa-1', 'r')
    await call('terminal_press_key', { key: 'ctrl+c' })
    expect(terminal.typeInShell).toHaveBeenLastCalledWith('aaaaaaaa-1', '\x03')
  })
})

describe('desktop tools', () => {
  test('clicks land where the screenshot showed, on a screen twice its size', async () => {
    expect(await call('desktop_click', { x: 1, y: 1 })).toMatchObject({ failed: true })
    expect(await call('desktop_screenshot')).toEqual({ failed: false, text: '[image] The screen, 1280x800.' })
    await call('desktop_click', { x: 100, y: 50 })
    expect(desktop.act).toHaveBeenCalledWith({ type: 'click', x: 200, y: 100, button: undefined, double: undefined })
  })

  test('a screen resized since the screenshot isn’t clicked blindly', async () => {
    await call('desktop_screenshot')
    desktop.size = { width: 900, height: 700 }
    expect(await call('desktop_click', { x: 100, y: 50 })).toMatchObject({ failed: true, text: expect.stringContaining('changed size') })
    expect(desktop.act).not.toHaveBeenCalled()
  })

  test('are only on Linux', () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    expect(lunalTools(() => access).map((tool) => tool.name)).toEqual(['terminal_list', 'terminal_read', 'terminal_type', 'terminal_press_key', 'preview_link'])
    platform.mockRestore()
  })
})

describe('preview_link', () => {
  test('gives the link and says who can open it, in plan access too', async () => {
    access = 'plan'
    const { failed, text } = await call('preview_link', { port: 4000 })
    expect(failed).toBe(false)
    expect(text).toMatch(/^https:\/\/box-4000\.preview\.example\.com\n/)
    expect(text).toContain('Anyone with the link')
    expect(await call('preview_link', { port: 70000 })).toMatchObject({ failed: true })
    expect(previewLink).toHaveBeenCalledTimes(1)
  })
})

describe('every tool', () => {
  test('in plan access, only those that look do anything', async () => {
    access = 'plan'
    terminal.shells = [shell('aaaaaaaa-1')]
    expect(await call('terminal_read')).toEqual({ failed: false, text: 'aaaaaaaa-1 100' })
    expect(await call('terminal_type', { text: 'rm -rf /' })).toMatchObject({ failed: true, text: expect.stringContaining('Plan mode') })
    expect(await call('desktop_click', { x: 1, y: 1 })).toMatchObject({ failed: true, text: expect.stringContaining('Plan mode') })
    expect(terminal.typeInShell).not.toHaveBeenCalled()
    expect(desktop.act).not.toHaveBeenCalled()
    // Access is read at each call: the same tools go ahead once it changes.
    access = 'full'
    expect(await call('terminal_type', { text: 'ls' })).toMatchObject({ failed: false })
  })

  test('says what was wrong with its input, without throwing', async () => {
    expect(await call('desktop_click', { x: 'left' })).toMatchObject({ failed: true, text: expect.stringMatching(/x|y/) })
    expect(await call('terminal_type', null)).toMatchObject({ failed: true, text: expect.stringContaining('text') })
  })

  test('has a JSON Schema for its input, and the ones that look say so', () => {
    for (const tool of tools) {
      expect(tool.schema, tool.name).toMatchObject({ type: 'object' })
      expect(tool.schema, tool.name).not.toHaveProperty('$schema')
      expect(tool.looks, tool.name).toBe(LOOKING_TOOLS.includes(tool.name as never))
    }
    expect(tools.find((tool) => tool.name === 'terminal_type')!.schema).toMatchObject({ required: ['text'] })
  })

  test('that does something says what in a permission request; the rest never ask', () => {
    for (const { name } of tools) {
      expect(describeLunalTool(name, {}), name).toBeTruthy()
      expect(goesAhead(name, 'confirm'), name).toBe(LOOKING_TOOLS.includes(name as never))
      expect(goesAhead(name, 'plan'), name).toBe(true)
    }
    expect(describeLunalTool('mcp__lunal__terminal_type', { text: 'rm -rf x\x1b[2K' })).toBe('Type in your terminal:\nrm -rf x[2K')
    expect(describeLunalTool('desktop_click (lunal MCP Server)', { x: 10, y: 20 })).toBe('Click on the desktop at (10, 20)')
    expect(describeLunalTool('lunal_terminal_type', {})).toBe('Type in your terminal:\n(the agent didn’t say what)')
    expect(describeLunalTool('Bash', {})).toBeNull()
    expect(goesAhead('Bash', 'plan')).toBe(false)
  })
})

test('a tool is known however an agent spells it, and only when its name comes first', () => {
  const spellings: [string, string | null][] = [
    ['mcp__lunal__terminal_read', 'terminal_read'], // Claude Code, Kimi, Qwen
    ['mcp_lunal_terminal_read', 'terminal_read'], // Gemini's to its model
    ['lunal_desktop_click', 'desktop_click'], // OpenCode
    ['lunal-desktop_click', 'desktop_click'], // Copilot
    ['lunal__desktop_click', 'desktop_click'], // Goose
    ['lunal/desktop_click', 'desktop_click'],
    ['terminal_read (lunal MCP Server)', 'terminal_read'], // Gemini's title
    ['desktop_click (lunal MCP Server): {"x":10,"y":20}', 'desktop_click'], // Qwen's
    ['lunal: terminal read', 'terminal_read'],
    ['Running: terminal_type', 'terminal_type'],
    ['desktop_type: hello', 'desktop_type'],
    ['mcp__lunal__preview_link', 'preview_link'],
    ['terminal_typer', null],
    ['terminal_reading the logs', null],
    ['run terminal_read', null],
    ['other__terminal_read', null],
    ['Bash', null],
    ['{}', null],
  ]
  for (const [spelled, name] of spellings) expect(lunalToolName(spelled), spelled).toBe(name)
  expect(lunalStep('mcp__lunal__desktop_click', { x: 1, y: 2 })).toEqual({ kind: 'tool', source: 'desktop', name: 'click', input: { x: 1, y: 2 }, output: '' })
  expect(lunalStep('Read', {})).toBeNull()
})

describe('the bridge', () => {
  type Reply = { id?: number; result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } }
  const open: { close(): void }[] = []
  afterEach(() => {
    for (const item of open.splice(0)) item.close()
  })

  /** A bridge's side of the socket: its key, then MCP, a line each. */
  const reach = (path: string, key: string) => {
    const socket = connect(path)
    open.push({ close: () => socket.destroy() })
    socket.setEncoding('utf8')
    const replies: Reply[] = []
    let buffer = ''
    const waiting = new Map<number, (reply: Reply) => void>()
    socket.on('data', (chunk: string) => {
      buffer += chunk
      for (let newline = buffer.indexOf('\n'); newline !== -1; newline = buffer.indexOf('\n')) {
        const reply = JSON.parse(buffer.slice(0, newline)) as Reply
        buffer = buffer.slice(newline + 1)
        replies.push(reply)
        if (reply.id !== undefined) waiting.get(reply.id)?.(reply)
      }
    })
    socket.write(`${key}\n`)
    let id = 0
    const send = (message: object) => socket.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    return {
      socket,
      notify: (method: string) => send({ method }),
      request: (method: string, params: object = {}) =>
        new Promise<Reply>((resolve) => {
          waiting.set(++id, resolve)
          send({ id, method, params })
        }),
    }
  }
  const initialize = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }

  test('serves the tools to the conversation its key names, at that conversation’s access', async () => {
    let mine: AccessMode = 'plan'
    const bridge = new ToolBridge(() => mine)
    open.push(bridge)
    const command = (await bridge.command())!
    expect(command.args).toEqual(['/daemon/src/main.ts', 'mcp'])
    const client = reach(command.env.LUNAL_TOOLS_SOCKET!, command.env.LUNAL_TOOLS_KEY!)
    await client.request('initialize', initialize)
    client.notify('notifications/initialized')
    const listed = await client.request('tools/list')
    expect(listed.result!.tools!.map((tool) => tool.name)).toContain('terminal_type')
    terminal.shells = [shell('aaaaaaaa-1')]
    const refused = await client.request('tools/call', { name: 'terminal_type', arguments: { text: 'ls' } })
    expect(refused.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('Plan mode') }] })
    mine = 'full'
    const typed = await client.request('tools/call', { name: 'terminal_type', arguments: { text: 'ls' } })
    expect(typed.result!.isError).toBeFalsy()
    expect(terminal.typeInShell).toHaveBeenCalledWith('aaaaaaaa-1', 'ls\r')
  })

  test('hangs up on a key it doesn’t know, and on one whose conversation ended', async () => {
    const bridge = new ToolBridge(() => 'full')
    const command = (await bridge.command())!
    const hungUp = (key: string) =>
      new Promise<boolean>((resolve) => {
        const client = reach(command.env.LUNAL_TOOLS_SOCKET!, key)
        client.socket.on('close', () => resolve(true))
        void client.request('initialize', initialize).then(() => resolve(false))
      })
    expect(await hungUp('not-a-key')).toBe(true)
    bridge.close()
    expect(await hungUp(command.env.LUNAL_TOOLS_KEY!)).toBe(true)
  })
})
