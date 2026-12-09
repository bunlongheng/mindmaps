import { useRef, useState, useCallback, useEffect, useMemo } from 'react'
import { AddMenu, FloatItems, TopToolbar } from './FloatLayer'
import { useShallow } from 'zustand/react/shallow'
import { useMindmapStore, runLayout } from '../../store/mindmapStore'
import { getTheme } from '../../lib/themes'
import { EdgeLayer } from './EdgeLayer'
import { Node } from './Node'
import { useKeyboard } from '../../hooks/useKeyboard'
import { computeBranchColors } from '../../lib/branchColor'
import {
  isDarkBg, neonFilterSpecs,
  NEON_CORE_OPACITY, NEON_HALO_OPACITY, NEON_TEXT_BLUR, NEON_TEXT_FILTER,
} from '../../lib/color'
import { computeSubtreeCounts } from '../../lib/nodeCounts'
import { legendHidden } from '../../lib/legend'
import { normalizeWidthsPerDepth } from '../../lib/widthNormalize'
import { combSizeOf, combStyleOf, drawnCellRadius, hexDoorEdge, hexPoints, meshFillerCells, meshGroupOutlines, meshCellRadius, MESH_WALL_WIDTH } from '../../lib/hex'
import { darken } from '../../lib/color'
import { radialNodeExtent } from '../../lib/layout/graph'
import { GLOSS_LINEAR_ID, GLOSS_RADIAL_ID, GLOSS_RADIAL_CX, GLOSS_RADIAL_CY, GLOSS_RADIAL_R, GLOSS_STOPS } from '../../lib/gloss'

interface DiagramCanvasProps {
  onNodeSelect: (nodeId: string | null) => void
  readOnly?: boolean
  noInteract?: boolean
  rightInset?: number   // width of an overlay panel on the right, so a fit centres in what is actually visible
  onDelete?: () => void
}

