import { env } from '../config/env.js'
import { previewSignature } from './crypto.js'

/** Where previews are served: each on its own subdomain of this. */
export const previewBase = new URL(env.PREVIEW_BASE_URL)

/** The preview origin for a sandbox's port. Anyone with it can open the preview: the hostname is the credential. */
export const previewOrigin = (sandboxId: string, port: number) =>
  `${previewBase.protocol}//${sandboxId}-${port}-${previewSignature(sandboxId, port)}.${previewBase.hostname}${previewBase.port ? `:${previewBase.port}` : ''}`

/** Whether previews open anywhere, such as on a phone: not when they're on this computer's own localhost. */
export const previewsArePublic = !/(^|\.)localhost$|^127\.|^\[/.test(previewBase.hostname)

/** Redirects to localhost stay on the preview origin. */
export const localLocation = (location: string, port: number) => {
  try {
    // A non-local base leaves relative redirects for the browser to resolve against the current page.
    const target = new URL(location, 'http://preview')
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return location
    const targetPort = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
    if (targetPort !== port || !['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(target.hostname)) return location
    // An initial // would turn the first path segment into a hostname.
    const prefix = target.pathname.startsWith('//') ? '/.' : ''
    return `${prefix}${target.pathname}${target.search}${target.hash}`
  } catch {
    return location
  }
}
