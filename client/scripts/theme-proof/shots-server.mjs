// Tiny static file server for a generated Nuxt build, with the single-page-app
// fallback a real host would give: an unknown path answers 200.html with 200.
import http from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}

async function isFile(p) {
  try {
    return (await stat(p)).isFile()
  } catch {
    return false
  }
}

async function resolveFile(root, urlPath) {
  const rel = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '')
  const candidates = [path.join(root, rel), path.join(root, rel, 'index.html')]
  for (const c of candidates) {
    if (c.startsWith(root) && (await isFile(c))) return c
  }
  return null
}

// Resolves with { url, close } once listening on a free port (port 0).
export function serveBuild(root) {
  const absRoot = path.resolve(root)
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = new URL(req.url, 'https://x').pathname
      const file = (await resolveFile(absRoot, urlPath)) || path.join(absRoot, '200.html')
      const body = await readFile(file)
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
      })
      res.end(body)
    } catch (e) {
      res.writeHead(500)
      res.end(String(e))
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({ url: `http://localhost:${port}`, port, close: () => new Promise((r) => server.close(r)) })
    })
  })
}
