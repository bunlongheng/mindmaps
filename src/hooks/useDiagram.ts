import { useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { showToast } from '../components/CuteToast'
import { useMindmapStore } from '../store/mindmapStore'
import { ROOT_COLORS } from '../lib/color'
import { nodeHeight, nodeMinWidth } from '../lib/nodeMetrics'
import { endSession } from '../lib/session'
import type { Diagram, DiagramMeta, MindmapNode } from '../types'

// ── API config ─────────────────────────────────────────────────────────────
const API_BASE = '/api/mindmaps'

// Attach the signed session token (set at login) to every API call.
export function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  let token: string | null = null
  try { token = localStorage.getItem('mindmaps:token') } catch { /* no storage */ }
  if (token) h['Authorization'] = `Bearer ${token}`
  return h
}

// Fire-and-forget server sync (localStorage already saved). On failure - network error
// OR a non-2xx response - surface a non-blocking toast so a failed save/delete is not
// silently mistaken for success and the local copy diverging from the server is visible.
function syncToServer(url: string, init: RequestInit, label: string): Promise<void> {
  return fetch(url, init)
    .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`) })
    .catch(() => { showToast(`Saved locally - "${label}" not synced`, { color: '#f59e0b' }) })
}

// The server version each map was last loaded or saved at. A save says which version
// it built on, so a tab left open on an old copy can't write over a newer one.
const baseVersion = new Map<string, string>()
// Saves go out 1 at a time, so a tab never trips over its own earlier save
let saveChain: Promise<unknown> = Promise.resolve()
let retryTimer: ReturnType<typeof setTimeout> | null = null

// ── localStorage helpers ────────────────────────────────────────────────────

const LS_LIST = 'mindmaps:list'
const lsKey = (id: string) => `mindmaps:diagram:${id}`

function lsGetList(): DiagramMeta[] {
  try {
    const list: DiagramMeta[] = JSON.parse(localStorage.getItem(LS_LIST) ?? '[]')
    return list.sort((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime())
  } catch { return [] }
}
function lsSaveList(list: DiagramMeta[]) {
  try { localStorage.setItem(LS_LIST, JSON.stringify(list)) } catch { /* storage full */ }
}
function lsGetDiagram(id: string): Diagram | null {
  try {
    return JSON.parse(localStorage.getItem(lsKey(id)) ?? 'null')
  } catch { return null }
}
function lsSaveDiagram(d: Diagram) {
  const now = new Date().toISOString()
  // The owner's plain passcode never lands in localStorage.
  const { passcode: _passcode, ...rest } = d
  void _passcode
  const saved = { ...rest, updatedAt: now }
  try { localStorage.setItem(lsKey(d.id), JSON.stringify(saved)) } catch {
    // Storage full: drop the other maps' cached copies (the server has them) and try
    // again. It must never throw, or the server save after it would not run.
    for (const m of lsGetList()) if (m.id !== d.id) localStorage.removeItem(lsKey(m.id))
    try { localStorage.setItem(lsKey(d.id), JSON.stringify(saved)) } catch { /* server save still runs */ }
  }
  const list = lsGetList()
  const idx = list.findIndex(m => m.id === d.id)
  const existingMeta = list.find(m => m.id === d.id)
  const meta: DiagramMeta = { id: d.id, name: d.name, type: d.type, updatedAt: now, tags: d.tags ?? existingMeta?.tags ?? [] }
  if (idx >= 0) list[idx] = meta; else list.unshift(meta)
  lsSaveList(list)
}
export function lsDeleteDiagram(id: string) {
  localStorage.removeItem(lsKey(id))
  lsSaveList(lsGetList().filter(m => m.id !== id))
}

// ── DB row → Diagram ─────────────────────────────────────────────────────────

// Some legacy/AI-generated rows were saved with type 'logic' (not a valid
// DiagramType). Map anything unrecognized to 'logic-chart' so layout + rendering
// never break. Resaving the map heals the stored value.
const VALID_TYPES: Diagram['type'][] = ['logic-chart', 'mindmap', 'graph', 'fishbone', 'timeline', 'honeycomb']
function normalizeType(t: unknown): Diagram['type'] {
  return VALID_TYPES.includes(t as Diagram['type']) ? (t as Diagram['type']) : 'logic-chart'
}

function rowToDiagram(row: Record<string, unknown>): Diagram {
  const rawNodes = (row.nodes ?? []) as Record<string, unknown>[]
  const nodes: MindmapNode[] = rawNodes.map(n => ({
    id:                 n.id as string,
    title:              n.title as string,
    color:              n.color as string,
    // Dropping these made a map open in palette colours / shared widths / fully expanded,
    // unlike the card and share image, and the next save wiped them from the stored map.
    colorMode:          (n.colorMode ?? undefined) as MindmapNode['colorMode'],
    widthMode:          (n.widthMode ?? undefined) as MindmapNode['widthMode'],
    collapsed:          (n.collapsed ?? undefined) as boolean | undefined,
    parentId:           (n.parentId ?? null) as string | null,
    depth:              n.depth as number,
    x:                  n.x as number,
    y:                  n.y as number,
    width:              n.width as number,
    height:             n.height as number,
    sortOrder:          n.sortOrder as number,
    manuallyPositioned: n.depth === 0 ? false : (n.manuallyPositioned ?? false) as boolean,
    fontSize:           (n.fontSize && n.fontSize !== 13) ? n.fontSize as number : undefined,
    bold:               (n.bold ?? undefined) as boolean | undefined,
    italic:             (n.italic ?? undefined) as boolean | undefined,
    textAlign:          (n.textAlign ?? undefined) as 'left' | 'center' | 'right' | undefined,
    borderColor:        (n.borderColor ?? undefined) as string | undefined,
    borderWidth:        (n.borderWidth ?? undefined) as number | undefined,
    icon:               (n.icon ?? undefined) as string | undefined,
    emoji:              (n.emoji ?? undefined) as string | undefined,
    shape:              (n.shape ?? undefined) as 'circle' | 'pill' | undefined,
    url:                (n.url ?? undefined) as string | undefined,
    branchGap:          (n.branchGap ?? undefined) as number | undefined,
    // Root-only look settings. Dropping these here made the editor fall back to the
    // default look (a mesh comb, an inward ring, no gloss) for a map whose stored
    // root said otherwise, so the canvas disagreed with the home card and share image.
    gloss:              (n.gloss ?? undefined) as boolean | undefined,
    combStyle:          (n.combStyle ?? undefined) as MindmapNode['combStyle'],
    combSize:           (n.combSize ?? undefined) as MindmapNode['combSize'],
    ringSize:           (n.ringSize ?? undefined) as MindmapNode['ringSize'],
    note:               (n.note ?? undefined) as MindmapNode['note'],
    legend:             (n.legend ?? undefined) as MindmapNode['legend'],
    showLegend:         (n.showLegend ?? undefined) as boolean | undefined,
    floats:             (n.floats ?? undefined) as MindmapNode['floats'],
  }))
  return {
    id:             row.id as string,
    name:           row.name as string,
    type:           normalizeType(row.type),
    lineStyle:      (row.line_style as Diagram['lineStyle']) ?? 'orthogonal',
    createdAt:      (row.created_at as string) ?? new Date().toISOString(),
    updatedAt:      (row.updated_at as string) ?? new Date().toISOString(),
    sharingEnabled: (row.sharing_enabled ?? false) as boolean,
    hasPasscode:    Boolean(row.has_passcode),
    passcode:       (row.passcode as string | undefined) ?? '',
    themeId:        (row.theme_id as string | undefined) ?? 'default',
    tags:           (row.tags as string[] | undefined) ?? [],
    nodes,
  }
}

// ── hook ────────────────────────────────────────────────────────────────────

export function useDiagram(userId: string | null = null) {
  // Shallow-selected actions only (stable refs) so this hook never re-renders its
  // host component on store data writes.
  const { setActiveMindmap, setDiagrams, setIsDirty } = useMindmapStore(
    useShallow(s => ({ setActiveMindmap: s.setActiveMindmap, setDiagrams: s.setDiagrams, setIsDirty: s.setIsDirty })),
  )

  const loadDiagramList = useCallback(async () => {
    if (!userId) { setDiagrams([]); return }

    try {
      const res = await fetch(`${API_BASE}?user_id=${userId}`, { headers: authHeaders() })
      // A rejected token means the session is gone. Say so instead of rendering a
      // signed-in shell with an empty library in it.
      if (res.status === 401 || res.status === 403) { setDiagrams([]); endSession(); return }
      if (!res.ok) { setDiagrams([]); return }
      const data = await res.json() as Record<string, unknown>[]

      const list = (data ?? []).map(d => ({
        id: d.id as string, name: d.name as string, type: normalizeType(d.type),
        updatedAt: d.updated_at as string,
        isPublic: (d.sharing_enabled ?? false) as boolean,
        tags: (d.tags as string[]) ?? [],
      }))
      setDiagrams(list)
    } catch {
      setDiagrams([])
    }
  }, [setDiagrams, userId])

  const loadDiagram = useCallback(async (id: string): Promise<Diagram | null> => {
    // 1. Try localStorage cache first (instant)
    const cached = lsGetDiagram(id)
    if (cached) {
      setActiveMindmap(cached)
      localStorage.setItem('activeMindmapId', id)
    }

    // 2. Query Linode API — retry once on transient failure (flaky mobile networks,
    //    serverless cold starts). Always try, even without userId (shared/direct links).
    const params = userId ? `id=${id}&user_id=${userId}` : `id=${id}`
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${API_BASE}?${params}`, { headers: authHeaders() })
        if (!res.ok) {
          // A passcode-locked share answers 401 passcode_required: the visitor goes
          // to its lock screen, which sends them back here with an unlock cookie.
          if (res.status === 401) {
            const body = await res.clone().json().catch(() => ({})) as { passcode_required?: boolean; id?: string }
            if (body.passcode_required) {
              window.location.replace(`/api/unlock?id=${encodeURIComponent(body.id ?? id)}`)
              return new Promise<null>(() => {}) // the page is leaving; keep the spinner up
            }
          }
          // Retry 5xx once; treat 4xx (not found / not shared) as final.
          if (res.status >= 500 && attempt === 0) { await new Promise(r => setTimeout(r, 500)); continue }
          // Only a signed-in read can be an expired session; an anonymous 401 on a
          // private map is just "not shared with you".
          if (userId && res.status === 401) endSession()
          return cached ?? null
        }
        const data = await res.json()
        if (data.error) return cached ?? null

        const diagram = rowToDiagram(data)
        baseVersion.set(id, diagram.updatedAt)
        // If local cache is newer (edits that never reached the server), keep it and send it up
        if (cached) {
          const localTime = new Date(cached.updatedAt ?? 0).getTime()
          const remoteTime = new Date(diagram.updatedAt ?? 0).getTime()
          if (localTime > remoteTime) { if (userId) setIsDirty(true); return cached }
        }
        setActiveMindmap(diagram)
        localStorage.setItem('activeMindmapId', id)
        lsSaveDiagram(diagram)
        return diagram
      } catch {
        // Network blip — retry once, then fall back to cache (may be null)
        if (attempt === 0) { await new Promise(r => setTimeout(r, 500)); continue }
        return cached ?? null
      }
    }
    return cached ?? null
  }, [setActiveMindmap, setIsDirty, userId])

  const saveDiagram = useCallback(function save(diagram: Diagram, keepalive = false): Promise<void> {
    // Always save to localStorage first
    lsSaveDiagram(diagram)

    if (!userId) {
      setIsDirty(false)
      return Promise.resolve()
    }

    const run = async () => {
      const body = JSON.stringify({
        id:              diagram.id,
        user_id:         userId,
        name:            diagram.name,
        type:            diagram.type,
        line_style:      diagram.lineStyle,
        sharing_enabled: diagram.sharingEnabled ?? false,
        theme_id:        diagram.themeId ?? 'default',
        nodes:           diagram.nodes,
        tags:            diagram.tags,
        base_updated_at: baseVersion.get(diagram.id) ?? null,
      })
      const st = () => useMindmapStore.getState()
      try {
        // keepalive lets a save finish after the tab closes, but only for bodies under 64KB
        const res = await fetch(API_BASE, { method: 'POST', headers: authHeaders(), body, keepalive: keepalive && body.length < 60000 })
        if (res.status === 409) {
          // The map changed in another tab or device. Keep this tab's edits as a copy,
          // then show the newer map, so neither version is lost.
          const { current } = await res.json()
          const newer = rowToDiagram(current)
          baseVersion.set(newer.id, newer.updatedAt)
          const copyName = `${diagram.name} (copy from another tab)`
          await fetch(API_BASE, { method: 'POST', headers: authHeaders(), body: JSON.stringify({ ...JSON.parse(body), id: crypto.randomUUID(), name: copyName, base_updated_at: null }) })
          if (st().activeMindmap?.id === newer.id) { setActiveMindmap(newer); setIsDirty(false) }
          lsSaveDiagram(newer)
          showToast(`This map changed elsewhere. Loaded the newest, your edits are in "${copyName}"`, { color: '#f59e0b' })
          return
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const { updated_at } = await res.json().catch(() => ({})) as { updated_at?: string }
        if (updated_at) baseVersion.set(diagram.id, updated_at)
        // Edits made while this save was in flight stay dirty for the next one
        if (st().activeMindmap === diagram) setIsDirty(false)
      } catch {
        // Stay dirty and try again shortly; the local copy already holds the edits
        if (!retryTimer) showToast(`Saved locally - "${diagram.name}" not synced yet, retrying`, { color: '#f59e0b' })
        if (retryTimer) clearTimeout(retryTimer)
        retryTimer = setTimeout(() => {
          retryTimer = null
          const { activeMindmap: m, isDirty: d } = st()
          if (d && m) void save(m)
        }, 5000)
      }
    }
    const next = saveChain.then(run, run)
    saveChain = next
    return next
  }, [setActiveMindmap, setIsDirty, userId])

  const createDiagram = useCallback(async (name: string): Promise<string> => {
    const id = crypto.randomUUID()
    const rootId = crypto.randomUUID()
    const now = new Date().toISOString()
    const TOPIC_LABELS = ['Main Topic 1', 'Main Topic 2', 'Main Topic 3', 'Main Topic 4', 'Main Topic 5']
    const topicNodes: MindmapNode[] = TOPIC_LABELS.map((title, i) => ({
      id: crypto.randomUUID(), title,
      color: ROOT_COLORS[i % ROOT_COLORS.length],
      parentId: rootId, depth: 1,
      x: 0, y: 0, width: nodeMinWidth(1), height: nodeHeight(1), sortOrder: i,
    }))
    const allNodes: MindmapNode[] = [
      { id: rootId, title: name, color: '#6366f1', parentId: null, depth: 0, x: 0, y: 0, width: 140, height: 140, sortOrder: 0 },
      ...topicNodes,
    ]
    const { computeMindmapsLayout } = await import('../lib/layout/mindmaps-layout')
    const laid = computeMindmapsLayout(allNodes)
    const diagram: Diagram = { id, name, type: 'logic-chart', lineStyle: 'curved', createdAt: now, updatedAt: now, nodes: laid }

    lsSaveDiagram(diagram)
    setActiveMindmap(diagram)
    localStorage.setItem('activeMindmapId', id)
    setDiagrams(lsGetList())
    showToast(`✦ "${name}" created`, { color: '#1a1d2e', confetti: true })

    // Sync to server in background
    if (userId) {
      syncToServer(API_BASE, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          id, user_id: userId, name, type: 'logic-chart', line_style: 'curved',
          sharing_enabled: false, nodes: laid,
        }),
      }, name)
    }
    return id
  }, [setActiveMindmap, setDiagrams, userId])

  const createDiagramFromNodes = useCallback(async (name: string, nodes: MindmapNode[]): Promise<string | null> => {
    const existingNames = new Set(useMindmapStore.getState().diagrams.map(d => d.name))
    let finalName = name
    let n = 2
    while (existingNames.has(finalName)) finalName = `${name} ${n++}`

    const id = crypto.randomUUID()
    const now = new Date().toISOString()
    const diagram: Diagram = { id, name: finalName, type: 'logic-chart', lineStyle: 'curved', createdAt: now, updatedAt: now, nodes }

    lsSaveDiagram(diagram)
    setActiveMindmap(diagram)
    localStorage.setItem('activeMindmapId', id)
    setDiagrams(lsGetList())
    showToast(`✦ "${finalName}" created`, { color: '#22c55e', confetti: true })

    if (userId) {
      syncToServer(API_BASE, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          id, user_id: userId, name: finalName, type: 'logic-chart', line_style: 'curved',
          sharing_enabled: false, nodes,
        }),
      }, finalName)
    }
    return id
  }, [setActiveMindmap, setDiagrams, userId])

  const deleteDiagram = useCallback(async (id: string, name?: string) => {
    const store = useMindmapStore.getState()
    if (store.activeMindmap?.id === id) {
      store.setActiveMindmap(null)
      store.setIsDirty(false)
    }
    lsDeleteDiagram(id)
    const { diagrams } = useMindmapStore.getState()
    setDiagrams(diagrams.filter(d => d.id !== id))
    showToast(`"${name ?? 'Map'}" moved to the Trash`, { color: '#1a1d2e' })

    if (userId) {
      syncToServer(`${API_BASE}?id=${id}&user_id=${userId}`, { method: 'DELETE', headers: authHeaders() }, name ?? 'Map')
    }
  }, [setDiagrams, userId])

  const updateTags = useCallback(async (id: string, tags: string[]) => {
    const { diagrams, activeMindmap, setMapTags } = useMindmapStore.getState()
    setDiagrams(diagrams.map(d => d.id === id ? { ...d, tags } : d))
    // setMapTags, not setActiveMindmap: re-seating the map would wipe the undo stack.
    if (activeMindmap?.id === id) setMapTags(tags)
    lsSaveList(lsGetList().map(m => m.id === id ? { ...m, tags } : m))
    const cached = lsGetDiagram(id)
    if (cached) lsSaveDiagram({ ...cached, tags })

    if (userId) {
      syncToServer(API_BASE, {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({ id, user_id: userId, tags }),
      }, 'tags')
    }
  }, [setDiagrams, userId])

  return { loadDiagramList, loadDiagram, saveDiagram, createDiagram, createDiagramFromNodes, deleteDiagram, updateTags }
}

