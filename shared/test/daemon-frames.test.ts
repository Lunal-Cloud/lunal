import { expect, test } from 'vitest'
import { decodeDaemonFrame, encodeSocketData, encodeTerminalData } from '../src/daemon-protocol.ts'

const bytes = new Uint8Array([0, 255, 1, 128])

test('terminal output and sockets’ messages come back as they went', () => {
  expect(decodeDaemonFrame(encodeTerminalData('t1', bytes))).toEqual({ event: 'terminal.data', id: 't1', data: bytes })
  expect(decodeDaemonFrame(encodeSocketData('s1', bytes, true))).toEqual({ event: 'ws.message', id: 's1', data: bytes, binary: true })
  expect(decodeDaemonFrame(encodeSocketData('s1', new Uint8Array(), false))).toEqual({
    event: 'ws.message',
    id: 's1',
    data: new Uint8Array(),
    binary: false,
  })
})

test('anything else is dropped', () => {
  for (const frame of [[], [2], [9, 1, 65], [2, 0, 65], [2, 5, 65], [2, 65, ...Array<number>(70).fill(65)]])
    expect(decodeDaemonFrame(new Uint8Array(frame))).toBeNull()
})
