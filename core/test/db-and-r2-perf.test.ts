import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isPrismaDevUrl, prismaPoolConfig } from '../src/lib/prisma.js'
import { buildDeleteObjectsPayload } from '../src/lib/r2.js'

describe('prismaPoolConfig', () => {
  it('caps max=1 and rewrites localhost only for local prisma dev URLs', () => {
    expect(isPrismaDevUrl('postgres://postgres:postgres@localhost:51214/template1?sslmode=disable', 'development')).toBe(true)
    expect(prismaPoolConfig('postgres://postgres:postgres@localhost:51214/template1?sslmode=disable', 'development')).toEqual({
      connectionString: 'postgres://postgres:postgres@127.0.0.1:51214/template1?sslmode=disable',
      max: 1,
    })
  })

  it('does not infer prisma dev just from a high local port', () => {
    const local = 'postgres://dev@localhost:55432/lunal'
    expect(prismaPoolConfig(local, 'development')).toEqual({ connectionString: local })
    const dev = 'postgres://postgres:postgres@localhost:40911/template1?sslmode=disable'
    expect(prismaPoolConfig(dev, 'development')).toEqual({ connectionString: dev.replace('localhost', '127.0.0.1'), max: 1 })
    expect(prismaPoolConfig(dev, 'test', 3).max).toBe(3)
  })

  it('never forces max=1 for production or standard local Postgres / PgBouncer', () => {
    expect(prismaPoolConfig('postgres://user:pass@localhost:5432/lunal', 'development')).toEqual({
      connectionString: 'postgres://user:pass@localhost:5432/lunal',
    })
    expect(prismaPoolConfig('postgres://user:pass@127.0.0.1:6432/lunal', 'production')).toEqual({
      connectionString: 'postgres://user:pass@127.0.0.1:6432/lunal',
    })
    expect(prismaPoolConfig('postgres://user:pass@127.0.0.1:51214/template1', 'production')).toEqual({
      connectionString: 'postgres://user:pass@127.0.0.1:51214/template1',
    })
    expect(prismaPoolConfig('postgres://user:pass@localhost:5432/lunal', 'production', 20)).toEqual({
      connectionString: 'postgres://user:pass@localhost:5432/lunal',
      max: 20,
    })
  })
})

describe('R2 batch DeleteObjects payload', () => {
  it('escapes XML characters and computes matching Content-MD5', () => {
    const { body, contentMd5 } = buildDeleteObjectsPayload(['a/b&c<1>.txt', 'd/"e\'f".bin'])
    expect(body).toContain('<Key>a/b&amp;c&lt;1&gt;.txt</Key>')
    expect(body).toContain('<Key>d/&quot;e&apos;f&quot;.bin</Key>')
    expect(contentMd5).toBe(createHash('md5').update(body, 'utf8').digest('base64'))
  })
})