// ── Version history and Trash ────────────────────────────────────────────────

export type MapVersion = { id: string; name: string; saved_at: string; count: number }
export type TrashedMap = { id: string; name: string; deleted_at: string; count: number }

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { headers: authHeaders(), ...init })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json() as Promise<T>
}

export const listVersions = (mapId: string) => getJson<MapVersion[]>(`${API_BASE}?versions=${mapId}`)
export const listTrash = () => getJson<TrashedMap[]>(`${API_BASE}?scope=trash`)
// The owner's maps with a topic holding the text, and up to 3 matching topic titles each
export const searchTopics = (q: string, signal?: AbortSignal) =>
  getJson<{ id: string; hits: string[] }[]>(`${API_BASE}?search=${encodeURIComponent(q)}`, { signal })
export const untrashMap = (id: string) =>
  getJson(`${API_BASE}?action=untrash`, { method: 'POST', body: JSON.stringify({ id }) })
export const purgeMap = (id: string) => getJson(`${API_BASE}?id=${id}&purge=1`, { method: 'DELETE' })

// Put an earlier copy back on the open map. The server keeps the current copy first.
export async function restoreVersion(mapId: string, version: string) {
  const row = await getJson<Record<string, unknown>>(`${API_BASE}?action=restore-version`, { method: 'POST', body: JSON.stringify({ id: mapId, version }) })
  const restored = rowToDiagram(row)
  baseVersion.set(mapId, restored.updatedAt)
  lsSaveDiagram(restored)
  const st = useMindmapStore.getState()
  st.setActiveMindmap(restored)
  st.setIsDirty(false)
}
