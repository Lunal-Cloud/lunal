import { expect, test, vi } from 'vitest'
import { registerPreviewLinks, previewLink } from '../src/preview-links.ts'
import { Rpc } from '../src/rpc.ts'

const rpc = new Rpc()
registerPreviewLinks(rpc)
const sent = vi.fn((_event: string, _data: unknown) => true)
const asked = (call: number) => sent.mock.calls[call]![1] as { id: string; port: number }

test('asks core for the link, and gives each asker its own answer', async () => {
  await expect(previewLink(1)).rejects.toThrow('isn’t connected')
  rpc.attach(sent)
  await expect(previewLink(1)).rejects.toThrow('can’t give out links yet')
  rpc.previewLinks = true

  const both = [previewLink(4000), previewLink(8081)]
  expect(sent.mock.calls.map(([event]) => event)).toEqual(['preview.link', 'preview.link'])
  rpc.notify('preview.linked', { id: asked(1).id, url: 'https://b' })
  rpc.notify('preview.linked', { id: 'unknown', url: 'https://c' })
  rpc.notify('preview.linked', { id: asked(0).id, url: 'https://a' })
  expect(await Promise.all(both)).toEqual(['https://a', 'https://b'])

  const refused = previewLink(5)
  rpc.notify('preview.linked', { id: asked(2).id, error: 'No.' })
  await expect(refused).rejects.toThrow('No.')

  const cut = previewLink(6)
  rpc.attach(null)
  await expect(cut).rejects.toThrow('lost its connection')
})
