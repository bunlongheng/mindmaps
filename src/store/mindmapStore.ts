import { L1_PALETTE } from '../lib/color'
// Polyfill crypto.randomUUID for non-secure contexts (HTTP on LAN)
function uuid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16)
  })
}

import { create } from 'zustand'
import { subscribeWithSelector } from 'zustand/middleware'
import type { Diagram, DiagramMeta, DiagramType, LineStyle, MindmapNode } from '../types'
import { computeMindmapsLayout } from '../lib/layout/mindmaps-layout'
import { computeGraphLayout } from '../lib/layout/graph'
import { computeMindmapLayout } from '../lib/layout/mindmap'
import { computeFishboneLayout } from '../lib/layout/fishbone'
import { parseIndentedOutline, normalizeOutlineRoots, assembleOutlineTree, computeNodeWidth, OUTLINE_META_KEYS } from '../lib/outline'
import { computeTimelineLayout } from '../lib/layout/timeline'
import { computeHoneycombLayout } from '../lib/layout/honeycomb'
import { getTheme } from '../lib/themes'
import { rootPillWidth, rootIsPill, ROOT_FONT } from '../lib/rootPill'
import { nodeHeight } from '../lib/nodeMetrics'
import { normalizeWidthsPerDepth } from '../lib/widthNormalize'
import { guessIcon } from '../lib/autoIcon'
import { ICON_MAP } from '../lib/icons'
import { showToast } from '../components/CuteToast'

/** Re-index sortOrder per parent group so numbers are always 0,1,2,... with no gaps */
function reindexSortOrders(nodes: MindmapNode[]): MindmapNode[] {
  const groups = new Map<string | null, MindmapNode[]>()
  for (const n of nodes) {
    const key = n.parentId ?? null
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(n)
  }
  const updated = new Map<string, number>()
  for (const siblings of groups.values()) {
    siblings.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    siblings.forEach((n, i) => updated.set(n.id, i))
  }
  return nodes.map(n => ({ ...n, sortOrder: updated.get(n.id) ?? n.sortOrder }))
}

/** Return true if a hex color is too light to use as a node background */
function isTooLight(hex: string): boolean {
  const h = hex.replace('#', '')
  if (h.length !== 6) return false
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  return (r + g + b) / 3 > 220
}

/** Spread L1 colors evenly across the 12-color palette, propagate to descendants */
function rebalanceColors(nodes: MindmapNode[], palette: string[]): MindmapNode[] {
  // Only use first 12 — the vibrant wheel colors; the rest are utility (darks, grays, whites)
  const vibrant = palette.slice(0, L1_PALETTE.length).filter(c => !isTooLight(c))
  const effectivePalette = vibrant.length >= 2 ? vibrant : palette.slice(0, L1_PALETTE.length)
  const l1 = nodes.filter(n => n.depth === 1).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  if (l1.length === 0) return nodes

  // Preserve existing L1 colors — only assign palette colors to nodes that have none
  const usedColors = new Set(l1.filter(n => n.color && effectivePalette.includes(n.color)).map(n => n.color))
  const colorMap = new Map<string, string>()
  let nextIdx = 0
  for (const n of l1) {
    if (n.color && effectivePalette.includes(n.color)) {
      colorMap.set(n.id, n.color)
    } else {
      // Find next unused palette color
      while (nextIdx < effectivePalette.length && usedColors.has(effectivePalette[nextIdx])) nextIdx++
      const color = effectivePalette[nextIdx % effectivePalette.length]
      colorMap.set(n.id, color)
      usedColors.add(color)
      nextIdx++
    }
  }

  // Resolve the L1-ancestor color via an id->node map (O(1) parent lookup) instead of
  // nodes.find per ancestor, which made rebalanceColors O(n^2) on every structural edit.
  const byId = new Map(nodes.map(n => [n.id, n]))
  function inheritedColor(node: MindmapNode): string {
    if (node.depth === 1) return colorMap.get(node.id) ?? node.color
    const parent = node.parentId ? byId.get(node.parentId) : undefined
    return parent ? inheritedColor(parent) : node.color
  }
  return nodes.map(n => {
    if (n.depth === 1) return { ...n, color: colorMap.get(n.id)! }
    if (n.depth > 1) return { ...n, color: inheritedColor(n) }
    return n
  })
}

export function runLayout(nodes: MindmapNode[], type: DiagramType): MindmapNode[] {
  switch (type) {
    case 'mindmap':     return computeMindmapLayout(nodes)
    case 'graph':     return computeGraphLayout(nodes)
    case 'fishbone':    return computeFishboneLayout(nodes)
    case 'timeline':    return computeTimelineLayout(nodes)
    case 'honeycomb':   return computeHoneycombLayout(nodes)
    // 'logic-chart' and any unknown/legacy type (e.g. older 'logic' rows) fall back
    // to the logic-chart layout — never return undefined, which crashed map opening.
    default:            return computeMindmapsLayout(nodes)
  }
}

interface HistoryState {
  nodes: MindmapNode[]
  name: string
  type: DiagramType
  lineStyle: LineStyle
  themeId: string
  showOrderNumbers: boolean
  sharingEnabled: boolean
  tags: string[]
}

