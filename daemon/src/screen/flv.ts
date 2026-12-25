/*
 * The encoder's output, frame by frame. ffmpeg writes FLV because each piece
 * says how long it is: a frame can go on as soon as it's made. A bare H.264
 * stream only shows where one ends by the next one starting, and a still
 * screen has no next one.
 */

/** `config` is the stream's setup (avcC), sent first; a frame is AVCC, as WebCodecs takes it. */
export interface Piece {
  type: 'config' | 'frame'
  key: boolean
  data: Uint8Array
}

const FILE_HEADER = 13
const TAG_HEADER = 11
const VIDEO_TAG = 9
/** Frame type and codec, packet type, three bytes of time offset. */
const VIDEO_HEADER = 5

/** Takes the output as it comes, and gives back the pieces complete so far. */
export const flvReader = () => {
  let held = Buffer.alloc(0)
  let started = false
  return (chunk: Uint8Array): Piece[] => {
    held = held.length ? Buffer.concat([held, chunk]) : Buffer.from(chunk)
    const pieces: Piece[] = []
    let at = 0
    if (!started) {
      if (held.length < FILE_HEADER) return pieces
      started = true
      at = FILE_HEADER
    }
    while (held.length >= at + TAG_HEADER) {
      const size = held.readUIntBE(at + 1, 3)
      const body = at + TAG_HEADER
      // After each tag comes its length again.
      const next = body + size + 4
      if (held.length < next) break
      if (held[at] === VIDEO_TAG && size > VIDEO_HEADER && held[body + 1]! <= 1) {
        pieces.push({
          type: held[body + 1] === 0 ? 'config' : 'frame',
          key: held[body]! >> 4 === 1,
          data: held.subarray(body + VIDEO_HEADER, body + size),
        })
      }
      at = next
    }
    held = held.subarray(at)
    return pieces
  }
}
