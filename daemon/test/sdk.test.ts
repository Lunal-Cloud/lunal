import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { loadSdk } from '../src/agents/sdk.ts'

let dir: string
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'lunal-sdk-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('an updated SDK is loaded beside the one in use, and a missing update falls back to it', async () => {
  const put = (prefix: string, version: string) => {
    const root = join(dir, prefix, 'lib/node_modules')
    mkdirSync(join(root, 'thing'), { recursive: true })
    writeFileSync(join(root, 'thing/index.mjs'), `export const version = '${version}'`)
    return root
  }
  put('global', 'old')
  const updated = put('week', 'new')
  const env = { ...process.env, npm_config_prefix: join(dir, 'global'), NPM_CONFIG_PREFIX: join(dir, 'global') }
  const version = async (extra = {}) =>
    (await loadSdk<{ version: string }>({ ...env, ...extra }, 'thing/index.mjs', 'Not installed.')).version
  expect(await version()).toBe('old')
  expect(await version({ LUNAL_SDK_ROOT: updated })).toBe('new')
  expect(await version({ LUNAL_SDK_ROOT: join(dir, 'gone') })).toBe('old')
  await expect(loadSdk(env, 'other/index.mjs', 'Not installed.')).rejects.toThrow('Not installed.')
})

test('reads global npm prefix from ~/.npmrc without spawning npm', async () => {
  const home = join(dir, 'home')
  const prefix = join(dir, 'custom-npm')
  const root = join(prefix, 'lib/node_modules')
  mkdirSync(home, { recursive: true })
  mkdirSync(join(root, 'rcpkg'), { recursive: true })
  writeFileSync(join(home, '.npmrc'), `prefix=${prefix}\n`)
  writeFileSync(join(root, 'rcpkg/index.mjs'), `export const fromRc = true`)
  const env = { HOME: home, PATH: '' }
  const loaded = await loadSdk<{ fromRc: boolean }>(env, 'rcpkg/index.mjs', 'Missing.')
  expect(loaded.fromRc).toBe(true)
})