interface MindmapStore {
  // Data
  activeMindmap: Diagram | null
  diagrams: DiagramMeta[]
  selectedNodeIds: string[]
  isDirty: boolean
  // UI
  diagramType: DiagramType
  lineStyle: LineStyle
  themeId: string
  showOrderNumbers: boolean
  showChildCount: boolean
  hideDetails: boolean
  hiddenFromDepth: number | null   // layers at this depth and deeper are hidden; null shows all
  legendFocus: number[]            // legend rows the map is filtered to (view only); empty shows all
  isImporting: boolean
  resizePreview: { depth: number; width: number } | null
  rootDraft: Partial<MindmapNode> | null   // root title/size being typed, laid out live, never saved
  editRequest: { id: string; seed?: string } | null   // node to open for typing; seed replaces its title
  // History
  past: HistoryState[]
  future: HistoryState[]
  // Actions
  setActiveMindmap: (d: Diagram | null) => void
  setDiagrams: (ds: DiagramMeta[]) => void
  setSelectedNodeIds: (ids: string[]) => void
  setDiagramType: (t: DiagramType) => void
  setLineStyle: (s: LineStyle) => void
  setTheme: (id: string) => void
  setIsDirty: (v: boolean) => void
  /** afterId puts the new node right after that sibling instead of last */
  addNode: (parentId: string | null, title?: string, afterId?: string) => MindmapNode
  updateNode: (id: string, updates: Partial<MindmapNode>) => void
  batchUpdateNodes: (ids: string[], updates: Partial<MindmapNode>) => void
  reorderNode: (nodeId: string, insertBeforeId: string | null) => void
  deleteNode: (id: string) => void
  deleteSelectedNodes: () => void
  dissolveNode: (id: string) => void
  dissolveSelectedNodes: () => void
  resizeNodeDepth: (depth: number, width: number) => void
  rerunLayout: () => void
  setShareEnabled: (enabled: boolean) => void
  setMapTags: (tags: string[]) => void
  setShowOrderNumbers: (v: boolean) => void
  setShowChildCount: (v: boolean) => void
  setHideDetails: (v: boolean) => void
  setHiddenFromDepth: (d: number | null) => void
  setLegendFocus: (rows: number[]) => void
  setIsImporting: (v: boolean) => void
  setResizePreview: (v: { depth: number; width: number } | null) => void
  setRootDraft: (v: Partial<MindmapNode> | null) => void
  setEditRequest: (v: { id: string; seed?: string } | null) => void
  undo: () => void
  redo: () => void
  snapshotHistory: (key?: string) => void
  clearDiagram: () => void
  /** With parentId, grafts the pasted tree under that node instead of replacing the map. */
  loadFromOutline: (text: string, parentId?: string) => void
  autoAssignIcons: () => void
  pasteImportFn: ((name: string, nodes: MindmapNode[]) => void) | null
  setPasteImportFn: (fn: ((name: string, nodes: MindmapNode[]) => void) | null) => void
}

/** Deepest history we keep; older entries fall off the front. */
const HISTORY_LIMIT = 100
/** A burst of same-key edits (slider or colour drag) collapses into 1 entry. */
const HISTORY_COALESCE_MS = 400

let lastHistoryKey: string | null = null
let lastHistoryAt = 0

function resetHistoryCoalesce() {
  lastHistoryKey = null
  lastHistoryAt = 0
}

/**
 * Key a snapshot by the fields being written, so 1 gesture is 1 entry: a width
 * slider drag, a colour picker drag, a node drag (x/y per pointermove), or the AI
 * icon pass writing an icon onto every node in turn.
 */
function fieldKey(scope: string, updates: object): string {
  return `${scope}:${Object.keys(updates).sort().join(',')}`
}

/** Everything an edit can change that is NOT pure view state. */
function captureHistory(state: MindmapStore): HistoryState {
  const map = state.activeMindmap
  return {
    nodes: map?.nodes ?? [],
    name: map?.name ?? '',
    type: map?.type ?? state.diagramType,
    lineStyle: map?.lineStyle ?? state.lineStyle,
    themeId: map?.themeId ?? state.themeId,
    showOrderNumbers: map?.showOrderNumbers ?? state.showOrderNumbers,
    sharingEnabled: map?.sharingEnabled ?? false,
    tags: map?.tags ?? [],
  }
}

type RestoredState = Pick<MindmapStore,
  'activeMindmap' | 'diagrams' | 'diagramType' | 'lineStyle' | 'themeId' | 'showOrderNumbers' | 'isDirty'>

function applyHistory(state: MindmapStore, map: Diagram, entry: HistoryState): RestoredState {
  try { localStorage.setItem('mindmaps:themeId', entry.themeId) } catch { /* storage unavailable */ }
  return {
    activeMindmap: {
      ...map,
      nodes: entry.nodes,
      name: entry.name,
      type: entry.type,
      lineStyle: entry.lineStyle,
      themeId: entry.themeId,
      showOrderNumbers: entry.showOrderNumbers,
      sharingEnabled: entry.sharingEnabled,
      tags: entry.tags,
    },
    // Keep the library row in step, or the home list shows the undone name and tags.
    diagrams: state.diagrams.map(d =>
      d.id === map.id ? { ...d, name: entry.name, type: entry.type, tags: entry.tags } : d),
    diagramType: entry.type,
    lineStyle: entry.lineStyle,
    themeId: entry.themeId,
    showOrderNumbers: entry.showOrderNumbers,
    isDirty: true,
  }
}

function pushHistory(state: MindmapStore): Pick<MindmapStore, 'past' | 'future'> {
  return {
    past: [...state.past, captureHistory(state)].slice(-HISTORY_LIMIT),
    future: [],
  }
}

