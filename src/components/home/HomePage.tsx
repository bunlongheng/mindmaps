import { useState, useEffect, useRef, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useMindmapStore } from '../../store/mindmapStore'
import { useDiagram, authHeaders, searchTopics } from '../../hooks/useDiagram'
import { useIsMobile } from '../../hooks/useIsMobile'
import { showToast } from '../CuteToast'
import type { DiagramMeta, MindmapNode } from '../../types'
import { RecoverModal } from '../modals/RecoverModal'
import { Plus, Search, Trash2, LayoutGrid, List, Globe, Sparkles, Loader2, Tag, X, Bot, Briefcase, User, BookOpen, Zap, GraduationCap, FlaskConical, Beaker, FileInput, Presentation, type LucideIcon } from 'lucide-react'
import { ImportModal } from '../modals/ImportModal'
import { MindmapsLogo } from '../MindmapsLogo'
import { getTheme } from '../../lib/themes'
import { renderMindmapSvg } from '../../lib/render-svg'
import { emberVanish, blinkDoomed } from '../../lib/emberVanish'
import { hexToRgb, l1PaletteColor, applyDepthBackground } from '../../lib/color'
import { AIThinkingOverlay } from '../AIThinkingOverlay'
import { buildTagColorMap, tagColor, type TagColor } from '../../lib/tagColors'
import { DEMO_TAG, isDemo } from '../../lib/demo'
import { filterBySearch } from '../../lib/mapSearch'

const PRESET_TAGS = ['AI', 'Work', 'Personal', 'Research']


const TAG_ICONS: Record<string, LucideIcon> = {
  AI: Bot, Work: Briefcase, Personal: User, Research: FlaskConical,
  Learning: GraduationCap, API: Zap, Science: Beaker, Study: BookOpen,
}
function TagIcon({ tag, size = 11 }: { tag: string; size?: number }) {
  const Icon = TAG_ICONS[tag] ?? Tag
  return <Icon size={size} />
}

interface HomePageProps {
  onOpen: (id: string) => void
  user?: { email: string; name: string; userId: string; picture?: string } | null
  onSignOut?: () => void
}

