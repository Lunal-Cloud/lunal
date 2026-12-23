import express, { Router } from 'express'
import { z } from 'zod'
import { machineFacts } from '../services/machine-gateway.js'
import { claimPairing, isMachineToken } from '../services/machine-service.js'

/** What `lunal-cli worker` calls over HTTP, with no session: its code, then its token, is the login. */
export const workerRouter = Router()

workerRouter.post('/pair', express.json({ limit: '10kb' }), async (req, res) => {
  const body = z.object({ code: z.string().min(1).max(40), machine: machineFacts, version: z.string().max(40) }).parse(req.body)
  res.set('Cache-Control', 'no-store')
  res.json({ data: await claimPairing(body) })
})

/** Whether the worker's token still counts: 204, or 401. */
workerRouter.get('/check', async (req, res) => {
  const token = req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
  res.status((await isMachineToken(token)) ? 204 : 401).end()
})