export const useMindmapStore = create<MindmapStore>()(
  subscribeWithSelector((set, get) => ({
    activeMindmap: null,
    diagrams: [],
    selectedNodeIds: [],
    isDirty: false,
    diagramType: 'logic-chart',
    lineStyle: 'curved',
    themeId: localStorage.getItem('mindmaps:themeId') ?? 'default',
    showOrderNumbers: false,
    showChildCount: false,
    hideDetails: false,
    hiddenFromDepth: null,
    legendFocus: [],
    isImporting: false,
    resizePreview: null,
    rootDraft: null,
    editRequest: null,
    past: [],
    future: [],
    pasteImportFn: null,

    setPasteImportFn: (fn) => set({ pasteImportFn: fn }),

    setActiveMindmap: (d) => {
      // Clearing the active map (e.g. after deleting the one being viewed): reset
      // cleanly instead of throwing on d.nodes of a null diagram.
      resetHistoryCoalesce()
      // A legend filter belongs to the map it was set on
      if (get().activeMindmap?.id !== d?.id) set({ legendFocus: [] })
      if (!d) { set({ activeMindmap: null, isDirty: false, past: [], future: [] }); return }
      // Re-run layout on load: reset widths → compute auto-widths → normalize per depth → final layout.
      // A manual width is the one thing worth keeping across the reset — it is the
      // user's own choice, not something layout should recompute for them.
      const freshNodes = d.nodes.map(n => {
        if (n.depth !== 0) {
          return n.widthMode === 'manual'
            ? { ...n, height: 0, manuallyPositioned: false }
            : { ...n, width: 0, height: 0, manuallyPositioned: false }
        }
        // Root: every diagram but the radial mindmap and the honeycomb draws a
        // pill (src/lib/rootPill rootIsPill). Reserve the SAME width the canvas
        // draws so children never overlap it.
        if (rootIsPill(n, d.type)) {
          return { ...n, width: rootPillWidth(n.title, n.fontSize ?? ROOT_FONT), height: nodeHeight(0) }
        }
        return n
      })
      const withWidths = runLayout(freshNodes, d.type)
      const nodes = runLayout(normalizeWidthsPerDepth(withWidths, d.type), d.type)
      const themeId = d.themeId ?? localStorage.getItem('mindmaps:themeId') ?? 'default'
      localStorage.setItem('mindmaps:themeId', themeId)
      set({
        activeMindmap: { ...d, nodes },
        diagramType: d.type,
        lineStyle: d.lineStyle,
        themeId,
        showOrderNumbers: d.showOrderNumbers ?? false,
        past: [],
        future: [],
        isDirty: false,
      })
    },

    setDiagrams: (ds) => set({ diagrams: ds }),
    setSelectedNodeIds: (ids) => set({ selectedNodeIds: ids }),
    setDiagramType: (t) => {
      const state = get()
      if (!state.activeMindmap) return
      state.snapshotHistory('diagramType')
      // Clear manual positions AND reset dimensions so every layout starts fresh with correct sizes for the target type
      const resetNodes = state.activeMindmap.nodes.map(n =>
        n.depth === 0 ? { ...n, manuallyPositioned: false } : { ...n, manuallyPositioned: false, width: 0, height: 0 }
      )
      // Run layout once to get auto-computed widths, normalize per depth, then re-layout for correct positions
      const withWidths = runLayout(resetNodes, t)
      const newNodes = runLayout(normalizeWidthsPerDepth(withWidths, t), t)
      set({
        diagramType: t,
        activeMindmap: { ...state.activeMindmap, type: t, nodes: newNodes },
        isDirty: true,
      })
      const labels: Record<string, string> = {
        'logic-chart': 'Logic Chart', 'mindmap': 'Mind Map', 'graph': 'Graph',
        'fishbone': 'Fishbone', 'timeline': 'Timeline',
        'honeycomb': 'Honeycomb',
      }
      showToast(`✦ Switched to ${labels[t] ?? t}`, { color: '#1a1d2e' })
    },
    setLineStyle: (s) => {
      const state = get()
      if (!state.activeMindmap) return
      state.snapshotHistory('lineStyle')
      set({
        lineStyle: s,
        activeMindmap: { ...state.activeMindmap, lineStyle: s },
        isDirty: true,
      })
    },
    setIsDirty: (v) => set({ isDirty: v }),

    setTheme: (id) => {
      localStorage.setItem('mindmaps:themeId', id)
      const state = get()
      const palette = getTheme(id).colors
      // Re-color all L1 nodes (depth === 1) using the new theme palette
      if (state.activeMindmap) {
        state.snapshotHistory('theme')
        const l1s = state.activeMindmap.nodes.filter(n => n.depth === 1)
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        const nodes = state.activeMindmap.nodes.map(n => {
          if (n.depth !== 1) return n
          const idx = l1s.findIndex(l => l.id === n.id)
          const newColor = palette[idx % palette.length]
          // Also propagate color to all descendants of this L1 node
          return { ...n, color: newColor }
        })
        // Propagate L1 color down to descendants
        const colorMap = new Map(nodes.filter(n => n.depth === 1).map(n => [n.id, n.color]))
        function getInheritedColor(node: MindmapNode): string {
          if (node.depth === 1) return colorMap.get(node.id) ?? node.color
          const parent = nodes.find(p => p.id === node.parentId)
          if (!parent) return node.color
          return getInheritedColor(parent)
        }
        const recolored = nodes.map(n => n.depth > 1 ? { ...n, color: getInheritedColor(n) } : n)
        const updatedDiagram = { ...state.activeMindmap, themeId: id, nodes: recolored }
        set({ themeId: id, activeMindmap: updatedDiagram, isDirty: true })
        // Immediately update localStorage cache so homepage minimap reflects new colors instantly
        try {
          localStorage.setItem(`mindmaps:diagram:${updatedDiagram.id}`, JSON.stringify(updatedDiagram))
        } catch { /* quota errors are non-fatal */ }
      } else {
        set({ themeId: id })
      }
    },

    snapshotHistory: (key?: string) => {
      const now = Date.now()
      if (key && key === lastHistoryKey && now - lastHistoryAt < HISTORY_COALESCE_MS) {
        // Same control still being dragged: extend the window, keep the 1 entry.
        lastHistoryAt = now
        return
      }
      lastHistoryKey = key ?? null
      lastHistoryAt = now
      set(pushHistory(get()))
    },

    addNode: (parentId, title = 'New Node', afterId) => {
      const state = get()
      if (!state.activeMindmap) throw new Error('No active diagram')
      state.snapshotHistory()

      const parent = parentId ? state.activeMindmap.nodes.find(n => n.id === parentId) : null
      const depth = parent ? parent.depth + 1 : 0
      const siblings = state.activeMindmap.nodes.filter(n => n.parentId === parentId)
      // Depth-1 nodes (direct children of root) each get a unique palette color
      const palette = getTheme(get().themeId).colors
      const color = parent?.depth === 0
        ? palette[siblings.length % palette.length]
        : (parent ? parent.color : palette[8] ?? '#6366f1')
      const newNode: MindmapNode = {
        id: uuid(),
        title,
        color,
        parentId,
        depth,
        x: (parent?.x ?? 400) + 220,
        y: (parent?.y ?? 300) + siblings.length * 60,
        width: depth === 0 ? 180 : computeNodeWidth(title, depth, false),
        height: depth === 0 ? 180 : nodeHeight(depth),
        sortOrder: siblings.length,
      }
      const sorted = [...siblings].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      const at = afterId ? sorted.findIndex(n => n.id === afterId) + 1 : sorted.length
      const order = new Map([...sorted.slice(0, at || sorted.length), newNode, ...sorted.slice(at || sorted.length)].map((n, i) => [n.id, i]))
      // Strip manuallyPositioned so the layout is always clean when adding nodes
      const reset = [...state.activeMindmap.nodes, newNode].map(n => ({ ...n, sortOrder: order.get(n.id) ?? n.sortOrder, manuallyPositioned: false }))
      const laid = runLayout(normalizeWidthsPerDepth(reset, state.diagramType), state.diagramType)
      const newNodes = rebalanceColors(laid, palette)
      set({
        activeMindmap: { ...state.activeMindmap, nodes: newNodes },
        isDirty: true,
      })
      return newNode
    },

    updateNode: (id, updates) => {
      const state = get()
      if (!state.activeMindmap) return
      // Keyed by the fields written, so a node drag (x/y per pointermove) is 1 entry.
      state.snapshotHistory(fieldKey('node', updates))
      const nodes = state.activeMindmap.nodes.map(n => {
        if (n.id !== id) return n
        const merged = { ...n, ...updates }
        // Auto-resize width when title changes (non-root, non-manual nodes only)
        if (updates.title !== undefined && n.depth > 0 && n.widthMode !== 'manual') {
          const hasIcon = !!merged.icon
          merged.width = computeNodeWidth(updates.title, n.depth, hasIcon)
        }
        return merged
      })
      // Keep diagram name in sync with root node title
      const isRoot = state.activeMindmap.nodes.find(n => n.id === id)?.parentId === null
      const name = isRoot && updates.title ? updates.title : state.activeMindmap.name
      set({
        activeMindmap: { ...state.activeMindmap, name, nodes },
        isDirty: true,
      })
    },

    batchUpdateNodes: (ids, updates) => {
      const state = get()
      if (!state.activeMindmap || ids.length === 0) return
      state.snapshotHistory(fieldKey('batch', updates))
      const idSet = new Set(ids)
      const nodes = state.activeMindmap.nodes.map(n => idSet.has(n.id) ? { ...n, ...updates } : n)
      set({ activeMindmap: { ...state.activeMindmap, nodes }, isDirty: true })
    },

    reorderNode: (nodeId, insertBeforeId) => {
      const state = get()
      if (!state.activeMindmap) return
      const moving = state.activeMindmap.nodes.find(n => n.id === nodeId)
      if (!moving) return
      state.snapshotHistory()
      const siblings = state.activeMindmap.nodes
        .filter(n => n.parentId === moving.parentId && n.id !== nodeId)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      const insertIdx = insertBeforeId
        ? siblings.findIndex(n => n.id === insertBeforeId)
        : siblings.length
      const reordered = [
        ...siblings.slice(0, insertIdx),
        moving,
        ...siblings.slice(insertIdx),
      ]
      const idToOrder = new Map(reordered.map((n, i) => [n.id, i]))
      const nodes = state.activeMindmap.nodes
        .map(n => idToOrder.has(n.id) ? { ...n, sortOrder: idToOrder.get(n.id)!, manuallyPositioned: false } : n)
      const laid = runLayout(nodes, state.diagramType)

      const recolored = rebalanceColors(laid, getTheme(state.themeId).colors)
      set({ activeMindmap: { ...state.activeMindmap, nodes: recolored }, isDirty: true })
    },

    deleteNode: (id) => {
      const state = get()
      if (!state.activeMindmap) return
      state.snapshotHistory()
      // Delete node and all descendants
      function getDescendants(nodeId: string): string[] {
        const children = state.activeMindmap!.nodes.filter(n => n.parentId === nodeId)
        return [nodeId, ...children.flatMap(c => getDescendants(c.id))]
      }
      const toDelete = new Set(getDescendants(id))
      const remaining = state.activeMindmap.nodes.filter(n => !toDelete.has(n.id))
      const reindexed = reindexSortOrders(remaining)
      const laid = runLayout(reindexed.map(n => ({ ...n, manuallyPositioned: false })), state.diagramType)
      const nodes = rebalanceColors(laid, getTheme(state.themeId).colors)
      set({
        activeMindmap: { ...state.activeMindmap, nodes },
        selectedNodeIds: state.selectedNodeIds.filter(nid => !toDelete.has(nid)),
        isDirty: true,
      })
    },

    deleteSelectedNodes: () => {
      const state = get()
      if (!state.activeMindmap || state.selectedNodeIds.length === 0) return
      // Never delete the root node
      const rootId = state.activeMindmap.nodes.find(n => n.parentId === null)?.id
      const idsToDelete = state.selectedNodeIds.filter(id => id !== rootId)
      if (idsToDelete.length === 0) return
      state.snapshotHistory()
      function getDescendants(nodeId: string): string[] {
        const children = state.activeMindmap!.nodes.filter(n => n.parentId === nodeId)
        return [nodeId, ...children.flatMap(c => getDescendants(c.id))]
      }
      const toDelete = new Set(idsToDelete.flatMap(id => getDescendants(id)))
      const remaining = state.activeMindmap.nodes.filter(n => !toDelete.has(n.id))
      const reindexed = reindexSortOrders(remaining)
      const laid = runLayout(reindexed.map(n => ({ ...n, manuallyPositioned: false })), state.diagramType)
      const nodes = rebalanceColors(laid, getTheme(state.themeId).colors)
      set({ activeMindmap: { ...state.activeMindmap, nodes }, selectedNodeIds: [], isDirty: true })
    },

    dissolveNode: (id) => {
      const state = get()
      if (!state.activeMindmap) return
      const node = state.activeMindmap.nodes.find(n => n.id === id)
      if (!node || node.parentId === null) return // never dissolve root
      state.snapshotHistory()
      // Re-parent direct children to this node's parent, inheriting depth-1
      const children = state.activeMindmap.nodes.filter(n => n.parentId === id)
      const siblingsOfNode = state.activeMindmap.nodes
        .filter(n => n.parentId === node.parentId && n.id !== id)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      const insertAt = node.sortOrder ?? siblingsOfNode.length
      // Build updated nodes: remove dissolved node, re-parent its children
      const updated = state.activeMindmap.nodes
        .filter(n => n.id !== id)
        .map(n => {
          if (n.parentId === id) {
            return { ...n, parentId: node.parentId, depth: node.depth, manuallyPositioned: false }
          }
          return n
        })
      // Fix sortOrders: slot children in where the dissolved node was
      const newSiblings = [
        ...siblingsOfNode.filter(n => (n.sortOrder ?? 0) < insertAt),
        ...children.map((c, i) => ({ ...c, sortOrder: insertAt + i })),
        ...siblingsOfNode.filter(n => (n.sortOrder ?? 0) >= insertAt).map((n, i) => ({
          ...n, sortOrder: insertAt + children.length + i,
        })),
      ]
      const orderMap = new Map(newSiblings.map(n => [n.id, n.sortOrder]))
      const patched = updated.map(n => orderMap.has(n.id) ? { ...n, sortOrder: orderMap.get(n.id)! } : n)
      const reindexed = reindexSortOrders(patched)
      const laid = runLayout(reindexed.map(n => ({ ...n, manuallyPositioned: false })), state.diagramType)
      const nodes = rebalanceColors(laid, getTheme(state.themeId).colors)
      set({ activeMindmap: { ...state.activeMindmap, nodes }, selectedNodeIds: [], isDirty: true })
    },

    dissolveSelectedNodes: () => {
      const state = get()
      if (!state.activeMindmap || state.selectedNodeIds.length === 0) return
      const rootId = state.activeMindmap.nodes.find(n => n.parentId === null)?.id
      // Process shallowest first so re-parenting cascades correctly
      const toDissolve = state.selectedNodeIds
        .filter(id => id !== rootId)
        .map(id => state.activeMindmap!.nodes.find(n => n.id === id)!)
        .filter(Boolean)
        .sort((a, b) => a.depth - b.depth)
      if (toDissolve.length === 0) return
      state.snapshotHistory()
      let nodes = state.activeMindmap.nodes
      for (const target of toDissolve) {
        const node = nodes.find(n => n.id === target.id)
        if (!node || node.parentId === null) continue
        const children = nodes.filter(n => n.parentId === node.id)
        const siblings = nodes.filter(n => n.parentId === node.parentId && n.id !== node.id)
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
        const insertAt = node.sortOrder ?? siblings.length
        nodes = nodes
          .filter(n => n.id !== node.id)
          .map(n => n.parentId === node.id
            ? { ...n, parentId: node.parentId, depth: node.depth, manuallyPositioned: false }
            : n)
        const newSiblings = [
          ...siblings.filter(n => (n.sortOrder ?? 0) < insertAt),
          ...children.map((c, i) => ({ ...c, sortOrder: insertAt + i })),
          ...siblings.filter(n => (n.sortOrder ?? 0) >= insertAt).map((n, i) => ({
            ...n, sortOrder: insertAt + children.length + i,
          })),
        ]
        const orderMap = new Map(newSiblings.map(n => [n.id, n.sortOrder]))
        nodes = nodes.map(n => orderMap.has(n.id) ? { ...n, sortOrder: orderMap.get(n.id)! } : n)
      }
      const reindexed = reindexSortOrders(nodes)
      const laid = runLayout(reindexed.map(n => ({ ...n, manuallyPositioned: false })), state.diagramType)
      const result = rebalanceColors(laid, getTheme(state.themeId).colors)
      set({ activeMindmap: { ...state.activeMindmap, nodes: result }, selectedNodeIds: [], isDirty: true })
    },

    resizeNodeDepth: (depth, width) => {
      const state = get()
      if (!state.activeMindmap) return
      state.snapshotHistory(`resizeDepth:${depth}`)
      const clamped = Math.max(100, Math.min(500, width))
      const nodes = state.activeMindmap.nodes.map(n =>
        n.depth === depth ? { ...n, width: clamped, widthMode: 'manual' as const, manuallyPositioned: false } : n
      )
      const laid = runLayout(nodes, state.diagramType)
      set({ activeMindmap: { ...state.activeMindmap, nodes: laid }, isDirty: true })
    },

    rerunLayout: () => {
      const state = get()
      if (!state.activeMindmap) return
      // A re-layout that trails an edit (a shape change, a root title commit) belongs
      // to that edit's entry, not to one of its own.
      state.snapshotHistory(lastHistoryKey ?? 'layout')
      const nodes = normalizeWidthsPerDepth(state.activeMindmap.nodes.map(n => ({ ...n, manuallyPositioned: false })), state.diagramType)
      const newNodes = runLayout(nodes, state.diagramType)
      set({ activeMindmap: { ...state.activeMindmap, nodes: newNodes }, isDirty: true })
    },

    setShareEnabled: (enabled) => {
      const state = get()
      if (!state.activeMindmap) return
      state.snapshotHistory('shareEnabled')
      set({ activeMindmap: { ...state.activeMindmap, sharingEnabled: enabled }, isDirty: true })
    },

    setMapTags: (tags) => {
      const state = get()
      if (!state.activeMindmap) return
      state.snapshotHistory('tags')
      set({
        activeMindmap: { ...state.activeMindmap, tags },
        diagrams: state.diagrams.map(d => d.id === state.activeMindmap!.id ? { ...d, tags } : d),
        isDirty: true,
      })
    },

    setShowOrderNumbers: (v) => {
      const state = get()
      if (!state.activeMindmap) return
      state.snapshotHistory('showOrderNumbers')
      set({ showOrderNumbers: v, activeMindmap: { ...state.activeMindmap, showOrderNumbers: v }, isDirty: true })
    },

    setShowChildCount: (v) => set({ showChildCount: v }),

    setHideDetails: (v) => set({ hideDetails: v }),
    setHiddenFromDepth: (d) => set({ hiddenFromDepth: d }),
    setLegendFocus: (rows) => set({ legendFocus: rows }),

    setIsImporting: (v) => set({ isImporting: v }),
    setResizePreview: (v) => set({ resizePreview: v }),
    setRootDraft: (v) => set({ rootDraft: v }),
    setEditRequest: (v) => set({ editRequest: v }),

    undo: () => {
      const state = get()
      if (state.past.length === 0 || !state.activeMindmap) return
      resetHistoryCoalesce()
      const prev = state.past[state.past.length - 1]
      set({
        ...applyHistory(state, state.activeMindmap, prev),
        past: state.past.slice(0, -1),
        future: [captureHistory(state), ...state.future].slice(0, HISTORY_LIMIT),
      })
    },

    redo: () => {
      const state = get()
      if (state.future.length === 0 || !state.activeMindmap) return
      resetHistoryCoalesce()
      const next = state.future[0]
      set({
        ...applyHistory(state, state.activeMindmap, next),
        past: [...state.past, captureHistory(state)].slice(-HISTORY_LIMIT),
        future: state.future.slice(1),
      })
    },

    autoAssignIcons: () => {
      const state = get()
      if (!state.activeMindmap) return
      state.snapshotHistory('autoIcons')
      const nodes = state.activeMindmap.nodes.map(n =>
        n.depth === 1 ? { ...n, icon: n.icon ?? guessIcon(n.title) } : n
      )
      set({ activeMindmap: { ...state.activeMindmap, nodes }, isDirty: true })
    },

    clearDiagram: () => {
      resetHistoryCoalesce()
      set({ activeMindmap: null, selectedNodeIds: [], past: [], future: [], isDirty: false })
    },

    loadFromOutline: (text: string, parentId?: string) => {
      const state = get()
      if (!state.activeMindmap && !state.pasteImportFn) return

      // --- Flat item type used internally ---
      type FlatItem = { title: string; indent: number; icon?: string; emoji?: string; color?: string }
      let parsed: FlatItem[] = []

      // Normalize icon names from any source (HeroIcons, etc.) to our Lucide names
      const ICON_ALIASES: Record<string, string> = {
        fire: 'flame', 'fire-icon': 'flame',
        'globe-alt': 'globe', 'globe-americas': 'globe', 'globe-europe-africa': 'globe',
        'circle-stack': 'layers', stack: 'layers',
        cube: 'package', 'cube-transparent': 'package',
        'archive-box': 'folder', archive: 'folder',
        sun: 'star', moon: 'star',
        'academic-cap': 'graduate', 'graduation-cap': 'graduate',
        'chat-bubble': 'message', 'chat-bubble-left': 'message',
        'device-phone-mobile': 'phone', 'phone-arrow-up-right': 'phone',
        'beaker': 'flask',
        'arrow-trending-up': 'trending', 'chart-bar': 'chart', 'chart-pie': 'pie',
        'paint-brush': 'paint', 'swatch': 'paint',
        'face-smile': 'smile', 'emoji-happy': 'smile',
        'building-office': 'building', 'building-office-2': 'building',
        'banknotes': 'dollar', 'currency-dollar': 'dollar',
        'shopping-bag': 'cart', 'shopping-cart': 'cart',
        'credit-card': 'card',
        'magnifying-glass': 'search',
        'document-text': 'file', document: 'file',
        'clock': 'clock', 'calendar-days': 'calendar',
        'bell-alert': 'bell',
        'exclamation-circle': 'alert', 'exclamation-triangle': 'alert',
        'information-circle': 'info',
        'question-mark-circle': 'help',
        'arrow-path': 'refresh',
        'share': 'share', 'arrow-up-on-square': 'share',
        'arrow-down-tray': 'download', 'arrow-up-tray': 'upload',
        'photo': 'image', 'film': 'video',
        'microphone': 'mic',
        'computer-desktop': 'monitor', 'device-tablet': 'monitor',
        'signal': 'wifi', 'wifi': 'wifi',
        'map-pin': 'map-pin', 'location-marker': 'map-pin',
        'bookmark': 'bookmark', 'tag': 'tag',
        'hashtag': 'hash', 'at-symbol': 'at',
        'paper-airplane': 'send',
        'wrench-screwdriver': 'wrench', 'cog-6-tooth': 'settings', 'cog-8-tooth': 'cog',
        'server': 'server', 'circle-nodes': 'server',
        'cloud-arrow-up': 'cloud', 'cloud-arrow-down': 'cloud',
        'lock-closed': 'lock', 'lock-open': 'lock',
        'key': 'key', 'shield-check': 'shield', 'shield-exclamation': 'shield',
        'code-bracket': 'code', 'command-line': 'terminal',
        'cpu-chip': 'cpu', 'link': 'link', 'squares-2x2': 'layers',
        'rocket-launch': 'rocket', 'bolt': 'zap', 'lightning-bolt': 'zap',
        'light-bulb': 'lightbulb', 'sparkle': 'sparkles',
        'user-circle': 'user', 'user-group': 'user',
        'inbox': 'mail', 'envelope': 'mail',
        'heart': 'heart', 'hand-heart': 'heart',
        'trophy': 'trophy', 'star': 'star', 'flag': 'flag',
        'map': 'map', 'compass': 'compass',
        'crosshairs': 'crosshair', 'viewfinder-circle': 'crosshair',
        'target': 'target', 'cursor-arrow-rays': 'target',
        'activity': 'activity', 'pulse': 'activity',
      }
      function normalizeIcon(raw: string | undefined): string | undefined {
        if (!raw) return undefined
        // Strip "Icon" suffix, convert PascalCase/camelCase to kebab-case
        const kebab = raw
          .replace(/Icon$/, '')
          .replace(/([A-Z])/g, (_m, l, i) => (i === 0 ? l.toLowerCase() : '-' + l.toLowerCase()))
          .toLowerCase()
        if (ICON_MAP[kebab]) return kebab
        if (ICON_ALIASES[kebab]) return ICON_ALIASES[kebab]
        return raw ? 'sparkles' : undefined  // fallback — never leave empty if icon was provided
      }

      // Try JSON first
      const trimmed = text.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const json = JSON.parse(trimmed)
          // Flatten recursive { title, icon?, children? } tree into indent list
          function flattenJson(node: Record<string, unknown> | string, depth: number, inheritColor?: string) {
            if (typeof node === 'string') { parsed.push({ title: node.trim(), indent: depth, color: inheritColor }); return }
            // New format: title is the non-metadata key, its value is children array
            const titleKey = Object.keys(node).find(k => !OUTLINE_META_KEYS.has(k))
            const nodeColor = (typeof node.color === 'string' && node.color.trim()) ? node.color.trim() : inheritColor
            if (titleKey) {
              parsed.push({ title: titleKey, indent: depth, icon: normalizeIcon(node.icon as string | undefined), emoji: node.emoji as string | undefined, color: nodeColor })
              const kids = node[titleKey]
              if (Array.isArray(kids)) for (const child of kids) flattenJson(child as Record<string, unknown> | string, depth + 1, nodeColor)
              return
            }
            // Legacy format: { title/name, icon, emoji, children }
            const title = ((node.title ?? node.name) as string | undefined ?? '').trim()
            if (!title) return
            parsed.push({ title, indent: depth, icon: normalizeIcon(node.icon as string | undefined), emoji: node.emoji as string | undefined, color: nodeColor })
            if (Array.isArray(node.children)) {
              for (const child of node.children) flattenJson(child as Record<string, unknown> | string, depth + 1, nodeColor)
            }
          }
          const roots = Array.isArray(json) ? json : [json]
          for (const r of roots) flattenJson(r, 0)
        } catch {
          // not valid JSON, fall through to text parsing
        }
      }

      // Fall back to indented text
      if (parsed.length === 0) {
        if (!text.split('\n').some(l => l.trim())) return
        parsed = parseIndentedOutline(text)
      }

      if (parsed.length === 0) return

      const target = parentId ? state.activeMindmap?.nodes.find(n => n.id === parentId) : undefined
      if (target && state.activeMindmap) {
        // Paste into the open map: every top-level line becomes a child of the target,
        // one undo step, nothing else in the map changes.
        const minIndent = Math.min(...parsed.map(p => p.indent))
        const items = [{ title: target.title, indent: 0 }, ...parsed.map(p => ({ ...p, indent: p.indent - minIndent + 1 }))]
        const { parentIndex, depths, sortOrders } = assembleOutlineTree(items)
        const ids = items.map((_, i) => (i === 0 ? target.id : uuid()))
        const existing = state.activeMindmap.nodes
        const siblingBase = existing.filter(n => n.parentId === target.id).length
        const added: MindmapNode[] = items.slice(1).map((p, j) => {
          const i = j + 1
          const depth = target.depth + depths[i]
          const parent = parentIndex[i] === 0
          const src = p as FlatItem
          const icon = depth <= 2 ? src.icon : undefined
          const emoji = depth <= 2 ? src.emoji : undefined
          return {
            id: ids[i],
            title: p.title,
            parentId: ids[parentIndex[i]!],
            depth,
            sortOrder: parent ? siblingBase + sortOrders[i] : sortOrders[i],
            color: src.color ?? (target.depth === 0 ? getTheme(state.themeId).colors[0] : target.color),
            x: target.x, y: target.y,
            width: computeNodeWidth(p.title, depth, !!(icon || emoji)),
            height: emoji ? Math.max(nodeHeight(depth), 48) : nodeHeight(depth),
            icon,
            emoji,
          }
        })
        state.snapshotHistory()
        const reset = [...existing, ...added].map(n => ({ ...n, manuallyPositioned: false }))
        const laid = runLayout(normalizeWidthsPerDepth(reset, state.diagramType), state.diagramType)
        const nodes = parsed.some(p => p.color) ? laid : rebalanceColors(laid, getTheme(state.themeId).colors)
        set({
          activeMindmap: { ...state.activeMindmap, nodes },
          selectedNodeIds: added.filter(n => n.parentId === target.id).map(n => n.id),
          isDirty: true,
        })
        return
      }

      // Normalize indents and wrap multiple roots, then assemble the parent tree
      normalizeOutlineRoots(parsed)
      const { parentIndex, depths, sortOrders } = assembleOutlineTree(parsed)
      const nodeIds = parsed.map(() => uuid())
      const parentIds = parentIndex.map(pi => (pi !== null ? nodeIds[pi] : null))

      const palette = getTheme(state.themeId).colors
      const hasExplicitColors = parsed.some(p => p.color)
      const rawNodes: MindmapNode[] = parsed.map((p, i) => {
        const depth = depths[i]
        const icon = depth <= 2 ? p.icon : undefined
        const emoji = depth <= 2 ? p.emoji : undefined
        const hasVisualZone = !!(icon || emoji)
        return {
          id: nodeIds[i],
          title: p.title,
          parentId: parentIds[i],
          depth,
          sortOrder: sortOrders[i],
          color: p.color ?? palette[0],
          x: 0, y: 0,
          width: depth === 0 ? 180 : computeNodeWidth(p.title, depth, hasVisualZone),
          // An emoji badge needs a little more box than the depth's plain text row.
          height: depth === 0 ? 180 : (emoji ? Math.max(nodeHeight(depth), 48) : nodeHeight(depth)),
          manuallyPositioned: false,
          icon,
          emoji,
        }
      })

      set({ isImporting: true })
      const layoutType = state.activeMindmap?.type ?? state.diagramType ?? 'logic-chart'
      const laid = runLayout(normalizeWidthsPerDepth(rawNodes, layoutType), layoutType)
      const nodes = hasExplicitColors ? laid : rebalanceColors(laid, palette)
      const name = parsed[0].title

      const { pasteImportFn } = get()
      if (pasteImportFn) {
        pasteImportFn(name, nodes)
      } else {
        state.snapshotHistory()
        set({
          activeMindmap: { ...state.activeMindmap!, name, nodes },
          selectedNodeIds: [],
          isDirty: true,
        })
      }
      setTimeout(() => set({ isImporting: false }), 900)
    },
  }))
)

