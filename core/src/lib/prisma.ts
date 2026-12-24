import { PrismaPg } from '@prisma/adapter-pg'
import { env } from '../config/env.js'
import { PrismaClient } from '../generated/prisma/client.js'

/**
 * `prisma dev` (local PGlite) takes one connection at a time and listens on
 * 127.0.0.1 on a high ephemeral port (serving `/template1`). Only constrain
 * the pool to `max: 1` for that local dev server — never for a real local or
 * sidecar Postgres (self-hosted VPS, PgBouncer, Cloud SQL Auth Proxy, etc.).
 */
export const isPrismaDevUrl = (databaseUrl: string, nodeEnv: string): boolean => {
  if (nodeEnv === 'production') return false
  try {
    const parsed = new URL(databaseUrl)
    if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') return false
    const port = parsed.port ? Number(parsed.port) : 5432
    if (port === 5432 || port === 6432) return false
    return parsed.pathname === '/template1' || port >= 51_000
  } catch {
    return false
  }
}

export const prismaPoolConfig = (databaseUrl: string, nodeEnv: string, poolMax?: number) => {
  const prismaDev = isPrismaDevUrl(databaseUrl, nodeEnv)
  // `prisma dev` listens on 127.0.0.1 only; "localhost" tries ::1 first and can
  // self-connect on ephemeral ports, hanging every query.
  const connectionString = prismaDev ? databaseUrl.replace(/@localhost(?=[:/])/, '@127.0.0.1') : databaseUrl
  const max = poolMax ?? (prismaDev ? 1 : undefined)
  return { connectionString, ...(max !== undefined && { max }) }
}

const adapter = new PrismaPg(prismaPoolConfig(env.DATABASE_URL, env.NODE_ENV, env.DATABASE_POOL_MAX))

export const prisma = new PrismaClient({ adapter })
