import { beforeEach, describe, expect, test, vi } from 'vitest'

const saved = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) })
const { activeFilter, setThreadFilter, showInThreadFilter } = await import('../src/lib/threadFilter.ts')
const stored = () => JSON.parse(saved.get('lunal.thread-filter') ?? '[]') as string[]

describe('activeFilter', () => {
  test('drops deleted environments once the list is loaded, in a steady order', () => {
    expect(activeFilter(['b', 'gone', 'a'], [{ id: 'a' }, { id: 'b' }])).toEqual(['a', 'b'])
    expect(activeFilter(['b', 'a'], undefined)).toEqual(['a', 'b'])
  })
})

describe('showInThreadFilter', () => {
  beforeEach(() => setThreadFilter([]))

  test('leaves an empty filter empty', () => {
    showInThreadFilter('a')
    expect(stored()).toEqual([])
  })

  test("adds a new task's environment to a filter that would hide it", () => {
    setThreadFilter(['a'])
    showInThreadFilter('b')
    showInThreadFilter('a')
    expect(stored()).toEqual(['a', 'b'])
  })
})
