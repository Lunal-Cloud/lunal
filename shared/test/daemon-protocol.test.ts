import { describe, expect, it } from 'vitest'
import {
  decodeDaemonFrame,
  decodeTerminalData,
  encodeHttpData,
  encodeTerminalData,
  encodeWsMessage,
  MAX_MESSAGE_BYTES,
  maxPreviewMessageBytes,
  parseCoreMessage,
  parseDaemonMessage,
} from '../src/daemon-protocol.js'

describe('daemon binary preview & terminal frames', () => {
  it('round-trips terminal.data frames', () => {
    const payload = new Uint8Array([0x1b, 0x5b, 0x33, 0x32, 0x6d])
    const encoded = encodeTerminalData('term-123', payload)
    expect(decodeTerminalData(encoded)).toEqual({ id: 'term-123', data: payload })
    expect(decodeDaemonFrame(encoded)).toEqual({ kind: 'terminal.data', id: 'term-123', data: payload })
  })

  it('round-trips http.data binary frames without base64', () => {
    const payload = new Uint8Array([0, 1, 2, 255, 128, 64])
    const encoded = encodeHttpData('req-abc-123', payload)
    expect(decodeDaemonFrame(encoded)).toEqual({ kind: 'http.data', id: 'req-abc-123', data: payload })
    expect(decodeTerminalData(encoded)).toBeNull()
  })

  it('round-trips ws.message frames for both binary and text payloads', () => {
    const bin = new Uint8Array([0xde, 0xad, 0xbe, 0xef])
    const binFrame = encodeWsMessage('ws-1', bin, true)
    expect(decodeDaemonFrame(binFrame)).toEqual({ kind: 'ws.message', id: 'ws-1', data: bin, binary: true })

    const text = new TextEncoder().encode('hello world')
    const textFrame = encodeWsMessage('ws-2', text, false)
    expect(decodeDaemonFrame(textFrame)).toEqual({ kind: 'ws.message', id: 'ws-2', data: text, binary: false })
  })

  it('rejects truncated or unknown binary frames', () => {
    expect(decodeDaemonFrame(new Uint8Array([]))).toBeNull()
    expect(decodeDaemonFrame(new Uint8Array([99, 1, 65]))).toBeNull()
    expect(decodeDaemonFrame(new Uint8Array([2, 10, 65]))).toBeNull()
    expect(decodeDaemonFrame(new Uint8Array([3, 1, 10, 65]))).toBeNull()
  })

  it('parses binaryPreview capability in hello and welcome messages', () => {
    const hello = parseDaemonMessage(JSON.stringify({ type: 'hello', token: 'tok', protocol: 1, version: '1.0.0', binaryPreview: true }))
    expect(hello).toMatchObject({ type: 'hello', binaryPreview: true })

    const welcome = parseCoreMessage(
      JSON.stringify({ type: 'welcome', sandboxId: 'sbx1', heartbeatMs: 15000, binaryTerminal: true, binaryPreview: true }),
    )
    expect(welcome).toMatchObject({ type: 'welcome', binaryTerminal: true, binaryPreview: true })
  })
})

it('rejects invalid preview identifiers and unknown WebSocket flags', () => {
  const empty = new Uint8Array()
  expect(decodeDaemonFrame(new Uint8Array([3, 2, 1, 65]))).toBeNull()
  expect(decodeDaemonFrame(new Uint8Array([2, 1, 255]))).toBeNull()
  for (const id of ['', 'x'.repeat(65), 'é']) {
    expect(() => encodeWsMessage(id, empty, true)).toThrow()
    expect(() => encodeHttpData(id, empty)).toThrow()
  }
})

it('accepts an empty payload and preserves only the visible bytes of a subarray', () => {
  const id = 'x'.repeat(64)
  const part = new Uint8Array([8, 9, 10]).subarray(1, 2)
  expect(decodeDaemonFrame(encodeWsMessage(id, part, false))?.data).toEqual(new Uint8Array([9]))
  expect(decodeDaemonFrame(encodeWsMessage(id, new Uint8Array(), true))?.data.byteLength).toBe(0)
})

it('reserves space for the frame header or legacy base64 envelope at the limit', () => {
  const id = '"'.repeat(64)
  const limit = maxPreviewMessageBytes(true)
  expect(encodeWsMessage(id, new Uint8Array(limit), true).length).toBe(MAX_MESSAGE_BYTES)
  expect(() => encodeWsMessage(id, new Uint8Array(limit + 1), true)).toThrow()
  const size = 4 * Math.ceil(maxPreviewMessageBytes(false) / 3)
  const params = { id, data: '', binary: false }
  for (const message of [
    { type: 'notify', method: 'ws.send', params },
    { type: 'event', event: 'ws.message', data: params },
  ]) {
    expect(size + JSON.stringify(message).length).toBeLessThanOrEqual(MAX_MESSAGE_BYTES)
  }
})

it('does not negotiate binary previews for older peers or non-boolean capabilities', () => {
  for (const binaryPreview of [undefined, false, 1, 'true']) {
    const hello = parseDaemonMessage(JSON.stringify({ type: 'hello', token: 't', protocol: 1, version: '1', binaryPreview }))
    const welcome = parseCoreMessage(JSON.stringify({ type: 'welcome', sandboxId: 'sbx', heartbeatMs: 1000, binaryPreview }))
    expect(hello?.type === 'hello' && hello.binaryPreview).toBeUndefined()
    expect(welcome?.type === 'welcome' && welcome.binaryPreview).toBe(false)
  }
})
