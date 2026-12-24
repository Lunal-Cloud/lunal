import { expect, test, vi } from 'vitest'

// Nothing here talks to the database.
vi.mock('../src/lib/prisma.ts', () => ({ prisma: {} }))

const { reusedAttachment } = await import('../src/services/task-service.ts')

const row = (mime: string) => ({ name: 'a.txt', mime, data: Buffer.from('hi') })

test('a reused file keeps its media type and bytes', () => {
  expect(reusedAttachment(row('text/plain; charset=utf-8'))).toEqual({
    name: 'a.txt',
    mime: 'text/plain; charset=utf-8',
    base64: 'aGk=',
  })
})

test('a reused file stored with a mime that is not a media type goes as plain bytes', () => {
  expect(reusedAttachment(row('tëxt/\nplain')).mime).toBe('application/octet-stream')
})
