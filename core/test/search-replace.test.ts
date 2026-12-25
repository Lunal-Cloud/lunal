import { expect, test, vi } from 'vitest'

const callSandbox = vi.fn()
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox }))
vi.mock('../src/services/repo-service.ts', () => ({ quote: vi.fn(), tail: vi.fn() }))
vi.mock('../src/services/file-service.ts', () => ({
  repoOf: async () => ({ sandboxId: 'box', root: '/repo' }),
  cleanPath: (path: string) => path,
  absolute: (root: string, path: string) => `${root}/${path}`,
  MAX_FILE_BYTES: 1024,
}))

const { replaceInFiles, searchQuery } = await import('../src/services/search-service.ts')

test.each([
  ['cat', '$1:$2', '$1:$2', true],
  ['cat', '$0:$$:$&', '$0:$:cat', true],
  ['(c)(at)', '$2-$1-$$1', 'at-c-$1', true],
  ['(?<start>c)at', '$1:$2:$3:$4', 'c:$2:$3:$4', true],
  ['(?<start>c)at', "$<start>:$`:$'", "$<start>:$`:$'", true],
  ['(c)(x)?at', '$1[$2]$3', 'c[]$3', true],
  ['(c)at', '$10:$01', 'c0:c', true],
  ['cat', '$1:$$:$&', '$1:$$:$&', false],
] as const)('Replace All with %s and %s writes %s', async (query, replace, expected, regex) => {
  callSandbox.mockReset()
  callSandbox.mockResolvedValueOnce({ type: 'file', base64: Buffer.from('a cat and a cat').toString('base64') })

  const result = await replaceInFiles('user', 'task', { ...searchQuery.parse({ query, regex }), replace, paths: ['pets.txt'] })

  expect(result).toEqual({ files: 1, replaced: 2 })
  expect(callSandbox).toHaveBeenCalledTimes(2)
  expect(callSandbox).toHaveBeenCalledWith('user', 'box', 'fs.read', { path: '/repo/pets.txt', maxBytes: 1024 })
  const [, , method, write] = callSandbox.mock.calls[1]!
  expect(method).toBe('fs.write')
  expect(write.path).toBe('/repo/pets.txt')
  expect(Buffer.from(write.base64, 'base64').toString()).toBe(`a ${expected} and a ${expected}`)
})
