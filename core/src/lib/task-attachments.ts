import { z } from 'zod'

export const MAX_ATTACHMENT_COUNT = 10
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const MAX_ATTACHMENTS_BYTES = 10 * 1024 * 1024

const mimeType = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i
export const safeAttachmentMime = (mime: string) =>
  mime.length <= 100 && mimeType.test(mime) ? mime.toLowerCase() : 'application/octet-stream'

const decodedBytes = (base64: string) => Buffer.byteLength(base64, 'base64')

export const taskAttachments = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(255),
      mime: z.string().trim().max(100).transform(safeAttachmentMime),
      base64: z
        .string()
        .max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4, 'Each file can be up to 5 MB.')
        .refine((value) => decodedBytes(value) <= MAX_ATTACHMENT_BYTES, 'Each file can be up to 5 MB.'),
    }),
  )
  .max(MAX_ATTACHMENT_COUNT, 'Up to 10 files at a time.')
  .refine(
    (files) => files.reduce((sum, file) => sum + decodedBytes(file.base64), 0) <= MAX_ATTACHMENTS_BYTES,
    'Files can be up to 10 MB together.',
  )
