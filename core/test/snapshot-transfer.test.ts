import { MAX_DAEMON_FILE_BYTES } from '@lunal/shared'
import { expect, test, vi } from 'vitest'
import type { Task } from '../src/generated/prisma/client.ts'

const callSandbox = vi.fn()
const getObject = vi.fn()
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox }))
vi.mock('../src/services/github-service.ts', () => ({ getRepoAccess: vi.fn() }))
vi.mock('../src/services/repo-service.ts', () => ({ quote: (path: string) => path }))
vi.mock('../src/lib/r2.ts', () => ({ r2Enabled: true, getObject, presignGet: async () => 'unused' }))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: {} }))

const { restoreSnapshot } = await import('../src/services/snapshot-service.ts')

test('without curl, restore stops before sending an oversized snapshot to the daemon', async () => {
  callSandbox
    .mockResolvedValueOnce({ exitCode: 0, stdout: '__LUNAL_SNAPSHOT__/tmp/restore' })
    .mockResolvedValueOnce({ exitCode: 127 })
    .mockResolvedValue({ exitCode: 0, stdout: '' })
  getObject
    .mockResolvedValueOnce(Response.json({ version: 2, repos: [] }))
    .mockResolvedValueOnce(new Response(new Uint8Array(MAX_DAEMON_FILE_BYTES + 1)))

  await expect(restoreSnapshot('user', { id: 'task' } as Task, 'box', 'snapshot')).rejects.toMatchObject({
    status: 422,
    code: 'snapshot_too_large',
  })
  expect(callSandbox.mock.calls.map(([, , method]) => method)).not.toContain('fs.write')
})
