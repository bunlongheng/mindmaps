import { pool } from './_lib/db.js'
import type { VercelRequest, VercelResponse } from '@vercel/node'

function esc(s: string) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c)) }

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const id = (req.query.id ?? '') as string
  if (!id) return res.redirect(301, '/')
  // id is interpolated into the response HTML (og:url + the meta refresh below), so constrain it
  // to a UUID - this closes the reflected-XSS / open-redirect vector a crafted id would otherwise open.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return res.redirect(301, '/')

  let name = 'Mindmaps'
  let desc = 'Visual mind map and diagram tool'
  let nodeCount = 0
  let locked = false

  try {
    const r = await pool.query('SELECT name, nodes, passcode_hash IS NOT NULL AS locked FROM mindmaps WHERE id=$1 AND sharing_enabled=true AND deleted_at IS NULL', [id])
    if (r.rows.length) {
      name = r.rows[0].name || 'Untitled'
      locked = Boolean(r.rows[0].locked)
      const nodes = r.rows[0].nodes
      nodeCount = Array.isArray(nodes) ? nodes.length : 0
      // A locked map previews as locked: its title, never anything inside it.
      desc = locked ? 'Passcode protected. Type the passcode to open it.' : `${name} - ${nodeCount} node${nodeCount !== 1 ? 's' : ''}`
    }
  } catch { /* fall through with defaults */ }

  const base = 'https://mindmaps-bheng.vercel.app'
  // /s/<id> is the one canonical share URL - vercel.json rewrites it here, so the
  // link a human copies and the link an unfurler crawls are the same string.
  const url = `${base}/s/${id}`
  const image = `${base}/api/og-image?id=${id}${locked ? '&l=1' : ''}`
  const safeName = esc(name)
  const safeDesc = esc(desc)

  res.setHeader('Content-Type', 'text/html')
  res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=86400')
  res.send(`<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>${safeName} - Mindmaps</title>
  <meta property="og:type" content="website"/>
  <meta property="og:title" content="${safeName}"/>
  <meta property="og:description" content="${safeDesc}"/>
  <meta property="og:image" content="${image}"/>
  <meta property="og:image:type" content="image/png"/>
  <meta property="og:image:width" content="1200"/>
  <meta property="og:image:height" content="630"/>
  <meta property="og:image:alt" content="${safeName}"/>
  <meta property="og:url" content="${url}"/>
  <meta property="og:site_name" content="Mindmaps"/>
  <meta name="twitter:card" content="summary_large_image"/>
  <meta name="twitter:title" content="${safeName}"/>
  <meta name="twitter:description" content="${safeDesc}"/>
  <meta name="twitter:image" content="${image}"/>
  <meta http-equiv="refresh" content="0;url=/?share=${id}"/>
</head>
<body>Redirecting...</body>
</html>`)
}
