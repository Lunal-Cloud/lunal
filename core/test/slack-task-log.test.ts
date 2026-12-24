import { describe, expect, it, vi } from 'vitest'
import { Prisma } from '../src/generated/prisma/client.js'
import { logSlackTaskFailure } from '../src/lib/slack-task-log.js'

const logFields = (error: unknown) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    logSlackTaskFailure('task request', 'request-1', error)
    expect(warn).toHaveBeenCalledOnce()
    return warn.mock.calls[0]?.[1]
  } finally {
    warn.mockRestore()
  }
}

describe('Slack task database logs', () => {
  it('names a Prisma constraint error and retains only safe codes', () => {
    const error = new Prisma.PrismaClientKnownRequestError('SQL with private parameters', {
      code: 'P2002',
      clientVersion: 'fixture',
      meta: { driverAdapterError: { cause: { originalCode: '23505', originalMessage: 'private row value' } } },
    })
    expect(logFields(error)).toEqual({
      stage: 'task request',
      requestId: 'request-1',
      kind: 'DatabaseUniqueConstraint',
      code: 'P2002',
      sqlState: '23505',
    })
  })

  it('names Prisma initialization and direct PostgreSQL errors', () => {
    expect(logFields(new Prisma.PrismaClientInitializationError('private database host', 'fixture', 'P1001'))).toMatchObject({
      kind: 'DatabaseUnreachable',
      code: 'P1001',
    })
    expect(logFields(Object.assign(new Error('private SQL'), { code: '42P01', severity: 'ERROR' }))).toEqual({
      stage: 'task request',
      requestId: 'request-1',
      kind: 'DatabaseTableMissing',
      sqlState: '42P01',
    })
  })

  it('identifies a raw Prisma query error by PostgreSQL SQLSTATE', () => {
    const error = new Prisma.PrismaClientKnownRequestError('private SQL', {
      code: 'P2010',
      clientVersion: 'fixture',
      meta: { code: '40P01', message: 'private database details' },
    })
    expect(logFields(error)).toEqual({
      stage: 'task request',
      requestId: 'request-1',
      kind: 'DatabaseDeadlock',
      code: 'P2010',
      sqlState: '40P01',
    })
  })

  it('retains an unfamiliar Prisma code without exposing its details', () => {
    expect(logFields(new Prisma.PrismaClientKnownRequestError('private query', { code: 'P9999', clientVersion: 'fixture' }))).toEqual({
      stage: 'task request',
      requestId: 'request-1',
      kind: 'DatabaseQueryError',
      code: 'P9999',
    })
    expect(logFields(new Error('private data'))).toEqual({
      stage: 'task request',
      requestId: 'request-1',
      kind: 'UnexpectedError',
    })
    expect(logFields(new TypeError('cannot read private value'))).toEqual({
      stage: 'task request',
      requestId: 'request-1',
      kind: 'TypeError',
    })
    const custom = new Error('private')
    custom.name = 'secret-user-value'
    expect(logFields(custom)).toEqual({
      stage: 'task request',
      requestId: 'request-1',
      kind: 'UnexpectedError',
    })
  })
})
