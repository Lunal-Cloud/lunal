import { env } from '../config/env.js'
import { previewSignature } from './crypto.js'

/** Where previews are served: each on its own subdomain of this. */
export const previewBase = new URL(env.PREVIEW_BASE_URL)

/** The preview origin for a sandbox's port. Anyone with it can open the preview: the hostname is the credential. */
export const previewOrigin = (sandboxId: string, port: number) =>
  `${previewBase.protocol}//${sandboxId}-${port}-${previewSignature(sandboxId, port)}.${previewBase.hostname}${previewBase.port ? `:${previewBase.port}` : ''}`

/** Whether previews open anywhere, such as on a phone: not when they're on this computer's own localhost. */
export const previewsArePublic = !/(^|\.)localhost$|^127\.|^\[/.test(previewBase.hostname)
