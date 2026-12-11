import http from 'node:http'
import { handleApi, type ApiContext } from './api'

export interface ListenerHandle {
  port: number
  close(): Promise<void>
}

/**
 * Loopback-only HTTP listener (ARCHITECTURE 2.7). Bound to 127.0.0.1, GET and HEAD only,
 * no CORS headers, no request body is ever read.
 */
export function startListener(ctx: ApiContext, port: number, log: (msg: string) => void = () => undefined): Promise<ListenerHandle> {
  const server = http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' }).end()
        return
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const r = handleApi(ctx, decodeURIComponent(url.pathname), url.searchParams)
      const body = typeof r.body === 'string' ? Buffer.from(r.body) : r.body
      res.writeHead(r.status, {
        'Content-Type': r.type,
        'Content-Length': body.length,
        'Cache-Control': r.maxAge ? `public, max-age=${r.maxAge}` : 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(req.method === 'HEAD' ? undefined : body)
    } catch (e) {
      log(`request failed: ${e instanceof Error ? e.message : String(e)}`)
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end('{"error":"bad request"}')
    }
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 10_000

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address()
      const actual = typeof addr === 'object' && addr ? addr.port : port
      resolve({
        port: actual,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections()
            server.close(() => done())
          })
      })
    })
  })
}
