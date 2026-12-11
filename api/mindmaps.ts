import { pool } from './_lib/db.js'
import { waitUntil } from '@vercel/functions'
import { isBot, notifyShareView, readVisit } from '../lib/share-alert.js'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { verifyToken, bearer, secretEquals } from './_lib/auth.js'
import { corsHeaders } from './_lib/cors.js'
import { renderMindmapSvg } from './_lib/render-svg.js'
import { hashPasscode, isUnlocked, sealPasscode, openPasscode } from './_lib/passcode.js'
import { likePattern } from '../src/lib/mapSearch.js'

// Where a share link lives, for the link Notify puts in the alert.
const APP_URL = (process.env.PUBLIC_APP_URL || 'https://mindmaps-bheng.vercel.app').replace(/\/$/, '')

const SECRET = () => (process.env.MINDMAP_JWT_SECRET ?? '').trim()

const ROW = 'id, user_id, name, type, line_style, sharing_enabled, theme_id, nodes, tags, updated_at'

// Keep the copy a save is about to overwrite: at most 1 every 10 minutes, but always
// when the save drops 5+ topics (a wipe), and the newest 50 per map.
async function snapshot(id: string, uid: string, newCount: number, force = false) {
  const r = await pool.query(
    `INSERT INTO mindmap_versions (map_id, user_id, name, type, nodes, saved_at)
     SELECT id, user_id, name, type, nodes, updated_at FROM mindmaps m
     WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL AND ($4 OR jsonb_array_length(nodes) >= $3 + 5 OR NOT EXISTS (
       SELECT 1 FROM mindmap_versions v WHERE v.map_id=m.id AND v.created_at > now() - interval '10 minutes'))
     RETURNING id`,
    [id, uid, newCount, force],
  )
  if (r.rowCount) await pool.query(
    'DELETE FROM mindmap_versions WHERE map_id=$1 AND id NOT IN (SELECT id FROM mindmap_versions WHERE map_id=$1 ORDER BY created_at DESC LIMIT 50)',
    [id],
  )
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  Object.entries(corsHeaders(req.headers?.origin, 'GET, POST, PUT, PATCH, DELETE, OPTIONS')).forEach(([k, v]) => res.setHeader(k, v))
  if (req.method === 'OPTIONS') return res.status(204).end()

  try {
    const { id, user_id } = req.query as Record<string, string>
    void user_id
    // Owner session token, OR a static service key (used by the prod smoke test /
    // AI agents / partners) which authenticates headlessly as the owner.
    const raw = bearer(req.headers)
    const aiKeys = [process.env.MINDMAPS_API_SECRET, process.env.MINDMAPS_API_SECRET_PARTNER, process.env.MINDMAP_AI_API_KEY, process.env.MINDMAP_AI_API_KEY_PARTNER]
      .map(k => (k ?? '').trim()).filter(Boolean)
    const ownerId = (process.env.MINDMAP_USER_ID ?? '').trim()
    let isServiceKey = false
    if (ownerId) {
      for (const key of aiKeys) {
        if (await secretEquals(raw, key)) { isServiceKey = true; break }
      }
    }
    const auth = isServiceKey
      ? { sub: ownerId, email: '', role: 'service' }
      : await verifyToken(raw, SECRET())

    // Public reads: a single shared map by id needs no token; everything else requires the owner.
    if (req.method === 'GET') {
      if (id) {
        const r = await pool.query(
          'SELECT id, user_id, name, type, line_style, sharing_enabled, theme_id, nodes, tags, updated_at, passcode_hash, passcode_enc FROM mindmaps WHERE id=$1 AND deleted_at IS NULL',
          [id],
        )
        if (!r.rows.length) return res.status(404).json({ error: 'Not found' })
        const row = r.rows[0]
        const isOwner = auth && auth.sub === row.user_id
        if (!isOwner && !row.sharing_enabled) return res.status(403).json({ error: 'Not shared' })
        // A passcode-locked share serves nothing - no JSON, no picture - until
        // the visitor has unlocked it on the lock screen (/api/unlock).
        const locked = Boolean(row.passcode_hash)
        if (locked && !isOwner && !isUnlocked(req.headers?.cookie, row.id, row.passcode_hash)) {
          res.setHeader('Cache-Control', 'no-store')
          return res.status(401).json({ error: 'Passcode required', passcode_required: true, id: row.id })
        }
        // ?format=svg -> render the map to a self-contained SVG (docs-ready).
        // Same visibility rules as the JSON read (public if shared, else owner).
        if ((req.query as Record<string, string>).format === 'svg') {
          try {
            const svg = renderMindmapSvg(row)
            res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8')
            res.setHeader('Cache-Control', locked ? 'private, no-store' : 'public, max-age=60')
            return res.status(200).send(svg)
          } catch (e: unknown) {
            return res.status(500).json({ error: 'Failed to render SVG', detail: e instanceof Error ? e.message : String(e) })
          }
        }
        // Never the hash; only the owner gets the passcode back, for their Passcode box.
        const { passcode_hash: _hash, passcode_enc: sealed, ...plain } = row
        void _hash
        if (locked) res.setHeader('Cache-Control', 'private, no-store')
        if (isOwner) return res.json({ ...plain, has_passcode: locked, ...(locked ? { passcode: openPasscode(sealed) } : {}) })
        // Public share view: never expose the owner's user_id to unauthenticated callers.
        const { user_id: rowOwner, ...shared } = plain
        void rowOwner
        // Tell the owner someone opened the link. Card thumbnails (?thumb=1) and
        // link-preview crawlers are not people opening the map, so they stay quiet.
        // waitUntil keeps the alert alive after the response without delaying it.
        const q = req.query as Record<string, string>
        if (q.thumb !== '1' && !isBot(String(req.headers['user-agent'] ?? ''))) {
          waitUntil(notifyShareView(readVisit(req.headers, { id: row.id, title: row.name, link: `${APP_URL}/s/${row.id}` })))
        }
        return res.json({ ...shared, has_passcode: locked })
      }
      // The public demo wall: every shared map tagged `demo`, no token needed.
      if ((req.query as Record<string, string>).scope === 'demo') {
        const r = await pool.query(
          "SELECT id, name, type, sharing_enabled, tags, updated_at FROM mindmaps WHERE sharing_enabled = true AND passcode_hash IS NULL AND deleted_at IS NULL AND 'demo' = ANY(tags) ORDER BY updated_at DESC",
        )
        return res.json(r.rows)
      }
      // Listing a user's maps requires being that user.
      if (!auth) return res.status(401).json({ error: 'Unauthorized' })
      const q = req.query as Record<string, string>
      // Earlier copies of 1 map, newest first; ?version=<n> is 1 copy in full
      if (q.versions) {
        const v = await pool.query(
          'SELECT id, name, saved_at, jsonb_array_length(nodes) AS count FROM mindmap_versions WHERE map_id=$1 AND user_id=$2 ORDER BY created_at DESC',
          [q.versions, auth.sub],
        )
        return res.json(v.rows)
      }
      if (q.version) {
        const v = await pool.query('SELECT id, map_id, name, type, nodes, saved_at FROM mindmap_versions WHERE id=$1 AND user_id=$2', [q.version, auth.sub])
        return v.rows[0] ? res.json(v.rows[0]) : res.status(404).json({ error: 'Not found' })
      }
      // The Trash: deleted maps stay 30 days, then go for good
      if (q.scope === 'trash') {
        await pool.query("DELETE FROM mindmaps WHERE user_id=$1 AND deleted_at < now() - interval '30 days'", [auth.sub])
        const t = await pool.query(
          'SELECT id, name, type, deleted_at, jsonb_array_length(nodes) AS count FROM mindmaps WHERE user_id=$1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC',
          [auth.sub],
        )
        return res.json(t.rows)
      }
      // Home search: the owner's maps with a topic title holding the text, plus up to 3 such titles
      if (q.search?.trim()) {
        const s = await pool.query(
          `SELECT m.id, (array_agg(n->>'title'))[1:3] AS hits
           FROM mindmaps m, jsonb_array_elements(CASE WHEN jsonb_typeof(m.nodes) = 'array' THEN m.nodes ELSE '[]'::jsonb END) n
           WHERE m.user_id=$1 AND m.deleted_at IS NULL AND n->>'title' ILIKE $2
           GROUP BY m.id, m.updated_at ORDER BY m.updated_at DESC LIMIT 50`,
          [auth.sub, likePattern(q.search.slice(0, 200))],
        )
        return res.json(s.rows)
      }
      const r = await pool.query(
        'SELECT id, name, type, sharing_enabled, tags, updated_at, (passcode_hash IS NOT NULL) AS has_passcode FROM mindmaps WHERE user_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC',
        [auth.sub],
      )
      return res.json(r.rows)
    }

    // All writes require a verified identity; user_id comes from the token, never the body.
    if (!auth) return res.status(401).json({ error: 'Unauthorized' })
    const uid = auth.sub

    if (req.method === 'POST') {
      const b = req.body
      const action = (req.query as Record<string, string>).action
      // Put an earlier copy back. The current one is kept first, so a restore can be undone.
      if (action === 'restore-version') {
        await snapshot(b.id, uid, 0, true)
        const r = await pool.query(
          `UPDATE mindmaps m SET name=v.name, type=v.type, nodes=v.nodes, updated_at=now()
           FROM mindmap_versions v WHERE v.id=$1 AND v.map_id=m.id AND m.id=$2 AND m.user_id=$3
           RETURNING ${ROW.split(', ').map(c => `m.${c}`).join(', ')}`,
          [b.version, b.id, uid],
        )
        return r.rows[0] ? res.json(r.rows[0]) : res.status(404).json({ error: 'Not found' })
      }
      if (action === 'untrash') {
        const r = await pool.query('UPDATE mindmaps SET deleted_at=NULL WHERE id=$1 AND user_id=$2 RETURNING id', [b.id, uid])
        return r.rows[0] ? res.json({ ok: true }) : res.status(404).json({ error: 'Not found' })
      }
      if (Array.isArray(b.nodes)) await snapshot(b.id, uid, b.nodes.length)
      const result = await pool.query(
        `INSERT INTO mindmaps (id, user_id, name, type, line_style, sharing_enabled, theme_id, nodes, tags)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO UPDATE SET
           name=$3, type=$4, line_style=$5, sharing_enabled=$6, theme_id=$7, nodes=$8, tags=$9, updated_at=now()
         WHERE mindmaps.user_id=$2
           AND ($10::timestamptz IS NULL OR date_trunc('milliseconds', mindmaps.updated_at) <= $10::timestamptz)
         RETURNING updated_at`,
        [b.id, uid, b.name ?? 'Untitled', b.type ?? 'logic-chart',
         b.line_style ?? 'curved', b.sharing_enabled ?? false,
         b.theme_id ?? 'default', JSON.stringify(b.nodes ?? []), b.tags ?? [],
         b.base_updated_at ?? null],
      )
      if (result.rowCount === 0) {
        // The client built on an older copy than the one stored (a tab left open while
        // the map changed elsewhere): hand back the newer copy instead of writing over it.
        const cur = await pool.query(
          `SELECT ${ROW} FROM mindmaps WHERE id=$1 AND user_id=$2`,
          [b.id, uid],
        )
        if (cur.rows[0]) return res.status(409).json({ error: 'Newer copy stored', current: cur.rows[0] })
        // Otherwise the id belongs to someone else - nothing was written.
        return res.status(404).json({ error: 'Not found' })
      }
      return res.status(201).json({ id: b.id, updated_at: result.rows[0].updated_at })
    }

    if (req.method === 'PUT') {
      const b = req.body
      const targetId = id ?? b.id
      if (!targetId) return res.status(400).json({ error: 'id required' })
      const fields: string[] = []
      const vals: unknown[] = []
      let i = 1
      if (b.name !== undefined)            { fields.push(`name=$${i++}`);            vals.push(b.name) }
      if (b.nodes !== undefined)           { fields.push(`nodes=$${i++}`);           vals.push(JSON.stringify(b.nodes)) }
      if (b.tags !== undefined)            { fields.push(`tags=$${i++}`);            vals.push(b.tags) }
      if (b.sharing_enabled !== undefined) { fields.push(`sharing_enabled=$${i++}`); vals.push(b.sharing_enabled) }
      if (b.theme_id !== undefined)        { fields.push(`theme_id=$${i++}`);        vals.push(b.theme_id) }
      if (!fields.length) return res.status(400).json({ error: 'Nothing to update' })
      if (Array.isArray(b.nodes)) await snapshot(targetId, uid, b.nodes.length)
      fields.push(`updated_at=now()`)
      vals.push(targetId, uid)
      const result = await pool.query(`UPDATE mindmaps SET ${fields.join(',')} WHERE id=$${i++} AND user_id=$${i}`, vals)
      // rowCount 0 means no map with that id is owned by this user - nothing was updated.
      if (result.rowCount === 0) return res.status(404).json({ error: 'Not found' })
      return res.json({ ok: true })
    }

    // PATCH { passcode: string } - lock the share link behind a passcode, "" removes
    // it. Trimmed and lowercased, so the lock screen's check matches. Setting one
    // also shares the map, so the link opens to the lock screen, not "not shared".
    if (req.method === 'PATCH') {
      const b = req.body ?? {}
      const targetId = id ?? b.id
      if (!targetId) return res.status(400).json({ error: 'id required' })
      if (typeof b.passcode !== 'string') return res.status(400).json({ error: 'passcode (string) required' })
      const plainCode = b.passcode.trim().toLowerCase()
      if (plainCode.length > 200) return res.status(400).json({ error: 'passcode is 200 characters at most' })
      const hash = plainCode ? await hashPasscode(plainCode) : null
      const r = await pool.query(
        `UPDATE mindmaps SET passcode_hash=$1::text, passcode_enc=$2::text, sharing_enabled=(sharing_enabled OR $1::text IS NOT NULL)
         WHERE id=$3 AND user_id=$4 RETURNING id, sharing_enabled, (passcode_hash IS NOT NULL) AS has_passcode`,
        [hash, plainCode ? sealPasscode(plainCode) : null, targetId, uid],
      )
      if (!r.rows.length) return res.status(404).json({ error: 'Not found' })
      return res.json({ ...r.rows[0], passcode: plainCode })
    }

    if (req.method === 'DELETE') {
      if (!id) return res.status(400).json({ error: 'id required' })
      // A delete moves the map to the Trash; ?purge=1 removes it for good
      if ((req.query as Record<string, string>).purge === '1') {
        await pool.query('DELETE FROM mindmaps WHERE id=$1 AND user_id=$2', [id, uid])
        await pool.query('DELETE FROM mindmap_versions WHERE map_id=$1 AND user_id=$2', [id, uid])
      } else {
        await pool.query('UPDATE mindmaps SET deleted_at=now() WHERE id=$1 AND user_id=$2', [id, uid])
      }
      return res.json({ ok: true })
    }

    return res.status(405).json({ error: 'Method not allowed' })
  } catch (e: unknown) {
    console.error('mindmaps handler error', e)
    return res.status(500).json({ error: 'Internal error' })
  }
}
