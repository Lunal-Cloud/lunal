import { describe, expect, test } from 'vitest'
import { VERCEL_REGIONS, vercelRegion, vercelSource } from '../src/sandbox/providers/vercel-source.ts'

const image = 'ghcr.io/rinkitadhana/lunal/sandbox'
const digest = '@sha256:' + 'a'.repeat(64)

describe('vercelSource', () => {
  test.each([undefined, '', image, image + ':latest', image + digest, image + ':beta' + digest, ' ' + image + ':v2 '])(
    'uses node24 for %j',
    (template) => {
      expect(vercelSource(template)).toEqual({ runtime: 'node24' })
    },
  )

  test('keeps explicit runtimes, custom images and snapshots', () => {
    expect(vercelSource('python3.13')).toEqual({ runtime: 'python3.13' })
    const custom = image + '-custom:latest'
    expect(vercelSource(custom)).toEqual({ image: custom })
    expect(vercelSource(image, 'snap')).toEqual({ source: { type: 'snapshot', snapshotId: 'snap' } })
  })
})

test('a sandbox starts in the region picked, or where its snapshot is', () => {
  expect(VERCEL_REGIONS[0]!.value).toBe('iad1')
  expect(vercelRegion(undefined)).toBeUndefined()
  expect(vercelRegion('fra1')).toBe('fra1')
  expect(vercelRegion('fra1', ['iad1', 'fra1'])).toBe('fra1')
  expect(vercelRegion('fra1', ['iad1'])).toBe('iad1')
  expect(vercelRegion(undefined, ['bom1'])).toBe('bom1')
})
