/*
 * What the viewer page and the screen server say to each other: binary
 * messages, the first byte their kind. Those a person causes have the numbers
 * the Linux desktop's do, so core counts them as use (isDesktopInput in
 * @lunal/shared). The page's side is written out in page.ts.
 *
 *   server → page   1 frame      key (0/1), number u32, the picture (AVCC)
 *                   2 config     the video's setup (avcC)
 *                   3 cursor     its CSS name
 *                   6 clipboard  text
 *   page → server   1 drawn      the number u32 of the latest frame it has
 *                   4 key        down (0/1), text (0/1), code's length, code, key
 *                   5 mouse      buttons, x u16, y u16 (of 65535), wheel x i16, wheel y i16
 *                   6 clipboard  text
 */
export const FRAME = 1
export const CONFIG = 2
export const CURSOR = 3
export const DRAWN = 1
export const KEY = 4
export const MOUSE = 5
export const CLIPBOARD = 6

export const MAX_CLIPBOARD_BYTES = 1024 * 1024

export type Input =
  | { type: 'drawn'; frame: number }
  | { type: 'key'; down: boolean; text: boolean; code: string; key: string }
  | { type: 'mouse'; buttons: number; x: number; y: number; wheelX: number; wheelY: number }
  | { type: 'clipboard'; text: string }

export const message = (kind: number, ...parts: Uint8Array[]) => Buffer.concat([Buffer.from([kind]), ...parts])

export const frameMessage = (number: number, key: boolean, data: Uint8Array) => {
  const head = Buffer.alloc(6)
  head[0] = FRAME
  head[1] = key ? 1 : 0
  head.writeUInt32BE(number, 2)
  return Buffer.concat([head, data])
}

/** A message from the page, or null if it isn't one. */
export const parseInput = (data: Buffer): Input | null => {
  switch (data[0]) {
    case DRAWN:
      return data.length === 5 ? { type: 'drawn', frame: data.readUInt32BE(1) } : null
    case KEY: {
      if (data.length < 4 || data.length > 128 || data.length < 4 + data[3]!) return null
      const end = 4 + data[3]!
      return {
        type: 'key',
        down: data[1] === 1,
        text: data[2] === 1,
        code: data.toString('latin1', 4, end),
        key: data.toString('utf8', end),
      }
    }
    case MOUSE:
      return data.length === 10
        ? {
            type: 'mouse',
            buttons: data[1]!,
            x: data.readUInt16BE(2),
            y: data.readUInt16BE(4),
            wheelX: data.readInt16BE(6),
            wheelY: data.readInt16BE(8),
          }
        : null
    case CLIPBOARD:
      return data.length <= MAX_CLIPBOARD_BYTES + 1 ? { type: 'clipboard', text: data.toString('utf8', 1) } : null
    default:
      return null
  }
}