// Auto-persist to localStorage whenever the diagram changes
// This is the safety net — no matter what, localStorage always has the latest
const LS_KEY = (id: string) => `mindmaps:diagram:${id}`
const LS_LIST = 'mindmaps:list'

function writeMapToCache(map: Diagram) {
  try {
    const now = new Date().toISOString()
    localStorage.setItem(LS_KEY(map.id), JSON.stringify({ ...map, updatedAt: now }))
    // Update the list entry too
    const list: { id: string; name: string; type: string; updatedAt: string; tags?: string[] }[] =
      JSON.parse(localStorage.getItem(LS_LIST) ?? '[]')
    const idx = list.findIndex(m => m.id === map.id)
    const meta = { id: map.id, name: map.name, type: map.type, updatedAt: now, tags: map.tags ?? [] }
    if (idx >= 0) list[idx] = meta; else list.unshift(meta)
    localStorage.setItem(LS_LIST, JSON.stringify(list))
  } catch { /* storage full / unavailable */ }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null
let persistPending: Diagram | null = null

// Flush the pending debounced cache write immediately (tab hide/unload, and tests).
export function flushMindmapPersist() {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
  if (persistPending) { writeMapToCache(persistPending); persistPending = null }
}

// Throttle the localStorage mirror: a node drag calls updateNode per pointermove, so
// serializing the whole diagram on every change fought the render loop. Collapse bursts
// into one write per window; flush on tab hide/unload so nothing is lost.
useMindmapStore.subscribe(
  (state) => ({ dirty: state.isDirty, map: state.activeMindmap }),
  ({ dirty, map }) => {
    if (!dirty || !map) return
    persistPending = map
    if (!persistTimer) persistTimer = setTimeout(flushMindmapPersist, 400)
  },
  { equalityFn: (a, b) => a.dirty === b.dirty && a.map === b.map }
)

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', flushMindmapPersist)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushMindmapPersist()
  })
}