export function DiagramCanvas({ onNodeSelect, readOnly, noInteract, rightInset = 0 }: DiagramCanvasProps) {
  // Shallow-selected slice so the canvas only re-renders when one of these actually changes,
  // not on unrelated store writes (resizePreview, HUD flags, showChildCount, etc.).
  const { activeMindmap, selectedNodeIds, setSelectedNodeIds, diagramType, lineStyle, themeId, addNode, reorderNode, isImporting, hideDetails, hiddenFromDepth, legendFocus, rootDraft } = useMindmapStore(
    useShallow(s => ({
      activeMindmap: s.activeMindmap, selectedNodeIds: s.selectedNodeIds, setSelectedNodeIds: s.setSelectedNodeIds,
      diagramType: s.diagramType, lineStyle: s.lineStyle, themeId: s.themeId, addNode: s.addNode,
      reorderNode: s.reorderNode, isImporting: s.isImporting, hideDetails: s.hideDetails, hiddenFromDepth: s.hiddenFromDepth, legendFocus: s.legendFocus, rootDraft: s.rootDraft,
    })),
  )
  const counts = useMemo(() => computeSubtreeCounts(activeMindmap?.nodes ?? []), [activeMindmap?.nodes])
  // Honeycomb cells: 1 shared radius in a mesh, a text-fit radius each in a web; resolved
  // once per node set instead of inside every Node (a mesh radius scans the whole map).
  const cellRadii = useMemo(() => {
    const ns = activeMindmap?.nodes ?? []
    if (diagramType !== 'honeycomb' || !ns.length) return null
    const style = combStyleOf(ns), size = combSizeOf(ns)
    return new Map(ns.map(n => [n.id, drawnCellRadius(n, ns, style, size)]))
  }, [activeMindmap?.nodes, diagramType])
  // "Outward" in a radial mind map is measured from the root, so every Node needs the
  // root's centre. Resolved once here rather than by an O(n) find inside each node.
  const rootNode = activeMindmap?.nodes.find(n => n.parentId === null)
  const rcx = rootNode ? rootNode.x + rootNode.width / 2 : null
  const rcy = rootNode ? rootNode.y + rootNode.height / 2 : null
  // Keyed on the numbers so the object only changes when the root actually moves
  const rootCenter = useMemo(() => rcx === null || rcy === null ? null : { x: rcx, y: rcy }, [rcx, rcy])
  const selSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds])

  const visibleNodes = useMemo(() => {
    const maxDepth = Math.min(hideDetails ? 2 : Infinity, hiddenFromDepth === null ? Infinity : hiddenFromDepth - 1)
    let nodes = activeMindmap?.nodes ?? []
    // While the root is typed, lay the map out as if it were committed, so branches
    // move live. Same steps as rerunLayout; display only, nothing is stored.
    if (rootDraft) {
      nodes = runLayout(normalizeWidthsPerDepth(nodes.map(n => ({
        ...n, ...(n.parentId === null ? rootDraft : {}), manuallyPositioned: false,
      })), diagramType), diagramType)
    }
    // Focused legend rows (e.g. only the red dots) hide every other feature
    const hidden = legendHidden(nodes, nodes.find(n => n.parentId === null)?.legend ?? [], legendFocus)
    // A collapsed node hides its whole subtree
    const hide = (pid: string) => { for (const c of nodes) if (c.parentId === pid && !hidden.has(c.id)) { hidden.add(c.id); hide(c.id) } }
    for (const n of nodes) if (n.collapsed) hide(n.id)
    const shown = nodes.filter(n => n.depth <= maxDepth && !hidden.has(n.id))
    if (shown.length === nodes.length) return nodes
    // Re-pack the levels still showing so they close the gaps the hidden ones left,
    // then shift back so the root stays put. Display only - nothing is stored.
    const laid = runLayout(shown.map(n => ({ ...n, manuallyPositioned: false })), diagramType)
    const root = nodes.find(n => n.parentId === null)
    const laidRoot = laid.find(n => n.parentId === null)
    if (!root || !laidRoot) return laid
    const dx = root.x - laidRoot.x, dy = root.y - laidRoot.y
    return laid.map(n => ({ ...n, x: n.x + dx, y: n.y + dy }))
  }, [activeMindmap?.nodes, hideDetails, hiddenFromDepth, legendFocus, diagramType, rootDraft])
  const paletteColors = useMemo(() => computeBranchColors(activeMindmap?.nodes ?? []), [activeMindmap?.nodes])
  // Mesh doorways: the wall a cell shares with its parent, painted in the branch colour.
  // Drawn as 1 layer above every cell, so no parent's own wall can paint over a door.
  const meshDoors = useMemo(() => {
    const ns = activeMindmap?.nodes ?? []
    if (diagramType !== 'honeycomb' || combStyleOf(ns) !== 'mesh' || !cellRadii) return null
    const byId = new Map(ns.map(n => [n.id, n]))
    return ns.flatMap(n => {
      const p = n.parentId ? byId.get(n.parentId) : undefined
      const r = cellRadii.get(n.id)
      if (!p || !r) return []
      const door = hexDoorEdge(n.x + n.width / 2, n.y + n.height / 2, r, p.x + p.width / 2, p.y + p.height / 2)
      // A shade darker than the branch, so the door reads against the solid parent and the pale child alike.
      const base = paletteColors.get(n.id) ?? n.color
      return door ? [{ id: n.id, door, color: base.startsWith('#') ? darken(base, 0.35) : base }] : []
    })
  }, [activeMindmap?.nodes, diagramType, cellRadii, paletteColors])
  // One ring of empty comb around the filled cells, so the mesh ends on a honeycomb
  // edge instead of the ragged outline the data happens to make. Decoration only: not
  // nodes, not selectable, not exported.
  const meshFiller = useMemo(() => {
    const ns = activeMindmap?.nodes ?? []
    if (diagramType !== 'honeycomb' || combStyleOf(ns) !== 'mesh' || !ns.length) return null
    const R = meshCellRadius(ns, combSizeOf(ns))
    return { r: R, cells: meshFillerCells(ns, R, 2) }
  }, [activeMindmap?.nodes, diagramType])
  // Mesh group outlines: a parent and its direct children, bounded by 1 line, so the eye
  // can tell where 1 comb group stops and the next begins. Topics thick, families thin.
  const meshGroups = useMemo(() => {
    const ns = activeMindmap?.nodes ?? []
    if (diagramType !== 'honeycomb' || combStyleOf(ns) !== 'mesh' || !ns.length) return null
    const R = meshCellRadius(ns, combSizeOf(ns))
    return meshGroupOutlines(ns, R).map(g => {
      const base = paletteColors.get(g.parentId) ?? ns.find(n => n.id === g.parentId)?.color ?? '#1a1d2e'
      return { ...g, color: g.depth === 0 ? '#1a1d2e' : base.startsWith('#') ? darken(base, 0.45) : base }
    })
  }, [activeMindmap?.nodes, diagramType, paletteColors])
  const canvasBg = getTheme(themeId).canvasBg
  // The radial mind map's neon glow on a dark canvas: one filter per distinct circle
  // size, defined once here and shared by every orb, so a 200-node map carries a
  // handful of filters instead of two per node. Empty on light themes.
  const neonFilters = useMemo(
    () => (diagramType === 'graph' && isDarkBg(canvasBg)
      ? neonFilterSpecs((activeMindmap?.nodes ?? []).map(n => Math.max(n.width, n.height)))
      : []),
    [diagramType, canvasBg, activeMindmap?.nodes])
  const svgRef = useRef<SVGSVGElement>(null!)
  const gRef = useRef<SVGGElement>(null!)
  const panRef = useRef({ x: 0, y: 0 })
  const zoomCurrentRef = useRef(1)
  const [zoom, setZoom] = useState(1)
  const [rootDragOffset, setRootDragOffset] = useState<{ dx: number; dy: number } | null>(null)
  const rootDragClientRef = useRef<{ x: number; y: number } | null>(null)
  const rootAutoPanRafRef = useRef<number | null>(null)

  // Auto-recover: if diagram has no nodes, add a root
   
  useEffect(() => {
    if (!activeMindmap) return
    if (activeMindmap.nodes.length === 0) {
      addNode(null, activeMindmap.name || 'Root')
    }
  }, [activeMindmap?.id])

  const [showZoomHud, setShowZoomHud] = useState(false)
  const zoomHudTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flashZoomHud = useCallback(() => {
    setShowZoomHud(true)
    if (zoomHudTimer.current) clearTimeout(zoomHudTimer.current)
    zoomHudTimer.current = setTimeout(() => setShowZoomHud(false), 1500)
  }, [])

  // Block browser zoom (Ctrl+scroll / pinch) globally so only canvas zooms
  useEffect(() => {
    const handler = (e: WheelEvent) => { if (e.ctrlKey) e.preventDefault() }
    document.addEventListener('wheel', handler, { passive: false })
    return () => document.removeEventListener('wheel', handler)
  }, [])

  // Apply pan+zoom directly to the SVG group — no React re-render required
  const applyTransform = useCallback((p = panRef.current, z = zoomCurrentRef.current) => {
    if (gRef.current) gRef.current.setAttribute('transform', `translate(${p.x},${p.y}) scale(${z})`)
  }, [])

  // Zoom gestures fire 100+ events a second. Coalesce them into 1 transform write per frame,
  // update the % badge in the DOM, and only touch React state once the gesture settles.
  // While zooming, the svg carries data-zooming so CSS drops the per-node shadows/glows,
  // which otherwise re-rasterize every frame on a 200-node map.
  const zoomBadgeRef = useRef<HTMLDivElement>(null)
  const zoomFrameRef = useRef<number | null>(null)
  const zoomEndTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleZoom = useCallback(() => {
    svgRef.current?.setAttribute('data-zooming', '')
    if (zoomFrameRef.current === null) {
      zoomFrameRef.current = requestAnimationFrame(() => {
        zoomFrameRef.current = null
        applyTransform()
        const t = zoomBadgeRef.current?.firstChild
        if (t) t.nodeValue = `${Math.round(zoomCurrentRef.current * 100)}%`
      })
    }
    if (zoomEndTimer.current) clearTimeout(zoomEndTimer.current)
    zoomEndTimer.current = setTimeout(() => {
      svgRef.current?.removeAttribute('data-zooming')
      setZoom(zoomCurrentRef.current)
    }, 160)
  }, [applyTransform])

  // Fit the whole map into the viewport (zoom capped at 100%). Used by the shared
  // view-only page on load and by Cmd+0 anywhere, so a visitor sees the entire map first.
  const fitToContent = useCallback(() => {
    const svg = svgRef.current
    if (!svg || !visibleNodes.length) return
    const { width: svgW, height: svgH } = svg.getBoundingClientRect()
    if (svgW === 0 || svgH === 0) return
    const nodes = visibleNodes
    // A radial mind map hangs its names outside the circles, so the fit has to cover
    // the label boxes too or the outermost titles are cropped off the viewport.
    const root = nodes.find(n => n.parentId === null)
    const ext = diagramType === 'graph' && root
      ? nodes.map(n => radialNodeExtent(n, root.x + root.width / 2, root.y + root.height / 2))
      : nodes.map(n => ({ left: n.x, top: n.y, right: n.x + n.width, bottom: n.y + n.height }))
    const minX = Math.min(...ext.map(e => e.left))
    const minY = Math.min(...ext.map(e => e.top))
    const maxX = Math.max(...ext.map(e => e.right))
    const maxY = Math.max(...ext.map(e => e.bottom))
    const pad = 80
    const visW = Math.max(200, svgW - rightInset)
    const newZoom = Math.max(0.05, Math.min((visW - pad * 2) / Math.max(1, maxX - minX), (svgH - pad * 2) / Math.max(1, maxY - minY), 1))
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    zoomCurrentRef.current = newZoom
    setZoom(newZoom)  // badge only
    const p = { x: visW / 2 - cx * newZoom, y: svgH / 2 - cy * newZoom }
    panRef.current = p
    applyTransform(p, newZoom)
  }, [visibleNodes, diagramType, applyTransform, rightInset])

  // Cmd+0 / Ctrl+0 fits the whole map, in the editor and on the shared page alike.
  // Cmd/Ctrl + and - zoom the map around the screen centre instead of the browser page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      if (e.key === '0') { e.preventDefault(); fitToContent(); return }
      const factor = e.key === '=' || e.key === '+' ? 1.2 : e.key === '-' || e.key === '_' ? 1 / 1.2 : 0
      const rect = svgRef.current?.getBoundingClientRect()
      if (!factor || !rect) return
      e.preventDefault()
      const oldZoom = zoomCurrentRef.current
      const newZoom = Math.max(0.02, Math.min(10, oldZoom * factor))
      const mx = rect.width / 2, my = rect.height / 2
      panRef.current = { x: mx - ((mx - panRef.current.x) / oldZoom) * newZoom, y: my - ((my - panRef.current.y) / oldZoom) * newZoom }
      zoomCurrentRef.current = newZoom
      scheduleZoom()
      flashZoomHud()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fitToContent, scheduleZoom, flashZoomHud])

  // A newly opened map starts with every layer showing
  useEffect(() => { if (useMindmapStore.getState().hiddenFromDepth !== null) useMindmapStore.getState().setHiddenFromDepth(null) }, [activeMindmap?.id])

  // Opening a map, switching its type, hiding/showing a layer or focusing legend rows fits the whole map into view, centred.
  // It used to open at 100% anchored on the root, which left a 4-layer chart mostly
  // off the right edge until the user zoomed out.
  useEffect(() => {
    if (!activeMindmap) return
    const raf = requestAnimationFrame(fitToContent)
    return () => cancelAnimationFrame(raf)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMindmap?.id, diagramType, hiddenFromDepth, legendFocus, rightInset])

  // Resizing the window refits too, so the whole map stays in view at all times
  useEffect(() => {
    let raf = 0
    const onResize = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(fitToContent) }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); cancelAnimationFrame(raf) }
  }, [fitToContent])

  // Rubber-band selection state
  const [selBox, setSelBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const selStart = useRef<{ cx: number; cy: number } | null>(null)
  const isDragging = useRef(false)

  // Middle-button hand-tool panning (Space+drag was removed: it fought with typing)
  const mousePanRef = useRef<{ x: number; y: number } | null>(null)

  // Pinch-to-zoom state
  const activePointers = useRef<Map<number, { x: number; y: number }>>(new Map())
  const lastPinchDist = useRef<number | null>(null)
  const lastPinchMid = useRef<{ x: number; y: number } | null>(null)
  const touchPanRef = useRef<{ x: number; y: number } | null>(null)

  // Drag-reorder state: snap line between siblings
  const snapTargetRef = useRef<{ insertBeforeId: string | null } | null>(null)

  useKeyboard(!!(readOnly || noInteract))

  function screenToCanvas(screenX: number, screenY: number) {
    const g = gRef.current
    if (!g) return { x: 0, y: 0 }
    const pt = g.ownerSVGElement!.createSVGPoint()
    pt.x = screenX
    pt.y = screenY
    const r = pt.matrixTransform(g.getScreenCTM()!.inverse())
    return { x: r.x, y: r.y }
  }

  const handleWheelRef = useRef<((e: WheelEvent) => void) | null>(null)
  handleWheelRef.current = (e: WheelEvent) => {
    e.preventDefault()
    // Normalize deltaMode: trackpads may fire line (1) or page (2) mode
    const norm = e.deltaMode === 1 ? 15 : e.deltaMode === 2 ? 300 : 1
    const dx = e.deltaX * norm
    const dy = e.deltaY * norm

    if (e.ctrlKey || e.metaKey) {
      // Matches the shared canvas speed: pinch (ctrlKey) 2^(-dy*0.02), Cmd + wheel (metaKey) 2^(-dy*0.002)
      const factor = Math.pow(2, -dy * (e.ctrlKey ? 0.02 : 0.002))
      const oldZoom = zoomCurrentRef.current
      if (!isFinite(oldZoom) || oldZoom <= 0) { zoomCurrentRef.current = 1; return }
      const newZoom = Math.max(0.02, Math.min(10, oldZoom * factor))
      if (!isFinite(newZoom) || newZoom === oldZoom) return
      const newPan = {
        x: e.clientX - ((e.clientX - panRef.current.x) / oldZoom) * newZoom,
        y: e.clientY - ((e.clientY - panRef.current.y) / oldZoom) * newZoom,
      }
      panRef.current = newPan
      zoomCurrentRef.current = newZoom
      scheduleZoom()
      flashZoomHud()
    } else {
      panRef.current = { x: panRef.current.x - dx, y: panRef.current.y - dy }
      scheduleZoom()
    }
  }

  // Attach as non-passive so preventDefault() actually blocks browser back/forward gesture
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const handler = (e: WheelEvent) => handleWheelRef.current?.(e)
    el.addEventListener('wheel', handler, { passive: false })
    return () => el.removeEventListener('wheel', handler)
  }, [])


  const handleBgPointerDown = useCallback((e: React.PointerEvent) => {
    const onBg = e.target === e.currentTarget || (e.target as Element).tagName === 'svg'
    activePointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    // Second finger — switch to pinch regardless of target
    if (activePointers.current.size >= 2) {
      e.preventDefault()
      ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
      selStart.current = null
      isDragging.current = false
      setSelBox(null)
      mousePanRef.current = null
      lastPinchDist.current = null
      lastPinchMid.current = null
      return
    }
    isDragging.current = false
    // Touch: only capture + pan on background taps (not node taps)
    if (e.pointerType !== 'mouse') {
      if (onBg) {
        e.preventDefault()
        ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
        touchPanRef.current = { x: e.clientX, y: e.clientY }
      }
      // Node taps: don't preventDefault, don't capture — let node handle it
      return
    }
    // Look-only mode (touch devices): no marquee/selection-box, no node hit-testing —
    // pinch zoom and 1/2-finger pan above are unaffected since they return before this point.
    if (noInteract) return
    // Mouse on background: capture for pan/select
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    // Middle or right button = hand-tool pan, with the grab hand while it drags
    if (e.button === 1 || e.button === 2) {
      mousePanRef.current = { x: e.clientX, y: e.clientY }
      ;(e.currentTarget as SVGElement).style.cursor = 'grabbing'
      return
    }
    // Mouse: only start rubber-band selection on background clicks
    if (!onBg) return
    const { x, y } = screenToCanvas(e.clientX, e.clientY)
    selStart.current = { cx: x, cy: y }
    setSelBox({ x, y, w: 0, h: 0 })
  }, [noInteract])

  const handleBgPointerMove = useCallback((e: React.PointerEvent) => {
    activePointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    // Mouse hand-tool pan (middle-button)
    if (mousePanRef.current) {
      const dx = e.clientX - mousePanRef.current.x
      const dy = e.clientY - mousePanRef.current.y
      panRef.current = { x: panRef.current.x + dx, y: panRef.current.y + dy }
      scheduleZoom()
      mousePanRef.current = { x: e.clientX, y: e.clientY }
      return
    }
    // Single-finger touch pan
    if (activePointers.current.size === 1 && e.pointerType !== 'mouse' && touchPanRef.current) {
      const dx = e.clientX - touchPanRef.current.x
      const dy = e.clientY - touchPanRef.current.y
      panRef.current = { x: panRef.current.x + dx, y: panRef.current.y + dy }
      scheduleZoom()
      touchPanRef.current = { x: e.clientX, y: e.clientY }
      return
    }
    // Pinch-to-zoom with two fingers — zoom toward midpoint + two-finger pan
    if (activePointers.current.size === 2) {
      const [p1, p2] = Array.from(activePointers.current.values())
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
      const mx = (p1.x + p2.x) / 2
      const my = (p1.y + p2.y) / 2
      if (lastPinchDist.current !== null && lastPinchMid.current !== null) {
        const factor = lastPinchDist.current > 0 ? dist / lastPinchDist.current : 1
        const oldZoom = zoomCurrentRef.current
        if (!isFinite(oldZoom) || oldZoom <= 0) { zoomCurrentRef.current = 1; return }
        const newZoom = Math.max(0.02, Math.min(10, oldZoom * factor))
        if (!isFinite(newZoom)) return
        const lm = lastPinchMid.current
        const newPan = {
          x: mx - ((lm.x - panRef.current.x) / oldZoom) * newZoom,
          y: my - ((lm.y - panRef.current.y) / oldZoom) * newZoom,
        }
        panRef.current = newPan
        zoomCurrentRef.current = newZoom
        scheduleZoom()
        flashZoomHud()
      }
      lastPinchDist.current = dist
      lastPinchMid.current = { x: mx, y: my }
      return
    }
    if (!selStart.current || !activeMindmap) return
    const { x, y } = screenToCanvas(e.clientX, e.clientY)
    const sx = selStart.current.cx
    const sy = selStart.current.cy
    const box = {
      x: Math.min(sx, x), y: Math.min(sy, y),
      w: Math.abs(x - sx), h: Math.abs(y - sy),
    }
    if (box.w > 4 || box.h > 4) {
      isDragging.current = true
      setSelBox(box)
      const hits = activeMindmap.nodes.filter(n =>
        n.x < box.x + box.w && n.x + n.width > box.x &&
        n.y < box.y + box.h && n.y + n.height > box.y
      )
      const ids = hits.map(n => n.id)
      const prev = useMindmapStore.getState().selectedNodeIds
      // Skip the setters when the box still covers the same nodes
      if (ids.length === prev.length && ids.every((id, i) => id === prev[i])) return
      setSelectedNodeIds(ids)
      onNodeSelect(hits.length === 1 ? hits[0].id : null)
    }
  }, [activeMindmap, setSelectedNodeIds, onNodeSelect])

  const handleBgPointerUp = useCallback((e: React.PointerEvent) => {
    activePointers.current.delete(e.pointerId)
    if (activePointers.current.size < 2) {
      lastPinchDist.current = null
      lastPinchMid.current = null
      // Reset touch pan anchor so the remaining finger doesn't cause a jump
      if (activePointers.current.size === 1) {
        const remaining = Array.from(activePointers.current.values())[0]
        touchPanRef.current = { x: remaining.x, y: remaining.y }
      }
    }
    if (activePointers.current.size === 0) touchPanRef.current = null
    // If we were mouse-panning, just clean up — don't clear selection
    if (mousePanRef.current) {
      mousePanRef.current = null
      ;(e.currentTarget as SVGElement).style.cursor = ''
      return
    }
    // Only act if the drag started on the background (selStart was set)
    if (selStart.current && !isDragging.current) {
      setSelectedNodeIds([])
      onNodeSelect(null)
    }
    selStart.current = null
    isDragging.current = false
    setSelBox(null)
  }, [setSelectedNodeIds, onNodeSelect])

  const handleDragMove = useCallback((id: string, _cx: number, cy: number) => {
    // Read from the store so this callback stays stable and memo(Node) holds during drags
    const activeMindmap = useMindmapStore.getState().activeMindmap
    if (!activeMindmap) return
    const node = activeMindmap.nodes.find(n => n.id === id)
    if (!node) return
    // Find siblings (same parent), sorted by Y
    const siblings = activeMindmap.nodes
      .filter(n => n.parentId === node.parentId && n.id !== id)
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    if (siblings.length === 0) { snapTargetRef.current = null; return }
    // Find insertion point: which gap does cy fall into?
    let insertBefore: string | null = null
    for (let i = 0; i < siblings.length; i++) {
      const sib = siblings[i]
      const sibCY = sib.y + sib.height / 2
      if (cy < sibCY) {
        insertBefore = sib.id
        break
      }
    }
    snapTargetRef.current = { insertBeforeId: insertBefore }
  }, [])

  const handleDragEnd = useCallback((id: string) => {
    const snap = snapTargetRef.current
    snapTargetRef.current = null
    if (!snap) return
    // Dropped without changing the order (e.g. the top topic dragged higher): keep it
    // where it was dropped and bring its children along, instead of snapping it back
    const st = useMindmapStore.getState()
    const map = st.activeMindmap
    const node = map?.nodes.find(n => n.id === id)
    if (map && node) {
      const sibs = map.nodes.filter(n => n.parentId === node.parentId).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      const next = sibs[sibs.findIndex(n => n.id === id) + 1]?.id ?? null
      if (snap.insertBeforeId === next) {
        useMindmapStore.setState({ activeMindmap: { ...map, nodes: runLayout(map.nodes, st.diagramType) }, isDirty: true })
        return
      }
    }
    reorderNode(id, snap.insertBeforeId)
  }, [reorderNode])

  const handleRootDragOffset = useCallback((info: { dx: number; dy: number; clientX: number; clientY: number } | null) => {
    if (!info) {
      rootDragClientRef.current = null
      setRootDragOffset(null)
      if (rootAutoPanRafRef.current) {
        cancelAnimationFrame(rootAutoPanRafRef.current)
        rootAutoPanRafRef.current = null
      }
      return
    }
    rootDragClientRef.current = { x: info.clientX, y: info.clientY }
    if (info.dx !== 0 || info.dy !== 0) setRootDragOffset({ dx: info.dx, dy: info.dy })

    if (rootAutoPanRafRef.current) return // already running
    const EDGE_ZONE = 80
    const MAX_SPEED = 10
    function autoPanLoop() {
      const client = rootDragClientRef.current
      if (!client) { rootAutoPanRafRef.current = null; return }
      const vw = window.innerWidth
      const vh = window.innerHeight
      let panDx = 0, panDy = 0
      if (client.x < EDGE_ZONE) panDx = -MAX_SPEED * (1 - client.x / EDGE_ZONE)
      else if (client.x > vw - EDGE_ZONE) panDx = MAX_SPEED * (1 - (vw - client.x) / EDGE_ZONE)
      if (client.y < EDGE_ZONE) panDy = -MAX_SPEED * (1 - client.y / EDGE_ZONE)
      else if (client.y > vh - EDGE_ZONE) panDy = MAX_SPEED * (1 - (vh - client.y) / EDGE_ZONE)
      if (panDx !== 0 || panDy !== 0) {
        const z = zoomCurrentRef.current
        const root = useMindmapStore.getState().activeMindmap?.nodes.find(n => n.depth === 0)
        if (root) {
          useMindmapStore.getState().updateNode(root.id, {
            x: root.x - panDx / z,
            y: root.y - panDy / z,
            manuallyPositioned: true,
          })
        }
      }
      rootAutoPanRafRef.current = requestAnimationFrame(autoPanLoop)
    }
    rootAutoPanRafRef.current = requestAnimationFrame(autoPanLoop)
  }, [])

  // Read selection through a ref so handleSelect stays stable and memoized Nodes skip re-rendering on select
  const selectedRef = useRef(selectedNodeIds)
  selectedRef.current = selectedNodeIds
  const handleSelect = useCallback((id: string, multi: boolean) => {
    if (multi) {
      const cur = selectedRef.current
      const next = cur.includes(id) ? cur.filter(n => n !== id) : [...cur, id]
      setSelectedNodeIds(next)
      onNodeSelect(next.length === 1 ? next[0] : null)
    } else {
      setSelectedNodeIds([id])
      onNodeSelect(id)
    }
  }, [setSelectedNodeIds, onNodeSelect])

  const handleDoubleClick = useCallback((n: { id: string }) => { setSelectedNodeIds([n.id]); onNodeSelect(n.id) }, [setSelectedNodeIds, onNodeSelect])
  // The root glow must use the colours the topics are actually PAINTED with, which is
  // computeBranchColors - the same map the boxes and edges read. Using the raw stored
  // n.color made the glow show the palette a map was born with after a recolour.
  const l1Colors = useMemo(() => (activeMindmap?.nodes ?? []).filter(n => n.depth === 1).map(n => paletteColors.get(n.id) ?? n.color), [activeMindmap?.nodes, paletteColors])

  if (!activeMindmap) {
    return <div style={{ position: 'absolute', inset: 0, background: canvasBg }} />
  }

  return (
    <>
    <div className="diagram-canvas-root" style={{ position: 'absolute', inset: 0, overflow: 'hidden', background: canvasBg, cursor: 'default' }}>
      <svg ref={svgRef} width="100%" height="100%"
        onPointerDown={handleBgPointerDown}
        // A click anywhere else on the map ends typing and keeps the text: the pan and
        // drag handlers cancel the press, so the browser would never move focus by itself
        onPointerDownCapture={e => {
          const el = document.activeElement
          if (el instanceof HTMLInputElement && el.closest('foreignObject') && el !== e.target) el.blur()
        }}
        onPointerMove={handleBgPointerMove}
        onPointerUp={handleBgPointerUp}
        onPointerCancel={handleBgPointerUp}
        // Right button pans the map, so its browser menu never pops up over the canvas
        onContextMenu={e => e.preventDefault()}
        style={{ userSelect: 'none', touchAction: 'none' }}
      >
        <defs>
          {/* Box gloss - defined once per render (root/L1/L2 boxes reference it, see Node.tsx) */}
          <linearGradient id={GLOSS_LINEAR_ID} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
            {GLOSS_STOPS.map((s, i) => <stop key={i} offset={s.offset} stopColor="#ffffff" stopOpacity={s.opacity} />)}
          </linearGradient>
          <radialGradient id={GLOSS_RADIAL_ID} cx={GLOSS_RADIAL_CX} cy={GLOSS_RADIAL_CY} r={GLOSS_RADIAL_R} gradientUnits="objectBoundingBox">
            {GLOSS_STOPS.map((s, i) => <stop key={i} offset={s.offset} stopColor="#ffffff" stopOpacity={s.opacity} />)}
          </radialGradient>
          {/* Neon halo filters - one per distinct circle diameter, dark themes only */}
          {neonFilters.length > 0 && (
            <>
              {neonFilters.map(f => (
                <filter key={f.id} id={f.id} x="-75%" y="-75%" width="250%" height="250%"
                  colorInterpolationFilters="sRGB">
                  <feGaussianBlur in="SourceGraphic" stdDeviation={f.halo} result="wide" />
                  <feComponentTransfer in="wide" result="halo">
                    <feFuncA type="linear" slope={NEON_HALO_OPACITY} />
                  </feComponentTransfer>
                  <feGaussianBlur in="SourceGraphic" stdDeviation={f.core} result="tight" />
                  <feComponentTransfer in="tight" result="core">
                    <feFuncA type="linear" slope={NEON_CORE_OPACITY} />
                  </feComponentTransfer>
                  <feMerge>
                    <feMergeNode in="halo" />
                    <feMergeNode in="core" />
                  </feMerge>
                </filter>
              ))}
              <filter id={NEON_TEXT_FILTER} x="-60%" y="-60%" width="220%" height="220%"
                colorInterpolationFilters="sRGB">
                <feGaussianBlur stdDeviation={NEON_TEXT_BLUR} />
              </filter>
            </>
          )}
        </defs>
        <g ref={gRef}>
          {meshFiller && meshFiller.cells.length > 0 && (
            <g style={{ pointerEvents: 'none' }}>
              {meshFiller.cells.map((c, i) => (
                <polygon key={`fill-${i}`} points={hexPoints(c.x, c.y, meshFiller.r)}
                  fill={isDarkBg(canvasBg) ? 'rgba(255,255,255,0.045)' : 'rgba(15,23,42,0.035)'}
                  stroke={canvasBg} strokeWidth={MESH_WALL_WIDTH} strokeLinejoin="round" />
              ))}
            </g>
          )}
          <EdgeLayer nodes={visibleNodes} lineStyle={lineStyle} diagramType={diagramType} paletteColors={paletteColors} />
          {visibleNodes.map(node => (
            <Node
              key={node.id}
              node={node}
              isSelected={selSet.has(node.id)}
              soloSelected={selectedNodeIds.length === 1 && selectedNodeIds[0] === node.id}
              onSelect={handleSelect}
              onDragEnd={handleDragEnd}
              onDragMove={handleDragMove}
              onRootDragOffset={handleRootDragOffset}
              onDoubleClick={handleDoubleClick}
              svgRef={svgRef}
              readOnly={readOnly}
              noInteract={noInteract}
              l1Colors={node.depth === 0 ? l1Colors : undefined}
              paletteColor={paletteColors.get(node.id) ?? null}
              rootCenter={rootCenter}
              childCount={counts.childCounts.get(node.id) ?? 0}
              descendantCount={counts.descendantCounts.get(node.id) ?? 0}
              cellRadius={cellRadii?.get(node.id)}
              nodeCount={activeMindmap.nodes.length}
            />
          ))}
          <FloatItems toCanvas={screenToCanvas} readOnly={readOnly || noInteract} nodes={visibleNodes} />
          {meshDoors && meshDoors.length > 0 && (
            <g style={{ pointerEvents: 'none' }}>
              {meshDoors.map(d => <polyline key={`door-${d.id}`} points={d.door} fill="none" stroke={d.color} strokeWidth={5} strokeLinecap="butt" />)}
            </g>
          )}
          {meshGroups && meshGroups.length > 0 && (
            <g style={{ pointerEvents: 'none' }}>
              {/* Deeper groups first, topics last, so the thick topic line stays on top */}
              {[...meshGroups].sort((a, b) => b.depth - a.depth).map(g => (
                <path key={`group-${g.parentId}`} d={g.d} fill="none" stroke={g.color}
                  strokeWidth={g.depth <= 1 ? 7 : 3.5} strokeLinecap="round" strokeLinejoin="round" />
              ))}
            </g>
          )}
          {/* Rubber-band selection box */}
          {selBox && selBox.w > 4 && (
            <rect
              x={selBox.x} y={selBox.y}
              width={selBox.w} height={selBox.h}
              fill="rgba(59,130,246,0.06)"
              stroke="rgba(59,130,246,0.55)"
              strokeWidth={1 / zoom}
              rx={2 / zoom}
              style={{ pointerEvents: 'none' }}
            />
          )}
        </g>
      </svg>

      {/* Import overlay */}
      {isImporting && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 200,
          background: 'rgba(10,12,28,0.82)',
          backdropFilter: 'blur(6px)',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          gap: 18,
          animation: 'importFadeIn 0.22s ease',
        }}>
          <style>{`
            @keyframes importFadeIn { from { opacity: 0 } to { opacity: 1 } }
            @keyframes importPulse {
              0%,100% { transform: scale(1); opacity: 0.7; }
              50% { transform: scale(1.18); opacity: 1; }
            }
            @keyframes importOrbit {
              from { transform: rotate(0deg) translateX(38px) rotate(0deg); }
              to   { transform: rotate(360deg) translateX(38px) rotate(-360deg); }
            }
          `}</style>
          {/* Glowing blobs */}
          <div style={{ position: 'relative', width: 90, height: 90 }}>
            {['#22c55e','#3b82f6','#8b5cf6','#f59e0b','#ec4899','#06b6d4'].map((c, i) => (
              <div key={i} style={{
                position: 'absolute', top: '50%', left: '50%',
                width: 10, height: 10, borderRadius: '50%',
                background: c,
                boxShadow: `0 0 12px 4px ${c}99`,
                animation: `importOrbit ${1.4 + i * 0.22}s linear infinite`,
                animationDelay: `${i * -0.22}s`,
                marginTop: -5, marginLeft: -5,
              }} />
            ))}
            <div style={{
              position: 'absolute', top: '50%', left: '50%',
              width: 28, height: 28, borderRadius: '50%',
              background: 'radial-gradient(circle, #22c55e88, #3b82f644)',
              boxShadow: '0 0 28px 8px #22c55e55',
              transform: 'translate(-50%,-50%)',
              animation: 'importPulse 1s ease-in-out infinite',
            }} />
          </div>
          <span style={{
            color: '#e2e8f0', fontFamily: 'Inter, system-ui, sans-serif',
            fontSize: 13, fontWeight: 600, letterSpacing: '0.08em',
            textTransform: 'uppercase',
          }}>Loading diagram…</span>
        </div>
      )}

      {/* Zoom badge — always visible in bottom-left, highlights when actively zooming */}
      <div ref={zoomBadgeRef} style={{
        position: 'fixed', bottom: 18, left: 18,
        background: showZoomHud ? 'rgba(15,20,40,0.88)' : 'rgba(15,20,40,0.45)',
        backdropFilter: 'blur(8px)',
        color: showZoomHud ? '#fff' : 'rgba(255,255,255,0.55)',
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: 12, fontWeight: 600, letterSpacing: '0.05em',
        padding: '4px 10px', borderRadius: 8,
        pointerEvents: 'none', zIndex: 9999,
        transition: 'background 0.2s, color 0.2s',
        whiteSpace: 'nowrap',
        userSelect: 'none',
      }}>
        {`${Math.round(zoom * 100)}%`}
      </div>

      {/* Root drag HUD */}
      {rootDragOffset && (() => {
        const root = activeMindmap?.nodes.find(n => n.depth === 0)
        const l1 = activeMindmap?.nodes.find(n => n.depth === 1)
        if (!root || !l1) return null
        const trunkLen = Math.max(0, Math.round((l1.x - 60) - (root.x + root.width)))
        return (
          <div style={{
            position: 'fixed', top: 'calc(env(safe-area-inset-top) + 16px)', left: '50%', transform: 'translateX(-50%)',
            background: 'rgba(15,20,40,0.78)', backdropFilter: 'blur(10px)',
            color: '#fff', fontFamily: 'Inter, system-ui, sans-serif',
            fontSize: 13, fontWeight: 700, letterSpacing: '0.04em',
            padding: '6px 18px', borderRadius: 24,
            pointerEvents: 'none', zIndex: 9999, whiteSpace: 'nowrap',
          }}>
            ↔ {trunkLen}px
          </div>
        )
      })()}

    </div>
    {/* Outside the canvas root so their icons never count as canvas svgs */}
    {!readOnly && !noInteract && <AddMenu toCanvas={screenToCanvas} rightInset={rightInset} />}
    {!readOnly && !noInteract && window.innerWidth >= 760 && <TopToolbar toCanvas={screenToCanvas} rightInset={rightInset} />}
    </>
  )
}
