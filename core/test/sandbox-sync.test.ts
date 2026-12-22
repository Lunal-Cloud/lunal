import { beforeEach, describe, expect, test, vi } from 'vitest'

type Row = { id: string; userId: string; credentialId: string; provider: string; externalId: string | null; status: string }
const db = vi.hoisted(() => ({ rows: [] as Row[], getState: vi.fn(), disconnect: vi.fn() }))

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    sandbox: {
      findMany: async () => db.rows.filter((row) => ['STARTING', 'RUNNING', 'STOPPED'].includes(row.status)).map((row) => ({ ...row })),
      findFirst: async ({ where }: { where: { id: string } }) => db.rows.find((row) => row.id === where.id) ?? null,
      updateMany: async ({ where, data }: { where: { id: string; status: string }; data: { status: string } }) => {
        const row = db.rows.find((candidate) => candidate.id === where.id && candidate.status === where.status)
        if (row) Object.assign(row, data)
        return { count: row ? 1 : 0 }
      },
    },
  },
}))
vi.mock('../src/services/credential-service.js', () => ({
  getCredential: async () => ({ id: 'key' }),
  revealCredentials: () => ({}),
  requireProvider: () => ({ info: { name: 'Fake' }, getState: db.getState }),
}))
vi.mock('../src/services/daemon-gateway.js', () => ({ daemonStatus: () => ({ connected: false }), disconnectDaemon: db.disconnect }))

const { syncSandboxes } = await import('../src/services/sandbox-service.ts')

const row = (id: string, status: string, externalId: string | null = `ext-${id}`): Row => ({ id, userId: 'u', credentialId: 'key', provider: 'fake', externalId, status })
const status = (id: string) => db.rows.find((candidate) => candidate.id === id)!.status

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('bringing sandboxes in step with their providers', () => {
  test('one deleted there ends here, one paused there is paused, and one that can’t be asked stays', async () => {
    db.rows = [row('gone', 'STOPPED'), row('paused', 'RUNNING'), row('down', 'RUNNING'), row('new', 'STARTING', null)]
    db.getState.mockImplementation(async (_: unknown, id: string) => {
      if (id === 'ext-gone') return 'TERMINATED'
      if (id === 'ext-paused') return 'STOPPED'
      throw new Error('offline')
    })
    await syncSandboxes('user-1')
    expect([status('gone'), status('paused'), status('down'), status('new')]).toEqual(['TERMINATED', 'STOPPED', 'RUNNING', 'STARTING'])
    expect(db.disconnect.mock.calls).toEqual([['gone']])
  })

  test('a change made meanwhile wins over the provider’s older answer', async () => {
    db.rows = [row('a', 'RUNNING')]
    db.getState.mockImplementation(async () => {
      db.rows[0]!.status = 'TERMINATED'
      return 'STOPPED'
    })
    await syncSandboxes('user-2')
    expect(status('a')).toBe('TERMINATED')
  })

  test('two tabs ask the providers once', async () => {
    db.rows = [row('a', 'RUNNING')]
    db.getState.mockResolvedValue('RUNNING')
    await Promise.all([syncSandboxes('user-3'), syncSandboxes('user-3')])
    expect(db.getState).toHaveBeenCalledTimes(1)
  })
})
