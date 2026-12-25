import { setImmediate } from 'node:timers/promises'
import { emptyRun } from '@lunal/shared'
import { afterEach, expect, test, vi } from 'vitest'
import { streamFor } from '../src/lib/liveRun.ts'

afterEach(() => vi.unstubAllGlobals())

const connect = () => {
  const feeds: { signal: AbortSignal; send: (event: string, data: unknown) => void }[] = []
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++id, fn)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key))
  vi.stubGlobal(
    'fetch',
    async (_: string, { signal }: RequestInit) =>
      new Response(
        new ReadableStream({
          start(controller) {
            signal!.addEventListener('abort', () => controller.close())
            feeds.push({
              signal: signal!,
              send: (event, data) =>
                controller.enqueue(new TextEncoder().encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')),
            })
          },
        }),
      ),
  )
  return { feeds, frames }
}

test('a lingering stream belongs to one reply and never reuses an earlier approval', async () => {
  const { feeds } = connect()
  const first = streamFor('task', 'chat', 'first')
  const leave = first.open(vi.fn())
  await setImmediate()
  const previous = { messageId: 'first', run: { ...emptyRun('first', 1), waiting: [{ id: 'approval' }] } }
  feeds[0]!.send('run', previous)
  await setImmediate()
  expect(first.get()?.waiting[0]?.id).toBe('approval')
  leave()
  expect(streamFor('task', 'chat', 'first')).toBe(first)

  const next = streamFor('task', 'chat', 'second')
  expect(next.get()).toBeNull()
  const close = next.open(vi.fn())
  await setImmediate()
  expect(feeds[0]!.signal.aborted).toBe(true)
  feeds[1]!.send('run', previous)
  await setImmediate()
  expect(next.get()).toBeNull()
  feeds[1]!.send('run', { messageId: 'second', run: emptyRun('second', 2) })
  feeds[1]!.send('end', {})
  await setImmediate()
  expect(next.get()?.id).toBe('second')
  close()
  expect(feeds[1]!.signal.aborted).toBe(true)
})

test('token chunks share a frame and completing a background reply flushes the last one', async () => {
  const { feeds, frames } = connect()
  const stream = streamFor('task', 'another', 'reply')
  const finish = vi.fn()
  const leave = stream.open(finish)
  const update = vi.fn()
  const unsubscribe = stream.subscribe(update)
  await setImmediate()
  const { send } = feeds[0]!
  send('run', { messageId: 'reply', run: emptyRun('reply', 1) })
  send('event', { type: 'step.open', runId: 'reply', at: 2, stepId: 't', body: { kind: 'reply', text: '' } })
  for (const chunk of ['first', ' second']) send('event', { type: 'step.stream', runId: 'reply', at: 3, stepId: 't', field: 'text', chunk })
  await setImmediate()
  expect(frames.size).toBe(1)
  expect(update).toHaveBeenCalledOnce()
  const waiting = stream.get()!.waiting
  frames.get(1)!(1)
  expect(update).toHaveBeenCalledTimes(2)
  expect(stream.get()!.waiting).toBe(waiting)
  expect(stream.get()!.steps[0]).toMatchObject({ text: 'first second' })

  unsubscribe()
  leave()
  send('event', { type: 'step.stream', runId: 'reply', at: 4, stepId: 't', field: 'text', chunk: ' last' })
  send('event', { type: 'run.end', runId: 'reply', at: 5, result: 'done' })
  send('end', {})
  await setImmediate()
  expect(finish).toHaveBeenCalledOnce()
  expect(finish.mock.calls[0]![0]).toMatchObject({ messageId: 'reply', run: { status: 'done', steps: [{ text: 'first second last' }] } })
  expect(update).toHaveBeenCalledTimes(2)
  expect(feeds[0]!.signal.aborted).toBe(true)
})

test('returning to a running reply reuses its connection and updates the completion callback', async () => {
  const { feeds } = connect()
  const first = streamFor('task', 'return', 'reply')
  const old = vi.fn()
  const leave = first.open(old)
  await setImmediate()
  leave()
  const current = vi.fn()
  const close = streamFor('task', 'return', 'reply').open(current)
  await setImmediate()
  expect(feeds).toHaveLength(1)
  feeds[0]!.send('run', { messageId: 'reply', run: emptyRun('reply', 1) })
  feeds[0]!.send('end', {})
  await setImmediate()
  expect(old).not.toHaveBeenCalled()
  expect(current).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ messageId: 'reply' }))
  close()
  expect(feeds[0]!.signal.aborted).toBe(true)
})
