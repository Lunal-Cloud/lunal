import { createHash } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import { deleteObjects, deletePrefix } from '../src/lib/r2.js'

vi.mock('../src/config/env.js', () => ({
  env: { R2_ACCOUNT_ID: 'test', R2_BUCKET: 'bucket', R2_ACCESS_KEY_ID: 'test', R2_SECRET_ACCESS_KEY: 'test' },
}))

afterEach(() => vi.unstubAllGlobals())

const page = (keys: string[], more = false, token = '') =>
  new Response(
    '<ListBucketResult><IsTruncated>' +
      more +
      '</IsTruncated>' +
      keys.map((key) => '<Contents><Key>' + key + '</Key></Contents>').join('') +
      (token ? '<NextContinuationToken>' + token + '</NextContinuationToken>' : '') +
      '</ListBucketResult>',
  )

test('lists the whole prefix before deleting in signed batches and preserves the exact keys', async () => {
  const batches: string[] = []
  const requests: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    requests.push(request.method)
    if (request.method === 'GET') {
      expect(url.searchParams.get('prefix')).toBe('task/')
      if (requests.length === 1)
        return page(
          Array.from({ length: 1000 }, (_, i) => 'task/' + i),
          true,
          'a&amp;b+',
        )
      expect(url.searchParams.get('continuation-token')).toBe('a&b+')
      return page(['task/it&#39;s &amp; x&#13;&#10;'])
    }
    expect(url.searchParams.has('delete')).toBe(true)
    const body = await request.text()
    expect(request.headers.get('Content-MD5')).toBe(createHash('md5').update(body).digest('base64'))
    batches.push(body)
    return new Response('<DeleteResult/>')
  })
  await deletePrefix('task/')
  expect(requests).toEqual(['GET', 'GET', 'POST', 'POST'])
  expect(batches.map((body) => body.match(/<Object>/g)?.length)).toEqual([1000, 1])
  expect(batches[1]).toContain('<Key>task/it&apos;s &amp; x&#13;&#10;</Key>')
})

test.each([
  ['missing continuation token', () => page(['task/one'], true)],
  ['key outside the prefix', () => page(['other/one'])],
  ['incomplete listing', () => new Response('<ListBucketResult><Key>task/one</Key>')],
  ['a missing key', () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated><KeyCount>1</KeyCount></ListBucketResult>')],
] as const)('stops before deleting on %s', async (_, response) => {
  const fetch = vi.fn().mockImplementationOnce(response).mockResolvedValueOnce(new Response('<DeleteResult/>'))
  vi.stubGlobal('fetch', fetch)
  await expect(deletePrefix('task/')).rejects.toThrow()
  expect(fetch).toHaveBeenCalledOnce()
})

test('a repeated continuation token never starts a delete', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(page(['task/one'], true, 'next'))
    .mockResolvedValueOnce(page(['task/two'], true, 'next'))
  vi.stubGlobal('fetch', fetch)
  await expect(deletePrefix('task/')).rejects.toThrow('continuation token')
  expect(fetch).toHaveBeenCalledTimes(2)
})

test.each([
  '<DeleteResult><Error><Code>AccessDenied</Code></Error></DeleteResult>',
  '<DeleteResult><Error xmlns="urn:s3"><Code>AccessDenied</Code></Error></DeleteResult>',
  '<DeleteResult>',
])('stops after an unsuccessful batch even with HTTP 200', async (body) => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(body)).mockResolvedValueOnce(new Response('<DeleteResult/>'))
  vi.stubGlobal('fetch', fetch)
  await expect(deleteObjects(Array.from({ length: 1001 }, (_, i) => String(i)))).rejects.toThrow()
  expect(fetch).toHaveBeenCalledOnce()
})
