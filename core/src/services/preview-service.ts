import { notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { taskSandbox } from './task-service.js'
import { devtoolsToken } from '../lib/crypto.js'
import { DEVTOOLS_UI_VERSION } from './devtools-service.js'
import { previewOrigin, previewsArePublic } from '../lib/preview-url.js'
import { notifyDaemon, onDaemonEvent } from './daemon-gateway.js'
import { DESKTOP_PORT } from './desktop-access.js'

/*
 * Previews of servers running in a task's sandbox, served by our gateway
 * (preview-gateway.ts) on their own origin, through the sandbox's daemon.
 */

export interface Preview {
  url: string
  /** For the browser view's DevTools panel: pages and panel meet under the token. */
  devtools: { token: string; uiVersion: string }
}

/** The preview link for `port` in the task's sandbox. */
export const openPreview = async (userId: string, taskId: string, port: number): Promise<Preview> => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true } })
  if (!task) throw notFoundError('Task not found.')
  // Saved and removed while idle: brought back (its start scripts start the dev server again).
  const sandbox = task.sandbox && task.sandbox.status !== 'TERMINATED' && task.sandbox.status !== 'ERROR' ? task.sandbox : await taskSandbox(userId, taskId)
  return { url: previewOrigin(sandbox.id, port), devtools: { token: devtoolsToken(sandbox.id), uiVersion: DEVTOOLS_UI_VERSION } }
}

/** Gives an agent the public link to a port in its own sandbox when it asks (its `preview_link` tool, in the daemon). */
export const servePreviewLinks = () =>
  onDaemonEvent('preview.link', (sandboxId, data) => {
    const { id, port } = (data ?? {}) as { id?: unknown; port?: unknown }
    if (typeof id !== 'string' || !id || id.length > 64) return
    const answer = (result: { url: string } | { error: string }) => notifyDaemon(sandboxId, 'preview.linked', { id, ...result })
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return answer({ error: 'A port is a number from 1 to 65535.' })
    if (port === DESKTOP_PORT) return answer({ error: 'That port is the desktop’s: the user has it in the Desktop view.' })
    if (!previewsArePublic) return answer({ error: 'This Lunal server has no public address for previews (PREVIEW_BASE_URL). The user can open the port in the Browser view.' })
    answer({ url: previewOrigin(sandboxId, port) })
  })
