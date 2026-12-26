import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Router } from 'express'
import { env } from '../config/env.js'
import { verifyDaemonToken } from '../lib/crypto.js'
import { prisma } from '../lib/prisma.js'
import { getObject, presignGet, r2Enabled } from '../lib/r2.js'

/*
 * The daemon's binaries, for sandboxes to install or update it at start.
 * CI (.github/workflows/sandbox-image.yml) compiles one per architecture and
 * puts them in R2 with a manifest of their hashes; the start script compares
 * the binary it has with the manifest and, when they differ, asks here for a
 * link to download it from. That's how a sandbox from any image, template or old snapshot gets
 * today's daemon. Without R2, or before CI has run, sandboxes use the binary
 * baked into their image, as before.
 */

/** The -musl ones are for Alpine images, where the glibc builds can't start. darwin and windows: Macs and Windows machines (Instabox). */
export const DAEMON_TARGETS = [
  'linux-x64',
  'linux-arm64',
  'linux-x64-musl',
  'linux-arm64-musl',
  'darwin-arm64',
  'darwin-x64',
  'windows-x64',
] as const
export type DaemonTarget = (typeof DAEMON_TARGETS)[number]

const PREFIX = 'daemon'
const LEGACY_MANIFEST_KEY = `${PREFIX}/manifest.json`
const CURRENT_MANIFEST_KEY = `${PREFIX}/manifest-v2.json`
const commitSha = /^[0-9a-f]{40}$/
const checksum = /^[0-9a-f]{64}$/
const CACHE_MS = 5 * 60_000

/** What CI published: the commit it was built from and each binary's SHA-256. */
export interface DaemonManifest {
  build: string
  sha256: Partial<Record<DaemonTarget, string>>
  versioned: boolean
}

let versionedCached: { manifest: DaemonManifest | null; at: number } | null = null
let legacyCached: { manifest: DaemonManifest; at: number } | null = null

const readManifest = async (key: string, versioned: boolean): Promise<DaemonManifest | null> => {
  const response = await getObject(key)
  if (!response) return null
  const body = (await response.json()) as Partial<DaemonManifest> | null
  if (!body || typeof body.build !== 'string' || !body.sha256 || typeof body.sha256 !== 'object' || Array.isArray(body.sha256)) {
    throw new Error(`Invalid daemon manifest: ${key}`)
  }
  const hashes = Object.values(body.sha256)
  if (
    versioned &&
    (!commitSha.test(body.build) || !hashes.length || !hashes.every((hash) => typeof hash === 'string' && checksum.test(hash)))
  ) {
    throw new Error(`Invalid versioned daemon manifest: ${key}`)
  }
  return { build: body.build, sha256: body.sha256, versioned }
}

const logManifestError = (error: unknown) => console.warn('[daemon] manifest unreadable', error instanceof Error ? error.message : error)

const readLegacyManifest = async () => {
  if (legacyCached && Date.now() - legacyCached.at < CACHE_MS) return legacyCached.manifest
  try {
    const manifest = await readManifest(LEGACY_MANIFEST_KEY, false)
    if (manifest) legacyCached = { manifest, at: Date.now() }
    return manifest
  } catch (error) {
    logManifestError(error)
    return legacyCached?.manifest ?? null
  }
}

/** Where a binary built here is (DAEMON_DIR). */
const localBinary = (target: DaemonTarget) =>
  resolve(env.DAEMON_DIR!, `lunal-daemon-${target}${target.startsWith('windows') ? '.exe' : ''}`)

/** Hashes of the binaries built here, by file, until one is built again. */
const localHashes = new Map<string, { sha256: string; mtimeMs: number }>()

const localManifest = async (): Promise<DaemonManifest> => {
  const sha256: DaemonManifest['sha256'] = {}
  for (const target of DAEMON_TARGETS) {
    const file = localBinary(target)
    const found = await stat(file).catch(() => null)
    if (!found) continue
    let hashed = localHashes.get(file)
    if (hashed?.mtimeMs !== found.mtimeMs) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
      hashed = { sha256: hash.digest('hex'), mtimeMs: found.mtimeMs }
      localHashes.set(file, hashed)
    }
    sha256[target] = hashed.sha256
  }
  return { build: 'local', sha256, versioned: false }
}

/** The published manifest (or with DAEMON_DIR, this machine's), or null when there's none (no R2, nothing published yet). */
export const daemonManifest = async (): Promise<DaemonManifest | null> => {
  if (env.DAEMON_DIR) return localManifest()
  if (!r2Enabled) return null
  if (versionedCached && Date.now() - versionedCached.at < CACHE_MS) {
    return versionedCached.manifest ?? (await readLegacyManifest())
  }
  try {
    const manifest = await readManifest(CURRENT_MANIFEST_KEY, true)
    versionedCached = { manifest, at: Date.now() }
    return manifest ?? (await readLegacyManifest())
  } catch (error) {
    logManifestError(error)
    return versionedCached?.manifest ?? legacyCached?.manifest ?? null
  }
}

/** How long a download link works: enough to start the download. */
const LINK_SECONDS = 300

/**
 * GET /daemon/binary/:target, for a sandbox's own daemon token: a short-lived
 * link to the binary in R2, as plain text. The sandbox downloads it from R2
 * directly, so 100 MB binaries don't pass through this server.
 */
export const daemonBinaryRouter = Router()

// Where the link below goes with DAEMON_DIR. Open, as the published ones' links are: the daemon is no secret.
daemonBinaryRouter.get<{ target: string }>('/local/:target', (req, res, next) => {
  const target = req.params.target as DaemonTarget
  if (!env.DAEMON_DIR || !DAEMON_TARGETS.includes(target)) return next()
  res.type('application/octet-stream').sendFile(localBinary(target), (error) => error && next(error))
})

daemonBinaryRouter.get<{ target: string; build?: string }>(['/binary/:target', '/binary/:build/:target'], async (req, res, next) => {
  try {
    const token = req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
    const sandbox = await verifyDaemonToken(token, (id) =>
      prisma.sandbox.findUnique({ where: { id }, select: { status: true, tokenVersion: true } }),
    )
    if (!sandbox || sandbox.status === 'TERMINATED' || sandbox.status === 'ERROR') {
      res.status(401).json({ error: { code: 'unauthorized', message: 'Not a sandbox token.' } })
      return
    }
    const { build } = req.params
    const target = req.params.target as DaemonTarget
    if (env.DAEMON_DIR && DAEMON_TARGETS.includes(target)) {
      // The sandbox's way to this server.
      const url = new URL(env.SANDBOX_API_URL!)
      url.protocol = url.protocol.replace('ws', 'http')
      url.pathname = `${url.pathname.replace(/\/$/, '')}/daemon/local/${target}`
      return void res.type('text/plain').send(url.toString())
    }
    if (!r2Enabled || !DAEMON_TARGETS.includes(target) || (build !== undefined && !commitSha.test(build))) {
      res.status(404).json({ error: { code: 'not_found', message: 'No daemon published for that platform.' } })
      return
    }
    const prefix = build ? `${PREFIX}/${build}` : PREFIX
    const manifest = build
      ? await readManifest(`${prefix}/manifest.json`, true).catch((error: unknown) => {
          logManifestError(error)
          return null
        })
      : await readLegacyManifest()
    if (!manifest?.sha256[target] || (build && manifest.build !== build)) {
      res.status(404).json({ error: { code: 'not_found', message: 'No daemon published for that platform.' } })
      return
    }
    res.type('text/plain').send(await presignGet(`${prefix}/lunal-daemon-${target}`, LINK_SECONDS))
  } catch (error) {
    next(error)
  }
})
