import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const put = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ default: { put } }))

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
})

type Module = typeof import('../src/lib/taskLayout')
/** The module as a page that was just loaded has it: nothing in memory. */
const reload = async (): Promise<Module> => {
  vi.resetModules()
  return import('../src/lib/taskLayout')
}

const sid = '0b7c1c54-3f0e-4a57-9a39-111111111111'
const base = {
  view: 'browser' as const,
  chatId: 'c1',
  files: [{ target: 'src/a.ts', preview: false }],
  activeFile: 'src/a.ts',
  pages: [{ id: 'p1', label: 'App', icon: null, address: 'localhost:3000/x' }],
  activePage: 'p1',
  terminals: { tabs: [{ id: 1, number: 1, sid }], activeId: 1 },
  desktop: false,
  sidebar: { open: true, tab: 'terminal' as const },
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  storage.clear()
  put.mockReset()
  put.mockImplementation(async () => ({ data: { data: { savedAt: Date.now() } } }))
})
afterEach(() => vi.useRealTimers())

describe('cleanLayout', () => {
  test('keeps a good one as it is', async () => {
    const { cleanLayout } = await reload()
    expect(cleanLayout(base)).toEqual(base)
  })
  test('drops what it can’t use and points at something that’s there', async () => {
    const { cleanLayout } = await reload()
    expect(cleanLayout({ view: 'browser', pages: 'x', files: [{ target: 'a' }, null, {}], activeFile: 'gone', terminals: { tabs: [{ id: 1, number: 1, sid: 'no' }] } })).toEqual({
      view: 'chat', chatId: null, files: [{ target: 'a', preview: false }], activeFile: 'a', pages: [], activePage: null, terminals: null, desktop: false, sidebar: { open: false, tab: 'files' },
    })
    expect(cleanLayout(null)).toBeNull()
  })
})

describe('keeping a layout', () => {
  test('back on the task before the server has it: as it was left', async () => {
    const { saveLayout, layoutFor } = await reload()
    saveLayout('t', base)
    expect(layoutFor('t', { savedAt: 0, state: null }).layout).toEqual(base)
  })

  test('a page closed before it was sent finds it again, and sends it', async () => {
    ;(await reload()).saveLayout('t', base)
    const { layoutFor } = await reload()
    expect(layoutFor('t', null).layout).toEqual(base)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(put).toHaveBeenCalledWith('/tasks/t/layout', base)
    expect(storage.size).toBe(0)
  })

  test('another device’s later save wins, over an unsent one too', async () => {
    const { saveLayout, layoutFor } = await reload()
    layoutFor('t', { savedAt: 10, state: base })
    saveLayout('t', { ...base, view: 'chat' })
    const opened = layoutFor('t', { savedAt: 20, state: { ...base, view: 'editor' } })
    expect([opened.layout?.view, opened.elsewhere]).toEqual(['editor', true])
  })

  test('its own save, seen on the server first, isn’t another device’s', async () => {
    const { saveLayout, layoutFor } = await reload()
    saveLayout('t', base)
    expect(layoutFor('t', { savedAt: 20, state: { ...base } }).elsewhere).toBe(false)
  })

  test('a page that keeps changing saves at most every 15 seconds, ending on the last', async () => {
    const { saveLayout } = await reload()
    for (let i = 0; i < 60; i++) {
      saveLayout('t', { ...base, activeFile: null, pages: [{ ...base.pages[0]!, label: `tick ${i}` }] })
      await vi.advanceTimersByTimeAsync(500)
    }
    await vi.advanceTimersByTimeAsync(20_000)
    expect(put.mock.calls.length).toBeLessThanOrEqual(4)
    expect(put.mock.calls.at(-1)![1].pages[0].label).toBe('tick 59')
  })

  test('changed while it was being sent: sent again; failing: a few tries, then with the next change', async () => {
    const { saveLayout, flushLayout } = await reload()
    let answer = () => {}
    put.mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve({ data: { data: { savedAt: 5 } } }))))
    saveLayout('t', base)
    flushLayout('t')
    saveLayout('t', { ...base, view: 'chat' })
    answer()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(put.mock.calls.map((call) => call[1].view)).toEqual(['browser', 'chat'])

    put.mockReset()
    put.mockRejectedValue(new Error('offline'))
    saveLayout('t', base)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(put).toHaveBeenCalledTimes(5)
    expect(storage.size).toBe(1)
  })
})
