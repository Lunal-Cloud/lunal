import { PrismaPg } from '@prisma/adapter-pg'
import { env } from '../config/env.js'
import { PrismaClient } from '../generated/prisma/client.js'

// `prisma dev` (the local database) takes one connection at a time and closes
// the others ("Server has closed the connection"): locally, the pool keeps one.
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(env.DATABASE_URL)

// It listens on 127.0.0.1 only, and its port is one the system also hands out to
// outgoing connections. "localhost" tries ::1 first, where nothing listens, and a
// connection given that same port connects to itself: every query then hangs.
const connectionString = local ? env.DATABASE_URL.replace(/@localhost(?=[:/])/, '@127.0.0.1') : env.DATABASE_URL

const adapter = new PrismaPg({ connectionString, ...(local && { max: 1 }) })

export const prisma = new PrismaClient({ adapter })
