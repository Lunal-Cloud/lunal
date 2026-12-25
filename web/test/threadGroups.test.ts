import { describe, expect, test } from 'vitest'
import type { TaskSummary } from '../src/hooks/useTasks.ts'
import { groupThreads, visibleThreads } from '../src/lib/threadGroups.ts'

const thread = (id: string, minute: number, rest: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  title: id,
  status: 'IDLE',
  repoFullName: 'me/repo',
  environmentId: 'e1',
  archived: false,
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000Z`,
  ...rest,
})
const environments = [
  { id: 'e1', name: 'transport' },
  { id: 'e2', name: 'Inference' },
]

describe('groupThreads', () => {
  test('puts the environment used last first, with its threads newest first', () => {
    const groups = groupThreads([thread('old', 1), thread('new', 3), thread('other', 2, { environmentId: 'e2' })], environments)
    expect(groups.map((g) => [g.name, g.threads.map((t) => t.id)])).toEqual([
      ['transport', ['new', 'old']],
      ['Inference', ['other']],
    ])
  })

  test('leaves out environments with no threads', () => {
    expect(groupThreads([thread('a', 1)], environments).map((g) => g.name)).toEqual(['transport'])
  })

  test('puts threads without a known environment under their repo, last', () => {
    const groups = groupThreads(
      [
        thread('a', 1, { environmentId: null }),
        thread('b', 2, { environmentId: 'deleted' }),
        thread('c', 0, { environmentId: null, repoFullName: '' }),
      ],
      environments,
    )
    expect(groups.map((g) => [g.name, g.environmentId, g.threads.map((t) => t.id)])).toEqual([
      ['me/repo', null, ['b', 'a']],
      ['No environment', null, ['c']],
    ])
  })
})

describe('visibleThreads', () => {
  const group = groupThreads(
    [thread('a', 5), thread('b', 4), thread('c', 3), thread('d', 2, { status: 'RUNNING' }), thread('e', 1)],
    environments,
  )[0]!
  const ids = (options: Parameters<typeof visibleThreads>[1]) => visibleThreads(group, options).map((t) => t.id)

  test('open: the first few, plus running ones and the one open', () => {
    expect(ids({ open: true, limit: 2 })).toEqual(['a', 'b', 'd'])
    expect(ids({ open: true, limit: 2, activeId: 'e' })).toEqual(['a', 'b', 'd', 'e'])
  })

  test('shut: only the one open', () => {
    expect(ids({ open: false, limit: 2 })).toEqual([])
    expect(ids({ open: false, limit: 2, activeId: 'c' })).toEqual(['c'])
  })
})