export function HomePage({ onOpen, user, onSignOut }: HomePageProps) {
  // Shallow-selected slice so the home page only re-renders when the list changes,
  // not on every store write (canvas drags, resizePreview, HUD flags, etc.).
  const { diagrams } = useMindmapStore(useShallow(s => ({ diagrams: s.diagrams })))
  const { loadDiagramList, createDiagram, createDiagramFromNodes, deleteDiagram, updateTags } = useDiagram(user?.userId ?? null)
  const isMobile = useIsMobile()

  // Compute a unique color per tag (sorted alphabetically → palette index)
  const tagColorMap = useMemo(() => {
    const allTags = [...new Set([...PRESET_TAGS, ...diagrams.flatMap(d => d.tags ?? [])])]
    return buildTagColorMap(allTags)
  }, [diagrams])
  const [search, setSearch] = useState('')
  // Map id -> first topic title holding the search text, found server-side across every map
  // Kept with the query it answers, so hits for an older query never show
  const [topicResult, setTopicResult] = useState<{ q: string; hits: Map<string, string> }>({ q: '', hits: new Map() })
  useEffect(() => {
    const q = search.trim()
    if (!q || !user) return
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      searchTopics(q, ctrl.signal)
        .then(rows => setTopicResult({ q, hits: new Map(rows.map(r => [r.id, r.hits[0] ?? ''])) }))
        .catch(() => { /* name matches still show */ })
    }, 250)
    return () => { clearTimeout(t); ctrl.abort() }
  }, [search, user])
  const topicHits = useMemo(
    () => (topicResult.q === search.trim() ? topicResult.hits : new Map<string, string>()),
    [topicResult, search],
  )
  const [showCreate, setShowCreate] = useState(false)
  const [aiPrompt, setAiPrompt] = useState('')
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState('')
  const [activeTag, _setActiveTag] = useState<string | null>(() => {
    const p = new URLSearchParams(window.location.search)
    return p.get('tag') ?? null
  })
  const setActiveTag = (tag: string | null) => {
    _setActiveTag(tag)
    const p = new URLSearchParams(window.location.search)
    if (tag) p.set('tag', tag); else p.delete('tag')
    const next = p.toString() ? `?${p}` : window.location.pathname
    window.history.replaceState({}, '', next)
  }
  // Which half of the library is on screen: the owner's own maps, or the public
  // showcase maps tagged `demo`. Kept in the URL like the tag filter so a reload
  // (or a shared link to the demos) lands on the same tab. The signed-out wall
  // for visitors is a separate page at /demo.
  const [scope, _setScope] = useState<'mine' | 'demo'>(() => {
    const p = new URLSearchParams(window.location.search)
    return p.get('tab') === 'demo' ? 'demo' : 'mine'
  })
  const setScope = (next: 'mine' | 'demo') => {
    _setScope(next)
    // A tag pill from the other tab would filter to nothing here, so drop it.
    setActiveTag(null)
    const p = new URLSearchParams(window.location.search)
    if (next === 'demo') p.set('tab', 'demo'); else p.delete('tab')
    p.delete('tag')
    window.history.replaceState({}, '', p.toString() ? `?${p}` : window.location.pathname)
  }
  const [tagModalId, setTagModalId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DiagramMeta | null>(null)
  const [bgLevel, _setBgLevel] = useState<0|1|2>(() => {
    const saved = localStorage.getItem('mindmaps:bgLevel')
    return (saved === '1' ? 1 : saved === '2' ? 2 : 0) as 0|1|2
  })
  const [showUserMenu, setShowUserMenu] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [showTrash, setShowTrash] = useState(false)
  const [viewMode, setViewMode] = useState<'list' | 'grid'>(
    () => (localStorage.getItem('mindmaps:viewMode') === 'grid' ? 'grid' : 'list'),
  )
  useEffect(() => { localStorage.setItem('mindmaps:viewMode', viewMode) }, [viewMode])
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => { loadDiagramList() }, [])

  // Close the delete-confirm modal on Escape
  useEffect(() => {
    if (!deleteTarget) return
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') setDeleteTarget(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [deleteTarget])


  // Close user menu on outside click
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setShowUserMenu(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [])

  // Paste on home page — create new diagram from JSON or indented outline
  useEffect(() => {
    const { setPasteImportFn } = useMindmapStore.getState()
    setPasteImportFn(async (name: string, nodes: MindmapNode[]) => {
      const id = await createDiagramFromNodes(name, nodes)
      if (id) onOpen(id)
    })
    return () => useMindmapStore.getState().setPasteImportFn(null)
  }, [createDiagramFromNodes, onOpen])

  function tryImport(text: string) {
    const trimmed = text.trim()
    if (!trimmed) return
    const isJson = trimmed.startsWith('{') || trimmed.startsWith('[')
    const lines = trimmed.split('\n').filter(l => l.trim())
    const hasIndent = lines.some(l => /^[ \t]+/.test(l))
    if (isJson || (lines.length >= 2 && hasIndent)) {
      useMindmapStore.getState().loadFromOutline(trimmed)
    } else {
      showToast('Incompatible format — paste JSON or indented outline', { color: '#ef4444', duration: 3000 })
    }
  }

  // Capture paste anywhere on the page (no focus dependency)
  useEffect(() => {
    function onDocPaste(e: ClipboardEvent) {
      const active = document.activeElement
      // Ignore if user is typing in a real input/textarea
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return
      const text = e.clipboardData?.getData('text/plain') ?? ''
      if (text.trim()) { e.preventDefault(); tryImport(text) }
    }
    document.addEventListener('paste', onDocPaste)
    return () => document.removeEventListener('paste', onDocPaste)
   
  }, [])

  // All unique tags (preset + any used in diagrams) — used by the tag editor modal.
  const allTags = Array.from(new Set([...PRESET_TAGS, ...diagrams.flatMap(d => d.tags ?? [])]))

  // The active tab owns the split, so everything below it — search, tag pills,
  // counts, the grid — sees only the maps on this side.
  const scoped = useMemo(
    () => diagrams.filter(d => isDemo(d.tags) === (scope === 'demo')),
    [diagrams, scope],
  )
  const demoCount = useMemo(() => diagrams.filter(d => isDemo(d.tags)).length, [diagrams])

  // Tags that still have at least one map in this tab. The filter bar only shows
  // these, so a tag disappears once its last map is deleted/untagged.
  const usedTags = useMemo(() => {
    const s = new Set<string>()
    scoped.forEach(d => (d.tags ?? []).forEach(t => s.add(t)))
    return s
  }, [scoped])
  // `demo` never gets a pill: the tab already is that filter.
  const barTags = allTags.filter(t => usedTags.has(t) && t !== DEMO_TAG)

  // Maps matching the search box only (ignoring the active tag), by name or by a
  // topic inside. Pill counts bind to this set so each count reflects what the
  // current search would surface.
  const searchFiltered = useMemo(
    () => filterBySearch(scoped, search, topicHits),
    [scoped, search, topicHits],
  )
  // Topic snippet under a card's name, only for maps the name alone did not match
  const snippetFor = (d: DiagramMeta) =>
    search.trim() && !d.name.toLowerCase().includes(search.trim().toLowerCase()) ? topicHits.get(d.id) : undefined

  const filtered = searchFiltered.filter(d => {
    const tags = d.tags ?? []
    return activeTag === null ? true
      : activeTag === '__no_tag__' ? tags.length === 0
      : tags.includes(activeTag)
  })


  const [newMapBusy, setNewMapBusy] = useState(false)
  async function handleNewBlank() {
    if (newMapBusy) return
    setNewMapBusy(true)
    try {
      const id = await createDiagram('Untitled')
      if (id) onOpen(id)
    } finally {
      setNewMapBusy(false)
    }
  }

  async function handleAiGenerate() {
    if (!aiPrompt.trim() || aiLoading) return
    setAiLoading(true)
    setAiError('')
    // Keep the modal open during generation: on success we navigate away below,
    // on error the modal must stay up to show aiError (closing it here hid errors).
    try {
      const res = await fetch('/api/ai/generate-mindmap', {
        method: 'POST',
        headers: authHeaders(), // admin-only endpoint: must send the owner session token, not just Content-Type
        body: JSON.stringify({
          prompt: aiPrompt.trim(),
          userId: user?.userId ?? null,
        }),
      })
      const data = await res.json() as { id?: string; error?: string; usage?: { total_tokens?: number }; tokens?: number }
      if (!res.ok || !data.id) throw new Error(data.error ?? 'Generation failed')
      const tokens = data.usage?.total_tokens ?? data.tokens ?? 500
      // Skip home — go straight to the new diagram with confetti flag
      window.location.href = `/?id=${data.id}&imported=1&tokens=${tokens}`
    } catch (e) {
      setAiError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setAiLoading(false)
    }
  }

  function timeAgo(iso: string) {
    const diff = Date.now() - new Date(iso).getTime()
    const m = Math.floor(diff / 60000)
    if (m < 1) return 'Just now'
    if (m < 60) return `${m}m ago`
    const h = Math.floor(m / 60)
    if (h < 24) return `${h}h ago`
    const d = Math.floor(h / 24)
    if (d < 7) return `${d}d ago`
    return new Date(iso).toLocaleDateString()
  }

  // Cache user profile in localStorage so it's available instantly on next load
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(() =>
    localStorage.getItem('mindmaps:avatarB64') ?? localStorage.getItem('mindmaps:avatar') ?? undefined
  )
  // Cache avatar as base64 on first load so it never needs network again
  useEffect(() => {
    const liveUrl = user?.picture
    if (!liveUrl) return
    const cached = localStorage.getItem('mindmaps:avatarB64')
    if (cached) { setAvatarUrl(cached); return }
    // Fetch and convert to base64
    fetch(liveUrl, { referrerPolicy: 'no-referrer' })
      .then(r => r.blob())
      .then(blob => {
        const reader = new FileReader()
        reader.onloadend = () => {
          const b64 = reader.result as string
          localStorage.setItem('mindmaps:avatarB64', b64)
          localStorage.setItem('mindmaps:avatar', liveUrl)
          setAvatarUrl(b64)
        }
        reader.readAsDataURL(blob)
      })
      .catch(() => {
        localStorage.setItem('mindmaps:avatar', liveUrl)
        setAvatarUrl(liveUrl)
      })
  }, [user])
  const displayName = (() => {
    const live = user?.name ?? user?.email ?? ''
    if (live) { localStorage.setItem('mindmaps:displayName', live); return live }
    return localStorage.getItem('mindmaps:displayName') ?? ''
  })()

  const BG_LEVELS = ['#eef0f5', '#e0e3ec', '#d0d4e0'] as const
  const BG = BG_LEVELS[bgLevel]
  const SURFACE = bgLevel === 0 ? '#ffffff' : bgLevel === 1 ? '#f4f5fb' : '#e8ebf5'
  const BORDER = bgLevel === 0 ? '#dde2ec' : bgLevel === 1 ? '#ced4e4' : '#bec5d8'
  const BORDER_HOVER = '#a5b4fc'
  const TEXT_PRIMARY = '#1e293b'
  const TEXT_MUTED = '#94a3b8'

  return (
    <div style={{ minHeight: '100vh', background: BG, fontFamily: 'Inter, system-ui, sans-serif' }}>
      {showImport && <ImportModal onClose={() => setShowImport(false)} />}
      {showTrash && <RecoverModal mode="trash" onClose={() => setShowTrash(false)} />}

      {/* AI thinking canvas overlay */}
      {aiLoading && <AIThinkingOverlay />}

      {/* Top nav */}
      <header style={{
        background: '#fff',
        borderBottom: `1px solid ${BORDER}`,
        height: 56, paddingTop: 'env(safe-area-inset-top)', boxSizing: 'content-box',
        position: 'sticky', top: 0, zIndex: 10,
      }}>
      <div style={{ maxWidth: 1600, margin: '0 auto', height: '100%', display: 'flex', alignItems: 'center', gap: 16 }} className="home-header">
        {/* Logo + name */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          <MindmapsLogo size={28} />
          <span style={{ fontSize: 15, fontWeight: 700, color: TEXT_PRIMARY }}>Mindmaps</span>
        </div>

        {/* Search */}
        <div style={{ position: 'relative' }} className="home-search">
          <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search maps…"
            style={{
              width: '100%', padding: '7px 12px 7px 32px', boxSizing: 'border-box',
              border: `1px solid ${BORDER}`, borderRadius: 9, fontSize: 13,
              outline: 'none', fontFamily: 'inherit', color: TEXT_PRIMARY,
              background: '#fff',
            }}
          />
        </div>

        <div style={{ flex: 1 }} />

        {/* Quick blank map */}
        <button
          onClick={handleNewBlank}
          disabled={newMapBusy}
          title="New blank map"
          style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '6px 14px', borderRadius: 9,
            border: `1px solid ${BORDER}`, background: '#fff',
            cursor: newMapBusy ? 'wait' : 'pointer', fontSize: 13, fontWeight: 500,
            color: TEXT_PRIMARY, fontFamily: 'inherit', flexShrink: 0,
            opacity: newMapBusy ? 0.6 : 1,
          }}
        >
          {newMapBusy ? <Loader2 size={14} style={{ animation: 'spin 0.7s linear infinite' }} /> : <Plus size={14} strokeWidth={2.5} />} New
        </button>

        {(user || avatarUrl || displayName) && (
          <div ref={menuRef} style={{ position: 'relative' }}>
            <button
              aria-label="Account menu"
              onClick={() => setShowUserMenu(p => !p)}
              style={{
                width: 34, height: 34, borderRadius: '50%', overflow: 'hidden',
                border: showUserMenu ? '2px solid #1c1e21' : `1px solid #e4e6e8`,
                cursor: 'pointer', padding: 0, background: '#e4e6e8',
                transition: 'border-color 0.15s', flexShrink: 0,
                position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
              title={displayName}
            >
              {avatarUrl ? (
                <img src={avatarUrl} alt=""
                  referrerPolicy="no-referrer"
                  style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                  onError={e => { (e.target as HTMLImageElement).style.display = 'none' }}
                />
              ) : (
                <span style={{ fontSize: 13, fontWeight: 700, color: '#1c1e21', userSelect: 'none', lineHeight: 1 }}>
                  {displayName[0]?.toUpperCase() || ''}
                </span>
              )}
            </button>

            {showUserMenu && (
              <div style={{
                position: 'absolute', top: 42, right: 0, width: 210,
                background: '#fff', borderRadius: 12,
                boxShadow: '0 8px 32px rgba(0,0,0,0.12), 0 0 0 1px #e2e8f0',
                overflow: 'hidden', zIndex: 50,
              }}>
                <div style={{ padding: '12px 14px 10px', borderBottom: `1px solid ${BORDER}` }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: TEXT_PRIMARY, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {displayName}
                  </div>
                  <div style={{ fontSize: 11, color: TEXT_MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>
                    {user?.email ?? 'Local'}
                  </div>
                </div>
                <button
                  onClick={() => { setShowUserMenu(false); setShowImport(true) }}
                  style={{
                    width: '100%', padding: '10px 14px', textAlign: 'left',
                    background: 'none', border: 'none', cursor: 'pointer',
                    fontSize: 13, color: TEXT_PRIMARY, fontFamily: 'inherit', fontWeight: 500,
                    display: 'flex', alignItems: 'center', gap: 8,
                    borderBottom: `1px solid ${BORDER}`,
                  }}
                  onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                >
                  <FileInput size={14} color="#64748b" /> Import formats
                </button>
                <button
                  onClick={() => { setShowUserMenu(false); setShowTrash(true) }}
                  style={{
                    width: '100%', padding: '10px 14px', textAlign: 'left',
                    background: 'none', border: 'none', cursor: 'pointer',
                    fontSize: 13, color: TEXT_PRIMARY, fontFamily: 'inherit', fontWeight: 500,
                    display: 'flex', alignItems: 'center', gap: 8,
                    borderBottom: `1px solid ${BORDER}`,
                  }}
                  onMouseEnter={e => (e.currentTarget.style.background = '#f8fafc')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                >
                  <Trash2 size={14} color="#64748b" /> Trash
                </button>
                <button
                  onClick={() => { setShowUserMenu(false); onSignOut?.() }}
                  style={{
                    width: '100%', padding: '10px 14px', textAlign: 'left',
                    background: 'none', border: 'none', cursor: 'pointer',
                    fontSize: 13, color: '#ef4444', fontFamily: 'inherit', fontWeight: 500,
                  }}
                  onMouseEnter={e => (e.currentTarget.style.background = '#fef2f2')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        )}
        </div>{/* end home-inner */}
      </header>

      {/* Tag filter bar */}
      <div style={{ borderBottom: '1px solid #b0b8cc', background: SURFACE }}>
      <div style={{
        display: 'flex', gap: 6, overflowX: 'auto', padding: '8px 16px',
        scrollbarWidth: 'none', alignItems: 'center',
        maxWidth: 1600, margin: '0 auto',
      }}>
        {/* Mine / Demos tabs. The top-level split sits ahead of the tag pills it
            scopes; the Demos side only appears once a map is tagged `demo`. */}
        {demoCount > 0 && ([['mine', 'Mine', User, '#1e293b'], ['demo', 'Demos', Presentation, '#7c3aed']] as const).map(([key, label, Icon, accent]) => {
          const isActive = scope === key
          const count = key === 'demo' ? demoCount : diagrams.length - demoCount
          return (
            <button key={key} data-scope={key} onClick={() => setScope(key)} title={key === 'demo' ? 'Showcase maps' : 'My own maps'} style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 13px', borderRadius: 999, fontSize: 12, fontWeight: 600,
              fontFamily: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
              border: `1.5px solid ${isActive ? accent : BORDER}`,
              background: isActive ? accent : '#fff',
              color: isActive ? '#fff' : TEXT_MUTED,
              transition: 'all 0.15s',
            }}>
              <Icon size={11} />
              {!isMobile && label}
              <span style={{ fontSize: 11, fontWeight: 700, opacity: 0.7 }}>{count}</span>
            </button>
          )
        })}
        {demoCount > 0 && (
          <div style={{ width: 1, height: 20, background: BORDER, margin: '0 4px', flexShrink: 0 }} />
        )}

        {/* All */}
        {(() => {
          const isActive = activeTag === null
          return (
            <button data-tag="__all__" onClick={() => setActiveTag(null)} style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 13px', borderRadius: 999, fontSize: 12, fontWeight: 600,
              fontFamily: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
              border: isActive ? '1.5px solid #1e293b' : `1.5px solid ${BORDER}`,
              background: isActive ? '#1e293b' : '#fff',
              color: isActive ? '#fff' : TEXT_MUTED,
              transition: 'all 0.15s',
            }}>
              {!isMobile && 'All'}
              {isMobile && <LayoutGrid size={11} />}
              <span style={{ fontSize: 11, fontWeight: 700, opacity: 0.7 }}>{searchFiltered.length}</span>
            </button>
          )
        })()}

        {/* Tag pills */}
        {barTags.map(tag => {
          const c = tagColor(tag, tagColorMap)
          const isActive = activeTag === tag
          const count = searchFiltered.filter(d => (d.tags ?? []).includes(tag)).length
          return (
            <button key={tag} data-tag={tag} onClick={() => setActiveTag(isActive ? null : tag)}
              style={{
                display: 'flex', alignItems: 'center', gap: 5,
                padding: '5px 13px', borderRadius: 999, fontSize: 12, fontWeight: 600,
                fontFamily: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
                border: `1.5px solid ${c.border}`,
                background: isActive ? c.border : '#fff',
                color: c.text,
                opacity: isActive ? 1 : 0.65,
                transition: 'all 0.15s',
              }}>
              <TagIcon tag={tag} size={11} />
              {!isMobile && tag}
              <span style={{ fontSize: 11, fontWeight: 700, opacity: isActive ? 0.85 : 0.6 }}>{count}</span>
            </button>
          )
        })}

        {/* No Tag. Hidden at 0: on the Demos tab every map is tagged, and an
            always-0 pill is just noise. */}
        {(() => {
          const isActive = activeTag === '__no_tag__'
          const count = searchFiltered.filter(d => (d.tags ?? []).length === 0).length
          if (count === 0 && !isActive) return null
          return (
            <button onClick={() => setActiveTag(isActive ? null : '__no_tag__')} style={{
              display: 'flex', alignItems: 'center', gap: 5,
              padding: '5px 13px', borderRadius: 999, fontSize: 12, fontWeight: 600,
              fontFamily: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
              border: isActive ? '1.5px solid #64748b' : `1.5px solid ${BORDER}`,
              background: isActive ? '#64748b' : '#fff',
              color: isActive ? '#fff' : TEXT_MUTED,
              transition: 'all 0.15s',
            }}>
              <Tag size={11} />
              {!isMobile && 'No Tag'}
              <span style={{ fontSize: 11, fontWeight: 700, opacity: 0.7 }}>{count}</span>
            </button>
          )
        })()}
      </div>{/* inner */}
      </div>{/* tag bar outer */}

      <main style={{ maxWidth: '100%' }} className="home-main">

        {filtered.length === 0 && (
          <div style={{
            position: 'fixed', inset: 0, top: 'calc(env(safe-area-inset-top) + 56px)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            pointerEvents: 'none',
          }}>
            <div style={{ opacity: 0.25, marginBottom: 16 }}><MindmapsLogo size={40} /></div>
            <p style={{ fontSize: 15, color: '#94a3b8', fontWeight: 600, margin: 0 }}>No maps yet</p>
            <p style={{ fontSize: 13, color: '#cbd5e1', marginTop: 6 }}>Tap + to create your first map</p>
          </div>
        )}

        {/* All Maps */}
        {filtered.length > 0 && (
          <section>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <h2 style={{ fontSize: 11, fontWeight: 600, color: TEXT_MUTED, margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                {viewMode === 'list' ? <List size={11} color={TEXT_MUTED} /> : <LayoutGrid size={11} color={TEXT_MUTED} />} All Maps
                <span style={{ fontSize: 13, fontWeight: 800, color: '#6366f1' }}>{filtered.length}</span>
              </h2>
              {/* View toggle */}
              <div style={{ display: 'flex', gap: 2, padding: 2, background: '#fff', border: `1px solid ${BORDER}`, borderRadius: 9, flexShrink: 0 }}>
                {([['list', List], ['grid', LayoutGrid]] as const).map(([mode, Icon]) => {
                  const active = viewMode === mode
                  return (
                    <button key={mode} onClick={() => setViewMode(mode)} title={mode === 'list' ? 'List view' : 'Grid view'}
                      style={{
                        width: 30, height: 26, borderRadius: 7, border: 'none', cursor: 'pointer',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        background: active ? '#1e293b' : 'transparent',
                        color: active ? '#fff' : TEXT_MUTED, transition: 'all 0.15s',
                      }}>
                      <Icon size={14} />
                    </button>
                  )
                })}
              </div>
            </div>
            {viewMode === 'grid' ? (
              <div className="home-grid">
                {filtered.map((d, i) => (
                  <DiagramCard
                    key={d.id} diagram={d} timeAgo={timeAgo(d.updatedAt)} snippet={snippetFor(d)}
                    onOpen={() => onOpen(d.id)} onDelete={() => setDeleteTarget(d)}
                    isPublic={d.isPublic} tags={d.tags} tagColorMap={tagColorMap}
                    onTagEdit={() => { setTagModalId(d.id) }}
                    hideTag={activeTag}
                    eager={i < EAGER_PREVIEWS}
                  />
                ))}
              </div>
            ) : (
              <div className="home-list">
                {filtered.map((d, i) => (
                  <DiagramRow
                    key={d.id} diagram={d} timeAgo={timeAgo(d.updatedAt)} snippet={snippetFor(d)}
                    onOpen={() => onOpen(d.id)} onDelete={() => setDeleteTarget(d)}
                    isPublic={d.isPublic} tags={d.tags} tagColorMap={tagColorMap}
                    onTagEdit={() => { setTagModalId(d.id) }}
                    hideTag={activeTag}
                    eager={i < EAGER_PREVIEWS}
                  />
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {/* Floating New Map button */}
      <button
        onClick={() => setShowCreate(true)}
        title="New Map"
        style={{
          position: 'fixed', bottom: 28, right: 28,
          width: 56, height: 56, borderRadius: '50%',
          background: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
          border: 'none', cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          boxShadow: '0 4px 24px rgba(99,102,241,0.5)',
          animation: 'fabPulse 2.5s ease-in-out infinite',
          zIndex: 20,
        }}
      >
        <Plus size={24} color="#fff" strokeWidth={2.5} />
      </button>
      <style>{`
        @keyframes fabPulse {
          0%, 100% { box-shadow: 0 4px 24px rgba(99,102,241,0.5); transform: scale(1); }
          50%       { box-shadow: 0 4px 40px rgba(99,102,241,0.75); transform: scale(1.06); }
        }
        @keyframes cardBreathe {
          0%, 100% { opacity: 0.35; transform: scale(0.98); }
          50%      { opacity: 1;    transform: scale(1.04); }
        }
        input::placeholder { color: #94a3b8 !important; }
        /* 4 across, the way Sequences lays its library out. At 7 across a card was
           ~200px wide and a 114-node map collapsed into a stripe; 4 across gives the
           2:1 preview enough room to read as the diagram it is. */
        .home-grid {
          display: grid;
          gap: 14px;
          grid-template-columns: repeat(4, 1fr);
        }
        @media (max-width: 1100px) { .home-grid { grid-template-columns: repeat(3, 1fr); } }
        @media (max-width: 820px)  { .home-grid { grid-template-columns: repeat(2, 1fr); } }
        @media (max-width: 640px)  { .home-grid { grid-template-columns: repeat(2, 1fr); gap: 10px; } }
        .home-list { display: flex; flex-direction: column; gap: 8px; }
        .home-header { padding: 0 calc(env(safe-area-inset-right) + 16px) 0 calc(env(safe-area-inset-left) + 16px) !important; }
        @media (min-width: 640px) { .home-header { padding: 0 calc(env(safe-area-inset-right) + 24px) 0 calc(env(safe-area-inset-left) + 24px) !important; } }
        .home-search { width: 160px !important; }
        @media (min-width: 640px) { .home-search { width: 220px !important; } }
        .home-main { padding: 24px 16px !important; max-width: 1600px !important; margin: 0 auto !important; }
        @media (min-width: 640px) { .home-main { padding: 32px 24px !important; } }
        .home-inner { max-width: 1600px; margin: 0 auto; padding: 0 16px; }
        @media (min-width: 640px) { .home-inner { padding: 0 24px; } }
      `}</style>

      {/* Create modal */}
      {showCreate && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.32)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50,
          backdropFilter: 'blur(6px)',
        }} onClick={() => { if (!aiLoading) { setShowCreate(false); setAiError('') } }}>
          <div style={{
            background: SURFACE, borderRadius: 20, padding: 28, width: 'min(420px, 92vw)',
            boxShadow: '0 24px 64px rgba(0,0,0,0.18), 0 0 0 1px rgba(99,102,241,0.1)',
          }} onClick={e => e.stopPropagation()}>

            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 20 }}>
              <div style={{
                width: 32, height: 32, borderRadius: 10,
                background: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
              }}>
                <Sparkles size={16} color="#fff" />
              </div>
              <h3 style={{ fontSize: 16, fontWeight: 700, color: TEXT_PRIMARY, margin: 0 }}>Create with AI</h3>
            </div>

            {/* AI prompt area */}
            {aiLoading ? (
              <div style={{
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                gap: 12, padding: '32px 0',
              }}>
                <div style={{ animation: 'spin 1s linear infinite', display: 'flex' }}>
                  <Loader2 size={28} color="#6366f1" />
                </div>
                <p style={{ fontSize: 13, color: TEXT_MUTED, margin: 0 }}>Generating your mindmap…</p>
              </div>
            ) : (
              <>
                <label style={{ fontSize: 12, fontWeight: 600, color: TEXT_MUTED, display: 'block', marginBottom: 8 }}>
                  Describe what you want to map
                </label>
                <textarea
                  autoFocus
                  value={aiPrompt}
                  onChange={e => { setAiPrompt(e.target.value); setAiError('') }}
                  onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleAiGenerate() }}
                  placeholder={'e.g. "Business plan for a SaaS startup"\n"Software architecture layers"\n"Marketing strategy for a mobile app"'}
                  rows={4}
                  style={{
                    width: '100%', padding: '12px 14px', fontSize: 13,
                    border: `1.5px solid ${aiError ? '#fca5a5' : BORDER}`,
                    borderRadius: 12, outline: 'none', resize: 'none',
                    fontFamily: 'inherit', boxSizing: 'border-box',
                    background: '#f8fafc', color: TEXT_PRIMARY, lineHeight: 1.6,
                    transition: 'border-color 0.15s',
                  }}
                  onFocus={e => { e.currentTarget.style.borderColor = '#a5b4fc' }}
                  onBlur={e => { e.currentTarget.style.borderColor = aiError ? '#fca5a5' : BORDER }}
                />
                {aiError && (
                  <p style={{ fontSize: 12, color: '#ef4444', margin: '6px 0 0', lineHeight: 1.4 }}>{aiError}</p>
                )}

                {/* Generate button */}
                <button
                  onClick={handleAiGenerate}
                  disabled={!aiPrompt.trim()}
                  style={{
                    width: '100%', marginTop: 12, padding: '11px 0',
                    background: aiPrompt.trim()
                      ? 'linear-gradient(135deg, #6366f1, #8b5cf6)'
                      : '#e2e8f0',
                    color: aiPrompt.trim() ? '#fff' : '#94a3b8',
                    border: 'none', borderRadius: 11, cursor: aiPrompt.trim() ? 'pointer' : 'not-allowed',
                    fontSize: 14, fontWeight: 600, fontFamily: 'inherit',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                    transition: 'opacity 0.15s',
                  }}
                >
                  <Sparkles size={15} />
                  Generate Mindmap
                </button>

              </>
            )}
          </div>
        </div>
      )}
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>

      {/* Dark mode vars */}
      <style>{`
        :root { --card-bg: ${SURFACE}; --card-border: ${BORDER}; --card-border-hover: ${BORDER_HOVER}; }
      `}</style>

      {/* Delete confirm modal */}
      {deleteTarget && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.25)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 500,
        }} onClick={() => setDeleteTarget(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="delete-confirm-title" style={{
            background: '#fff', borderRadius: 16, padding: 24, width: 320,
            boxShadow: '0 20px 60px rgba(0,0,0,0.15)',
          }} onClick={e => e.stopPropagation()}>
            <h3 id="delete-confirm-title" style={{ fontSize: 15, fontWeight: 700, color: '#1e293b', marginBottom: 8 }}>Delete map?</h3>
            <p style={{ fontSize: 13, color: '#64748b', marginBottom: 20 }}>
              "<strong>{deleteTarget.name}</strong>" moves to the Trash for 30 days.
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setDeleteTarget(null)} style={{
                padding: '8px 16px', border: '1px solid #e2e8f0', borderRadius: 9,
                background: '#fff', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit', color: '#64748b',
              }}>Cancel</button>
              <button onClick={() => {
                // Two red blinks on the card, then it comes apart where it sits.
                const { id, name } = deleteTarget
                const card = document.querySelector(`[data-map-id="${id}"]`)
                const wait = blinkDoomed(card)
                const go = () => {
                  emberVanish(card)
                  deleteDiagram(id, name)
                  setActiveTag(null)
                }
                if (wait) setTimeout(go, wait); else go()
                setDeleteTarget(null)
              }} style={{
                padding: '8px 18px', background: '#ef4444', color: '#fff',
                border: 'none', borderRadius: 9, cursor: 'pointer', fontSize: 13, fontWeight: 600, fontFamily: 'inherit',
              }}>Delete</button>
            </div>
          </div>
        </div>
      )}

      {/* Tag edit modal */}
      {tagModalId && (() => {
        const d = diagrams.find(x => x.id === tagModalId)
        if (!d) return null
        const currentTags = d.tags ?? []
        const available = allTags.filter(t => !currentTags.includes(t))
        function addTag(tag: string) {
          const t = tag.trim()
          if (!t || currentTags.includes(t)) return
          updateTags(tagModalId!, [...currentTags, t])
        }
        function removeTag(tag: string) {
          updateTags(tagModalId!, currentTags.filter(t => t !== tag))
        }
        return (
          <div style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200,
            backdropFilter: 'blur(6px)',
          }} onClick={() => setTagModalId(null)}>
            <div style={{
              background: '#fff', borderRadius: 20, padding: 24, width: 'min(380px, 92vw)',
              boxShadow: '0 24px 64px rgba(0,0,0,0.2)',
            }} onClick={e => e.stopPropagation()}>

              {/* Header */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: TEXT_PRIMARY }}>{d.name}</div>
                  <div style={{ fontSize: 12, color: TEXT_MUTED, marginTop: 2 }}>Edit tags</div>
                </div>
                <button onClick={() => setTagModalId(null)}
                  style={{ width: 30, height: 30, borderRadius: 8, border: `1px solid ${BORDER}`, background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: TEXT_MUTED }}>
                  <X size={14} />
                </button>
              </div>

              {/* Current tags */}
              {currentTags.length > 0 && (
                <div style={{ marginBottom: 14 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: TEXT_MUTED, marginBottom: 8 }}>Current tags</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {currentTags.map(t => (
                      <button key={t} onClick={() => { removeTag(t); setTagModalId(null) }}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 5,
                          fontSize: 12, fontWeight: 700, padding: '5px 12px', borderRadius: 999,
                          background: tagColor(t, tagColorMap).bg, color: tagColor(t, tagColorMap).text,
                          border: `1.5px solid ${tagColor(t, tagColorMap).border}`, cursor: 'pointer', fontFamily: 'inherit',
                        }}>
                        {t} <X size={10} strokeWidth={3} />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Add tags */}
              {available.length > 0 && (
                <div style={{ marginBottom: 14 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: TEXT_MUTED, marginBottom: 8 }}>Add tag</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {available.map(t => (
                      <button key={t} onClick={() => { addTag(t); setTagModalId(null) }}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 5,
                          fontSize: 12, fontWeight: 600, padding: '5px 12px', borderRadius: 999,
                          background: '#fff', color: tagColor(t, tagColorMap).text, opacity: 0.8,
                          border: `1.5px solid ${tagColor(t, tagColorMap).border}`,
                          cursor: 'pointer', fontFamily: 'inherit',
                        }}>
                        <TagIcon tag={t} size={11} /> {t}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Custom tag input */}
              <div>
                <div style={{ fontSize: 11, fontWeight: 600, color: TEXT_MUTED, marginBottom: 8 }}>New tag</div>
                <form onSubmit={e => {
                  e.preventDefault()
                  const input = (e.currentTarget.elements.namedItem('newTag') as HTMLInputElement)
                  const val = input.value.trim()
                  if (val) { addTag(val); setTagModalId(null) }
                }} style={{ display: 'flex', gap: 6 }}>
                  <input name="newTag" placeholder="Type a new tag…" autoFocus
                    style={{
                      flex: 1, fontSize: 13, padding: '7px 12px', borderRadius: 10,
                      border: `1.5px solid ${BORDER}`, outline: 'none', fontFamily: 'inherit',
                      color: TEXT_PRIMARY, background: '#f8fafc',
                    }}
                    onFocus={e => e.currentTarget.style.borderColor = '#6366f1'}
                    onBlur={e => e.currentTarget.style.borderColor = BORDER}
                  />
                  <button type="submit" style={{
                    padding: '7px 14px', borderRadius: 10, border: 'none',
                    background: '#6366f1', color: '#fff', fontSize: 12, fontWeight: 600,
                    cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
                  }}>Add</button>
                </form>
              </div>

            </div>
          </div>
        )
      })()}
    </div>
  )
}

// ── CachedNodeCount ───────────────────────────────────────────────────────
// Small standalone "N nodes" badge for the home grid card. Reads only the cached
// localStorage snapshot (no network call), so it renders nothing when uncached.
function CachedNodeCount({ id }: { id: string }) {
  const [count, setCount] = useState<number | null>(null)
  useEffect(() => {
    try {
      const data = JSON.parse(
        localStorage.getItem(`mindmaps:diagram:${id}`) ?? localStorage.getItem(`mindmaps:thumb:${id}`) ?? 'null',
      )
      setCount(data?.nodes?.length ?? null)
    } catch {
      setCount(null)
    }
  }, [id])
  if (count === null) return null
  return <div style={{ fontSize: 10, color: '#94a3b8', flexShrink: 0 }}>{count} nodes</div>
}

// ── DiagramMinimap ─────────────────────────────────────────────────────────

/** Extract a YouTube video id from a watch/share/embed/shorts URL, else null */
function youtubeId(url?: string): string | null {
  if (!url) return null
  const m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/|v\/))([\w-]{11})/)
  return m ? m[1] : null
}

function YoutubeThumbs({ ids, bg }: { ids: string[]; bg: string }) {
  const shown = ids.slice(0, 4)
  const cols = shown.length === 1 ? 1 : 2
  return (
    <div style={{ width: '100%', height: '100%', display: 'grid', gridTemplateColumns: `repeat(${cols},1fr)`,
      gridAutoRows: '1fr', gap: 1, background: bg, borderRadius: '0 0 14px 14px', overflow: 'hidden' }}>
      {shown.map((vid, i) => (
        <div key={i} style={{ position: 'relative', overflow: 'hidden', minHeight: 0, background: '#000' }}>
          <img src={`https://img.youtube.com/vi/${vid}/hqdefault.jpg`} alt="" loading="lazy"
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            onError={e => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden' }} />
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ width: 26, height: 18, borderRadius: 5, background: 'rgba(220,40,40,0.92)',
              display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ width: 0, height: 0, borderTop: '4px solid transparent', borderBottom: '4px solid transparent',
                borderLeft: '7px solid #fff', marginLeft: 2 }} />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

/** Readable text colour (near-black or white) for a thumbnail node fill — accepts hex or rgb(...) */
function textColorFor(fill: string): string {
  let r = 0, g = 0, b = 0
  if (fill.startsWith('#')) {
    [r, g, b] = hexToRgb(fill)
  } else {
    const m = fill.match(/[\d.]+/g)
    if (m) { r = +m[0]; g = +m[1]; b = +m[2] }
  }
  const lum = (r * 299 + g * 587 + b * 114) / 1000
  return lum > 150 ? '#1a1d2e' : '#fff'
}

/** How many previews draw on first paint. The rest wait until they scroll into
 *  view - the real renderer re-runs the whole layout per map, and a library of 76
 *  doing that at once on mount is a visible stall. */
const EAGER_PREVIEWS = 12

export function DiagramMinimap({ id, name, type, updatedAt, eager }: { id: string; name: string; type: string; updatedAt: string; eager: boolean }) {
  const storeThemeId = useMindmapStore(s => s.themeId)
  const [nodes, setNodes] = useState<MindmapNode[]>([])
  const [diagramThemeId, setDiagramThemeId] = useState<string>('default')
  const [lineStyle, setLineStyle] = useState<string>('orthogonal')
  // Whether the nodes on screen are known to match the version the library listed.
  const [fresh, setFresh] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(false)

  // Hydrate from localStorage immediately (synchronous, free), so the card paints
  // without waiting on the network - even from a cache that has gone stale.
  //
  // `fresh` records whether that cache is for the version the library just listed.
  // The fetch below used to be skipped the moment nodes existed, so a cache accepted
  // blind was never corrected: a map restyled anywhere else (another device, the API,
  // a re-seed) kept drawing its old theme on this card forever. A cache with no
  // `updatedAt`, or an older one, still paints - it just no longer suppresses the
  // refetch that replaces it.
  useEffect(() => {
    try {
      const data = JSON.parse(
        localStorage.getItem(`mindmaps:diagram:${id}`) ?? localStorage.getItem(`mindmaps:thumb:${id}`) ?? 'null',
      )
      if (data?.nodes?.length) {
        setNodes(data.nodes)
        setDiagramThemeId(data.themeId ?? 'default')
        setLineStyle(data.lineStyle ?? 'orthogonal')
        setFresh(data.updatedAt === updatedAt)
      }
    } catch {}
  }, [id, updatedAt, storeThemeId])

  // Observe viewport — only fetch when card is visible
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        setInView(true)
        io.disconnect()
      }
    }, { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  // Fetch from API when in view, unless a cache for THIS version is already on screen
  useEffect(() => {
    if (!inView || (nodes.length && fresh)) return
    const stored = localStorage.getItem('mindmaps:user')
    const uid = stored ? JSON.parse(stored)?.userId : null
    const token = localStorage.getItem('mindmaps:token')
    let aborted = false
    fetch(`/api/mindmaps?id=${id}&thumb=1${uid ? `&user_id=${uid}` : ''}`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (aborted || !data?.nodes?.length) return
        setNodes(data.nodes)
        setDiagramThemeId(data.theme_id ?? 'default')
        setLineStyle(data.line_style ?? 'orthogonal')
        setFresh(true)
        // Thumbnail-only cache (partial: no name/type/dates). Kept under its own key so
        // loadDiagram never mistakes it for a fully loaded diagram and opens a blank editor.
        localStorage.setItem(`mindmaps:thumb:${id}`, JSON.stringify({
          id, nodes: data.nodes, themeId: data.theme_id ?? 'default', lineStyle: data.line_style ?? 'orthogonal',
          updatedAt: data.updated_at ?? updatedAt,
        }))
      })
      .catch(() => {})
    return () => { aborted = true }
  }, [inView, id, updatedAt, nodes.length, fresh])

  const theme = getTheme(diagramThemeId)
  const canvasBg = theme.canvasBg
  // Root node fill: contrasting color for the theme's canvas
  const isDarkCanvas = (() => {
    const [r, g, b] = hexToRgb(canvasBg)
    return (r * 299 + g * 587 + b * 114) / 1000 < 128
  })()
  const rootFill = isDarkCanvas ? theme.colors[0] : '#1e293b'

  // ── The preview: the real diagram ─────────────────────────────────────────
  // Same renderer the editor's export and the /svg endpoint use, so the card shows
  // the map itself instead of a sketch of it. It recomputes the layout from the
  // real layout functions rather than trusting the stored x/y, which is what made
  // the old miniature draw a dot and a stray bar for maps that had never been
  // re-laid-out. Root width/height are swapped for 100% so the viewBox scales the
  // drawing to whatever box the card gives it.
  // 3-state: 'pending' (deferred, not drawn yet), null (nothing to draw or the
  // render threw - the hand-rolled minimap below takes over), or the markup.
  const ready = eager || inView
  const preview = useMemo((): string | null | 'pending' => {
    if (!nodes.length) return null
    if (!ready) return 'pending'
    try {
      return renderMindmapSvg({ id, name, type, line_style: lineStyle, theme_id: diagramThemeId, nodes })
        .replace(/(<svg\b[^>]*?)\swidth="\d+"\sheight="\d+"/, '$1 width="100%" height="100%" preserveAspectRatio="xMidYMid meet"')
    } catch { return null }
  }, [ready, id, name, type, lineStyle, diagramThemeId, nodes])

  // Real-render geometry: bbox + resolved colours over the actual cached layout, memoized
  // per node-list identity so scrolling the 76-card grid stays smooth. Beyond 120 nodes only
  // depth<=2 is kept so the tile stays legible and fast.
  const thumbGeo = useMemo(() => {
    const source = nodes.length > 120 ? nodes.filter(n => n.depth <= 2) : nodes
    const byId = new Map(source.map(n => [n.id, n]))
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const n of source) {
      minX = Math.min(minX, n.x); minY = Math.min(minY, n.y)
      maxX = Math.max(maxX, n.x + n.width); maxY = Math.max(maxY, n.y + n.height)
    }
    if (!source.length) { minX = 0; minY = 0; maxX = 0; maxY = 0 }
    const bboxW = Math.max(1, maxX - minX)
    const bboxH = Math.max(1, maxY - minY)
    const pad = Math.max(8, Math.max(bboxW, bboxH) * 0.06)
    const vbX = minX - pad, vbY = minY - pad, vbW = bboxW + pad * 2, vbH = bboxH + pad * 2
    const nodeColor = new Map<string, string>()
    for (const n of source) {
      if (n.depth === 0) { nodeColor.set(n.id, rootFill); continue }
      const base = l1PaletteColor(n, source) ?? n.color
      nodeColor.set(n.id, n.depth >= 2 ? applyDepthBackground(base, n.depth) : base)
    }
    // ~1/120 of the bbox width so the stroke reads at tile size regardless of map scale
    const strokeW = Math.min(3, Math.max(0.6, bboxW / 120))
    return { nodes: source, byId, vb: `${vbX} ${vbY} ${vbW} ${vbH}`, vbRect: { x: vbX, y: vbY, w: vbW, h: vbH }, nodeColor, strokeW, showLabels: nodes.length <= 6 }
  }, [nodes, rootFill])

  const root = nodes.find(n => n.parentId === null)
  const l1s = root
    ? nodes.filter(n => n.parentId === root.id).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    : []

  // If the map has nodes linking to YouTube, show video thumbnails instead of the wireframe.
  const ytIds = nodes.map(n => youtubeId(n.url)).filter((v): v is string => !!v)
  if (ytIds.length > 0) {
    return (
      <div ref={wrapRef} style={{ width: '100%', height: '100%' }}>
        <YoutubeThumbs ids={ytIds} bg={canvasBg} />
      </div>
    )
  }

  if (l1s.length === 0) {
    return (
      <div ref={wrapRef} style={{ width: '100%', height: '100%', background: canvasBg, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '0 0 14px 14px' }}>
        <div style={{ fontSize: 11, color: isDarkCanvas ? 'rgba(255,255,255,0.3)' : '#cbd5e1', fontWeight: 500, animation: inView ? 'cardBreathe 1.6s ease-in-out infinite' : undefined }}>
          {inView ? 'Loading…' : 'Open to preview'}
        </div>
      </div>
    )
  }

  // A deferred preview holds its space quietly on the theme's own background rather
  // than drawing the sketch and swapping it out - that swap reads as a flicker.
  if (preview === 'pending') {
    return <div ref={wrapRef} aria-hidden style={{ width: '100%', height: '100%', background: canvasBg, borderRadius: 'inherit' }} />
  }
  if (preview) {
    return (
      <div ref={wrapRef} aria-hidden
        style={{ width: '100%', height: '100%', overflow: 'hidden', borderRadius: 'inherit', background: canvasBg }}
        dangerouslySetInnerHTML={{ __html: preview }} />
    )
  }

  // ── Fallback ────────────────────────────────────────────────────────────────
  // Only reached when the real render throws. Hand-rolled miniature off the stored
  // coordinates - less faithful, but it never takes the whole grid down with it.
  // Thumbnail root: show actual shape but fixed size for consistency, positioned at its real centre
  const isRootPill = root?.shape === 'pill' || (!root?.shape && (root?.title?.length ?? 0) >= 15)
  const THUMB_ROOT_R = 10
  const THUMB_PILL_W = 28, THUMB_PILL_H = 14
  const rootShape = (cx2: number, cy2: number) => isRootPill
    ? <rect x={cx2 - THUMB_PILL_W / 2} y={cy2 - THUMB_PILL_H / 2} width={THUMB_PILL_W} height={THUMB_PILL_H} rx={THUMB_PILL_H / 2} fill={rootFill} />
    : <circle cx={cx2} cy={cy2} r={THUMB_ROOT_R} fill={rootFill} />

  // ── Real-render: the actual layout, real colours, scaled to fit the tile ──────────
  // One render path for every diagram type — mindmap/fishbone/timeline/logic-chart all
  // already store their own real x/y layout, so replaying real positions naturally
  // reproduces the right shape per type without separate wireframe geometry.
  const { nodes: gNodes, byId: gById, vb, vbRect, nodeColor, strokeW, showLabels } = thumbGeo
  const fontSize = Math.max(4, Math.min(11, vbRect.h / 22))

  return (
    <svg viewBox={vb} preserveAspectRatio="xMidYMid meet" style={{ width: '100%', height: '100%' }} overflow="hidden">
      <rect x={vbRect.x} y={vbRect.y} width={vbRect.w} height={vbRect.h} fill={canvasBg} />
      {gNodes.map(n => {
        if (n.parentId == null) return null
        const parent = gById.get(n.parentId)
        if (!parent) return null
        const x1 = parent.x + parent.width, y1 = parent.y + parent.height / 2
        const x2 = n.x, y2 = n.y + n.height / 2
        return <line key={`e-${n.id}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke={nodeColor.get(n.id)} strokeWidth={strokeW} strokeLinecap="round" />
      })}
      {gNodes.map(n => {
        const fill = nodeColor.get(n.id) ?? n.color
        const cx2 = n.x + n.width / 2, cy2 = n.y + n.height / 2
        return (
          <g key={n.id}>
            {n.depth === 0 ? rootShape(cx2, cy2) : (
              <rect x={n.x} y={n.y} width={n.width} height={n.height} rx={Math.max(1, n.height * 0.3)} fill={fill} />
            )}
            {showLabels && (
              <>
                <clipPath id={`thumb-clip-${id}-${n.id}`}>
                  <rect x={n.x} y={n.y} width={n.width} height={n.height} />
                </clipPath>
                <text x={cx2} y={cy2} textAnchor="middle" dominantBaseline="middle" fontSize={fontSize}
                  fill={textColorFor(fill)} clipPath={`url(#thumb-clip-${id}-${n.id})`} style={{ pointerEvents: 'none' }}>
                  {n.title}
                </text>
              </>
            )}
          </g>
        )
      })}
    </svg>
  )
}

// ── DiagramCard ────────────────────────────────────────────────────────────

function DiagramCard({ diagram, timeAgo, onOpen, onDelete, isPublic, onTagEdit, eager, snippet }: {
  diagram: DiagramMeta; timeAgo: string; onOpen: () => void; onDelete: () => void; snippet?: string
  isPublic?: boolean; tags?: string[]
  tagColorMap: Map<string, TagColor>; onTagEdit: () => void
  hideTag?: string | null; eager: boolean
}) {
  const [hovered, setHovered] = useState(false)
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Every card in a filtered view carries the tag that filtered it - showing it
  // again on each one says nothing, so it is dropped while that filter is on.

  return (
    <div
      role="button"
      tabIndex={0}
      data-map-id={diagram.id}
      aria-label={`Open ${diagram.name}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      onTouchStart={() => { longPressTimer.current = setTimeout(() => setHovered(true), 500) }}
      onTouchEnd={() => { if (longPressTimer.current) clearTimeout(longPressTimer.current) }}
      onTouchMove={() => { if (longPressTimer.current) clearTimeout(longPressTimer.current) }}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen() } }}
      style={{
        background: 'var(--card-bg)',
        border: `1px solid ${hovered ? 'var(--card-border-hover)' : 'var(--card-border)'}`,
        borderRadius: 16, overflow: 'hidden', cursor: 'pointer', position: 'relative',
        transition: 'border-color 0.2s, box-shadow 0.2s, transform 0.2s',
        boxShadow: hovered
          ? '0 0 0 3px rgba(99,102,241,0.08), 0 0 20px rgba(99,102,241,0.14), 0 4px 16px rgba(0,0,0,0.07)'
          : '0 1px 4px rgba(0,0,0,0.06)',
        transform: hovered ? 'translateY(-2px)' : 'translateY(0)',
      }}
      onClick={() => { onOpen() }}
    >
      {/* Header */}
      <div style={{ padding: '10px 13px 8px', background: '#f8fafc', borderBottom: '1px solid #eef0f5' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: '#475569', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
            {diagram.name}
          </div>
          {isPublic && <Globe size={11} color="#6366f1" style={{ flexShrink: 0 }} />}
          <CachedNodeCount id={diagram.id} />
          <div style={{ fontSize: 10, color: '#94a3b8', flexShrink: 0 }}>{timeAgo}</div>
        </div>
        {snippet && <SearchSnippet text={snippet} />}
      </div>

      {/* Thumbnail */}
      <div style={{ width: '100%', aspectRatio: '2 / 1', background: 'transparent', position: 'relative' }}>
        <DiagramMinimap id={diagram.id} name={diagram.name} type={diagram.type} updatedAt={diagram.updatedAt} eager={eager} />
        {hovered && (
          <>
            <button onClick={e => { e.stopPropagation(); onTagEdit() }} title="Edit tags" aria-label={`Edit tags for ${diagram.name}`}
              style={{ position: 'absolute', top: 8, left: 8, width: 28, height: 28, borderRadius: 8, border: '1px solid #e2e8f0', background: 'rgba(255,255,255,0.92)', cursor: 'pointer', color: '#94a3b8', display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(8px)' }}>
              <Tag size={13} />
            </button>
            <button onClick={e => { e.stopPropagation(); setHovered(false); onDelete() }} title="Delete map" aria-label={`Delete ${diagram.name}`}
              style={{ position: 'absolute', top: 8, right: 8, width: 28, height: 28, borderRadius: 8, border: '1px solid #fecaca', background: 'rgba(255,255,255,0.92)', cursor: 'pointer', color: '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(8px)' }}>
              <Trash2 size={13} />
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// The topic that made a map match the search, under its name
function SearchSnippet({ text }: { text: string }) {
  return (
    <div data-testid="search-snippet" style={{ marginTop: 3, fontSize: 11, color: '#6366f1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      <Search size={10} style={{ verticalAlign: -1, marginRight: 4 }} />{text}
    </div>
  )
}

// ── DiagramRow (list view) ───────────────────────────────────────────────────

function DiagramRow({ diagram, timeAgo, onOpen, onDelete, isPublic, onTagEdit, eager, snippet }: {
  diagram: DiagramMeta; timeAgo: string; onOpen: () => void; onDelete: () => void; snippet?: string
  isPublic?: boolean; tags?: string[]
  tagColorMap: Map<string, TagColor>; onTagEdit: () => void
  hideTag?: string | null; eager: boolean
}) {
  const [hovered, setHovered] = useState(false)
  // Every card in a filtered view carries the tag that filtered it - showing it
  // again on each one says nothing, so it is dropped while that filter is on.

  return (
    <div
      role="button"
      tabIndex={0}
      data-map-id={diagram.id}
      aria-label={`Open ${diagram.name}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      onClick={() => { onOpen() }}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen() } }}
      style={{
        display: 'flex', alignItems: 'center', gap: 12,
        background: 'var(--card-bg)',
        border: `1px solid ${hovered ? 'var(--card-border-hover)' : 'var(--card-border)'}`,
        borderRadius: 12, padding: '8px 12px', cursor: 'pointer', position: 'relative',
        transition: 'border-color 0.2s, box-shadow 0.2s',
        boxShadow: hovered ? '0 2px 12px rgba(99,102,241,0.12)' : '0 1px 3px rgba(0,0,0,0.05)',
      }}
    >
      {/* Thumbnail */}
      <div style={{ width: 72, height: 44, borderRadius: 8, overflow: 'hidden', flexShrink: 0, border: '1px solid #eef0f5' }}>
        <DiagramMinimap id={diagram.id} name={diagram.name} type={diagram.type} updatedAt={diagram.updatedAt} eager={eager} />
      </div>

      {/* Name only: the list stays clean, tags live on the grid cards and in the tag editor */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: '#334155', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{diagram.name}</span>
          {isPublic && <Globe size={11} color="#6366f1" style={{ flexShrink: 0 }} />}
        </div>
        {snippet && <SearchSnippet text={snippet} />}
      </div>

      {/* Date */}
      <div style={{ fontSize: 11, color: '#94a3b8', flexShrink: 0, whiteSpace: 'nowrap' }}>{timeAgo}</div>

      {/* Actions (reserve width so the row doesn't shift on hover) */}
      <div style={{ display: 'flex', gap: 6, flexShrink: 0, width: 62, justifyContent: 'flex-end' }}>
        {hovered && (
          <>
            <button onClick={e => { e.stopPropagation(); onTagEdit() }} title="Edit tags" aria-label={`Edit tags for ${diagram.name}`}
              style={{ width: 28, height: 28, borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', cursor: 'pointer', color: '#94a3b8', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Tag size={13} />
            </button>
            <button onClick={e => { e.stopPropagation(); setHovered(false); onDelete() }} title="Delete" aria-label={`Delete ${diagram.name}`}
              style={{ width: 28, height: 28, borderRadius: 8, border: '1px solid #fecaca', background: '#fff', cursor: 'pointer', color: '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Trash2 size={13} />
            </button>
          </>
        )}
      </div>
    </div>
  )
}
