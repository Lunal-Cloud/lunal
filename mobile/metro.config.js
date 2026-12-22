// https://docs.expo.dev/guides/customizing-metro
const http = require('node:http')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)

// Same-origin API for the web build in dev, as web's Vite does: /api → core.
// A page on a Lunal preview URL can't call http://localhost:4000 (that's the
// viewer's own machine, and http from https), but it can call its own origin.
const core = new URL(process.env.CORE_URL || 'http://localhost:4000')

const proxyToCore = (req, res) => {
  const headers = { ...req.headers, host: core.host }
  // Behind a Lunal preview the gateway rewrites Origin: restore the browser's
  // real one, which core checks against the token's `azp`.
  const forwardedHost = req.headers['x-forwarded-host']
  if (forwardedHost) {
    const proto = String(req.headers['x-forwarded-proto'] ?? 'https').split(',')[0]
    headers.origin = `${proto}://${String(forwardedHost).split(',')[0]}`
  }
  const upstream = http.request(
    { hostname: core.hostname, port: core.port, path: req.url, method: req.method, headers },
    (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers)
      response.pipe(res)
    },
  )
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'core_unreachable', message: `Core isn't answering on ${core.origin}.` } }))
  })
  req.pipe(upstream)
}

const enhance = config.server?.enhanceMiddleware
config.server = {
  ...config.server,
  enhanceMiddleware: (middleware, server) => {
    const next = enhance ? enhance(middleware, server) : middleware
    return (req, res, fallthrough) => (req.url?.startsWith('/api/') ? proxyToCore(req, res) : next(req, res, fallthrough))
  },
}

module.exports = config
