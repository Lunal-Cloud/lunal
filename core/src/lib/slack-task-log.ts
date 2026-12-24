import { Prisma } from '../generated/prisma/client.js'
import { HttpError } from './http-error.js'
import { SlackError } from './slack-client.js'

const prismaKinds = new Map([
  ['P1000', 'DatabaseAuthenticationFailed'],
  ['P1001', 'DatabaseUnreachable'],
  ['P1002', 'DatabaseConnectionTimeout'],
  ['P1017', 'DatabaseConnectionClosed'],
  ['P2002', 'DatabaseUniqueConstraint'],
  ['P2003', 'DatabaseForeignKeyConstraint'],
  ['P2011', 'DatabaseNotNullConstraint'],
  ['P2021', 'DatabaseTableMissing'],
  ['P2022', 'DatabaseColumnMissing'],
  ['P2024', 'DatabasePoolTimeout'],
  ['P2025', 'DatabaseRecordNotFound'],
  ['P2028', 'DatabaseTransactionError'],
  ['P2034', 'DatabaseTransactionConflict'],
  ['P2037', 'DatabaseConnectionLimit'],
])

const postgresKinds = new Map([
  ['23502', 'DatabaseNotNullConstraint'],
  ['23503', 'DatabaseForeignKeyConstraint'],
  ['23505', 'DatabaseUniqueConstraint'],
  ['23514', 'DatabaseCheckConstraint'],
  ['40001', 'DatabaseSerializationFailure'],
  ['40P01', 'DatabaseDeadlock'],
  ['42P01', 'DatabaseTableMissing'],
  ['42703', 'DatabaseColumnMissing'],
  ['53300', 'DatabaseConnectionLimit'],
  ['57014', 'DatabaseQueryCancelled'],
])

const property = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined

const postgresState = (value: unknown) => (typeof value === 'string' && /^[0-9]{2}[A-Z0-9]{3}$/.test(value) ? value : undefined)

const builtInErrorNames = new Set([
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'URIError',
  'EvalError',
  'AggregateError',
  'AbortError',
  'TimeoutError',
])

const failureFields = (error: unknown): { kind: string; code?: string; sqlState?: string } => {
  if (error instanceof SlackError || error instanceof HttpError) {
    return {
      kind: error instanceof SlackError ? 'SlackError' : 'HttpError',
      code: /^[a-z0-9_]{1,64}$/.test(error.code) ? error.code : undefined,
    }
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientInitializationError) {
    const rawCode = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : error.errorCode
    const code = rawCode && /^P\d{4}$/.test(rawCode) ? rawCode : undefined
    const meta = error instanceof Prisma.PrismaClientKnownRequestError ? error.meta : undefined
    const driverCause = property(property(meta, 'driverAdapterError'), 'cause')
    const sqlState =
      postgresState(property(driverCause, 'originalCode')) ?? (code === 'P2010' ? postgresState(property(meta, 'code')) : undefined)
    return {
      kind:
        (code && prismaKinds.get(code)) ||
        (sqlState && postgresKinds.get(sqlState)) ||
        (error instanceof Prisma.PrismaClientInitializationError ? 'DatabaseInitializationError' : 'DatabaseQueryError'),
      code,
      ...(sqlState && { sqlState }),
    }
  }
  if (error instanceof Prisma.PrismaClientValidationError) return { kind: 'DatabaseQueryValidationError' }
  if (error instanceof Prisma.PrismaClientUnknownRequestError) return { kind: 'DatabaseQueryError' }
  if (error instanceof Prisma.PrismaClientRustPanicError) return { kind: 'DatabaseEngineError' }

  const sqlState = error instanceof Error ? postgresState(property(error, 'code')) : undefined
  if (sqlState && (postgresKinds.has(sqlState) || typeof property(error, 'severity') === 'string')) {
    return { kind: postgresKinds.get(sqlState) ?? 'PostgresError', sqlState }
  }

  return { kind: error instanceof Error && builtInErrorNames.has(error.name) ? error.name : 'UnexpectedError' }
}

/** Log correlation and failure class without payloads, tokens or database error text. */
export const logSlackTaskFailure = (stage: string, requestId: string, error: unknown) => {
  console.warn('Slack task operation failed', { stage, requestId, ...failureFields(error) })
}
