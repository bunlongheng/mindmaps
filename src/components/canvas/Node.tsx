import { useRef, useState, useCallback, useEffect, useLayoutEffect, memo } from 'react'
import type { MindmapNode } from '../../types'
import { useMindmapStore } from '../../store/mindmapStore'
import { NodeIcon, getLucideIcon } from './NodeIcon'
import { wrapText, initialFontSize, nodeInitial, radialLabelFor, LABEL_FONT, RADIAL_ROOT_FONT } from '../../lib/layout/graph'
import { rootPillWidth, rootPillFontSize, rootIsPill, rootCircleDiameter, rootDrawnWidth } from '../../lib/rootPill'
import { getTheme } from '../../lib/themes'
import { LABEL_TEXT, timelineSubFill, timelineSubText,
  hexToRgb, darken, depthFill, isDarkBg, lighten, neonFilterId, neonRootColor, nodeFillOpacity, nodeStrokeWidth,
  NEON_ROOT_GRADIENT, NEON_ROOT_LIGHTEN, NEON_TEXT, NEON_TEXT_FILTER,
  NEON_TEXT_MUTED, NEON_TEXT_MUTED_OPACITY,
} from '../../lib/color'
import { shapeRx } from '../../lib/nodeShape'
import { measureTitleWidth } from '../../lib/layout/fishbone'
import { nodeMetrics, ICON_GAP } from '../../lib/nodeMetrics'
import { parseLinkedTitle, sliceSegments, lineRanges, type LinkSegment } from '../../lib/links'
import { GLOSS_LINEAR_ID, GLOSS_RADIAL_ID, glossApplies, glossOpacity } from '../../lib/gloss'
import { hexCellLayout, hexPoints, hexFontSize, hexFill, hexTextColor, meshWallColor } from '../../lib/hex'

interface NodeProps {
  node: MindmapNode
  isSelected: boolean
  // Only the lone selected node gets the + / hide-children controls, like Xmind
  soloSelected?: boolean
  onSelect: (id: string, multi: boolean) => void
  onDragEnd: (id: string, dx: number, dy: number) => void
  onDoubleClick: (node: MindmapNode) => void
  onDragMove?: (id: string, cx: number, cy: number) => void
  onRootDragOffset?: (offset: { dx: number; dy: number; clientX: number; clientY: number } | null) => void
  svgRef: React.RefObject<SVGSVGElement>
  readOnly?: boolean
  noInteract?: boolean
  l1Colors?: string[]
  paletteColor?: string | null  // 12-colour-wheel colour, precomputed once by DiagramCanvas (was an O(n) l1PaletteColor walk per node per render)
  childCount?: number       // direct children, precomputed once by DiagramCanvas (was an O(n) per-node selector)
  descendantCount?: number  // total subtree size, precomputed once (was an O(n^2) per-node selector)
  cellRadius?: number       // honeycomb: the radius this cell is drawn with, resolved once by DiagramCanvas
  nodeCount?: number        // total nodes in the map, used to gate decorative animations on large maps
  rootCenter?: { x: number; y: number } | null  // the radial mind map measures "outward" from here; precomputed once by DiagramCanvas
}

// Decorative SMIL animations (fireflies, SiriWave) burn CPU/GPU at idle, so skip them
// on large maps and for reduced-motion users.
const DECOR_MAX_NODES = 60
const prefersReducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
  : false

// Boost saturation so the palette reads brighter / more vivid (keeps hue + ~lightness).
function vivify(hex: string, sat = 1.35, light = 1.04): string {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return hex
  const r = parseInt(clean.slice(0, 2), 16) / 255
  const g = parseInt(clean.slice(2, 4), 16) / 255
  const b = parseInt(clean.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  let h = 0, s = 0
  const d = max - min
  if (d) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    h /= 6
  }
  s = Math.min(1, s * sat)
  const l2 = Math.min(0.94, l * light)
  const q = l2 < 0.5 ? l2 * (1 + s) : l2 + s - l2 * s
  const p = 2 * l2 - q
  const hue = (t: number) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1/6) return p + (q - p) * 6 * t; if (t < 1/2) return q; if (t < 2/3) return p + (q - p) * (2/3 - t) * 6; return p }
  const toHex = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0')
  return s === 0 ? hex : `#${toHex(hue(h + 1/3))}${toHex(hue(h))}${toHex(hue(h - 1/3))}`
}

/** Open a node's hyperlink in a new tab, adding https:// if no protocol given */
function openNodeUrl(url: string) {
  const href = /^https?:\/\//i.test(url) ? url : `https://${url}`
  window.open(href, '_blank', 'noopener,noreferrer')
}

/**
 * Draw parsed title runs as <tspan>s, linked runs wrapped in an SVG <a>. A plain click
 * on a link behaves like clicking the node (select, drag, double-click to edit), so a
 * node whose whole title is a link stays editable. Cmd/Ctrl-click (or middle-click)
 * opens the link. A link label split across 2 wrapped lines draws as one anchor per line.
 */
function renderRuns(segments: LinkSegment[], keyPrefix: string) {
  return segments.map((seg, i) => seg.url ? (
    <a
      key={`${keyPrefix}-${i}`}
      href={seg.url}
      target="_blank"
      rel="noopener noreferrer"
      style={{ pointerEvents: 'auto', cursor: 'pointer' }}
      onClick={e => {
        if (e.metaKey || e.ctrlKey || e.button === 1) { e.stopPropagation(); return }
        e.preventDefault()  // plain click: let the node handle it, do not navigate
      }}
      onAuxClick={e => { if (e.button === 1) e.stopPropagation() }}
    >
      <tspan style={{ textDecoration: 'underline' }}>{seg.text}</tspan>
    </a>
  ) : (
    <tspan key={`${keyPrefix}-${i}`}>{seg.text}</tspan>
  ))
}

/** Returns true if the color is light enough that black text is readable */
function isLight(hex: string): boolean {
  if (!hex.startsWith('#')) return true
  const [r,g,b] = hexToRgb(hex)
  // Perceived luminance (WCAG formula). The cutoff is 130, not 140: mid-luminance
  // fills like the palette's orange (136.8) read at 2.8:1 under white text but
  // 5.9:1 under dark, so 130 is where dark text starts winning.
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 130
}

// Every node reads root-only settings on each store change; cache the root per node list
// so a select on a 400-node map is 1 lookup, not 1200 scans of the whole list.
const rootCache = new WeakMap<MindmapNode[], MindmapNode | null>()
function rootOf(nodes: MindmapNode[] | undefined): MindmapNode | null {
  if (!nodes) return null
  let r = rootCache.get(nodes)
  if (r === undefined) { r = nodes.find(n => n.parentId === null) ?? null; rootCache.set(nodes, r) }
  return r
}

function NodeImpl({ node, isSelected, soloSelected = false, onSelect, onDragEnd, onDoubleClick, onDragMove, onRootDragOffset, svgRef, readOnly, noInteract = false, l1Colors = [], paletteColor = null, childCount = 0, descendantCount = 0, nodeCount = 0, rootCenter = null, cellRadius }: NodeProps) {
  const isRoot = node.depth === 0
  const isL2Plus = node.depth >= 2
  // Brighter/more-vivid version of the node colour, used for all coloured fills.
  // L1 and descendants take their colour from the 12-colour wheel by L1 order;
  // fall back to the node's own (vivified) colour if there's no L1 ancestor.
  const paletteBase = isRoot ? null : paletteColor
  const col = paletteBase ?? (node.color.startsWith('#') ? vivify(node.color) : node.color)
  const showDecor = nodeCount <= DECOR_MAX_NODES && !prefersReducedMotion
  // Soft corners by default, so every topic matches the curvy root
  const rx = isRoot ? 4 : Math.min(10, node.height / 2)
  // A node added by Tab or Enter mounts already open for typing, so no key press can slip in first
  const [editing, setEditing] = useState(() => !readOnly && useMindmapStore.getState().editRequest?.id === node.id)
  const [draft, setDraft] = useState(() => editing ? node.title : '')
  const inputRef = useRef<HTMLInputElement>(null)
  const resizePreview = useMindmapStore(s => s.resizePreview)
  const diagramType = useMindmapStore(s => s.diagramType)
  const themeId = useMindmapStore(s => s.themeId)
  const showChildCount = useMindmapStore(s => s.showChildCount)
  const mapGloss = useMindmapStore(s => rootOf(s.activeMindmap?.nodes)?.gloss === true)
  const combSize = useMindmapStore(s => rootOf(s.activeMindmap?.nodes)?.combSize ?? 'outward')
  const combStyle = useMindmapStore(s => rootOf(s.activeMindmap?.nodes)?.combStyle ?? 'mesh')
  // On a dark canvas the radial mind map is painted as a living circuit: every circle
  // is a glowing orb, the root a violet-to-blue one, and the labels are white or light
  // grey. Only paint changes - sizes, positions and hit areas are identical. Light
  // themes read none of this and keep today's subtle look.
  const neon = diagramType === 'graph' && isDarkBg(getTheme(themeId).canvasBg)
  const canDrag = (isRoot && diagramType !== 'graph') || diagramType === 'logic-chart'
  // Root shape: a circle only in graph mode (or on an explicit per-node shape),
  // a pill everywhere else - see src/lib/rootPill rootIsPill.
  const isRootPill = isRoot && rootIsPill(node, diagramType)
  const isFishbone = diagramType === 'fishbone'
  // The Graph type draws a radial constellation (src/lib/layout/graph): every
  // node is a circle sized by the weight of its own subtree, with the label drawn
  // OUTSIDE the circle - under it at depth 1, beside it at depth 2, and only on
  // selection for the dots at depth 3 and deeper. An explicit per-node shape opts a
  // node out of the scheme and keeps its own box, as it does in every other type.
  const isRadial = diagramType === 'graph' && !isRoot && !node.shape
  const isRadialDot = isRadial && node.depth >= 3
  // Honeycomb: every node (root included) is a pointy-top hexagon; node.shape is
  // ignored for this type (src/lib/hex has the shared geometry both this canvas and
  // the server renderer draw from).
  const isHex = diagramType === 'honeycomb'
  const isMesh = isHex && combStyle === 'mesh'
  // An explicit per-node shape overrides the diagram's own default geometry
  // (fishbone parallelogram, mindmap L2 box). Absence keeps today's look.
  const nodeShape = isRoot ? undefined : node.shape
  const drawCircle = !isHex && nodeShape === 'circle'
  const isFishboneNode = isFishbone && node.depth >= 1
  // Fishbone: detect if node is above or below the spine (Y=400) for parallelogram direction
  const fishboneAbove = isFishboneNode ? (node.y + node.height / 2) < 400 : false
  // Timeline boxes are softer-cornered than the 3px house default, matching Xmind.
  const effectiveRx = isRoot ? rx
    : nodeShape ? shapeRx(nodeShape, node.height, rx)
    : isFishboneNode ? 0
    : diagramType === 'timeline' ? 6 : rx
  const previewW = (!isRoot && resizePreview?.depth === node.depth) ? resizePreview.width : null

  // Styling per depth
  let bg: string, textColor: string, strokeColor: string, strokeW: number

  if (isHex) {
    // Honeycomb: one shared depth ladder (src/lib/hex) for every depth including
    // the root, so the canvas and the server renderer never drift.
    bg = hexFill(col, node.depth)
    textColor = hexTextColor(node.depth)
    // A mesh has no lines: the only stroke is a thin wall between touching cells, in
    // the same darkened branch colour the island's outline uses (meshWallColor), so a
    // shared wall reads as the border it is. A web outlines each cell in its own darker hue.
    strokeColor = isMesh ? meshWallColor(col, node.depth) : isRoot ? '#1a1d2e' : darken(col, 0.25)
    strokeW = isMesh ? 3 : isRoot ? 4 : 2
  } else if (isRoot) {
    bg = '#1a1d2e'
    textColor = '#ffffff'
    strokeColor = '#1a1d2e'
    strokeW = 5
  } else if (isL2Plus) {
    // One shared depth ladder (src/lib/color depthFill) so the canvas and the
    // server renderer that draws the home-grid card previews never drift. The
    // timeline is the exception: its sub-nodes are pale chips (timelineSubFill)
    // so the L1 boxes on the spine stay the layer that reads first.
    const timelineSub = diagramType === 'timeline' && col.startsWith('#')
    bg = col.startsWith('#')
      ? (timelineSub ? timelineSubFill(col) : depthFill(col, node.depth))
      : '#f8fafc'
    // Timeline chips carry no border and write in a deep shade of their own branch
    // colour (Xmind); every other box keeps the black label LABEL_TEXT gives it.
    textColor = timelineSub ? timelineSubText(col) : LABEL_TEXT
    // Every box below the root carries its branch colour in the border, the timeline's
    // pale chips included - the fill is the wash, the border is what names the branch.
    strokeColor = col
    // One shared border ladder (src/lib/color nodeStrokeWidth): 4px at L1 stepping
    // down to 1px at L4 and deeper, so the outline reads the layer like the fill does.
    strokeW = nodeStrokeWidth(node.depth)
  } else {
    // L1 all other diagrams: solid color fill, darker border so white badge is framed
    bg = col
    textColor = LABEL_TEXT
    strokeColor = col.startsWith('#') ? darken(col, 0.25) : col
    strokeW = nodeStrokeWidth(node.depth)
  }


  // Neon: the glyph inside an orb is white whatever colour the orb is, and the root
  // orb is a radial gradient (its own colour lightened at the centre) with a rim to
  // match. Only the paint moves - the geometry above is untouched.
  const rootNeon = neon && isRoot ? neonRootColor(node.color) : null
  if (neon && (isRoot || isRadial)) textColor = NEON_TEXT
  if (rootNeon) strokeColor = lighten(rootNeon, 0.4)

  // Gloss is opt-in per map (Settings > Display, stored on the root node). When on,
  // root, L1 and L2 boxes carry a soft top-of-box gloss; L3+ are already pale, so
  // it would be lost. Dark-background boxes get the stronger gradient stops (via
  // glossOpacity), light-background ones the softer scaled-down version. Read from
  // the base fill, so a neon orb keeps the strong stops its dark canvas calls for.
  const showGloss = mapGloss && glossApplies(node.depth)
  const glossFillOpacity = glossOpacity(isLight(bg))

  // A dot is 5-8px across, so the 2px L2+ ring would swallow it whole.
  if (isRadialDot) strokeW = 1

  // Node-level overrides from panel
  if (node.borderColor) { strokeColor = node.borderColor; strokeW = Math.max(strokeW, node.borderWidth ?? 1.5) }

  // Depth-based font size + padding from the one shared box table (src/lib/nodeMetrics),
  // so the canvas, the server renderer and every layout agree on what a node holds.
  const metric = nodeMetrics(node.depth)
  // The mind map root is a centre circle, not a pill, so it takes its own size.
  const baseFontSize = node.fontSize
    ?? (isRoot && diagramType === 'graph' ? RADIAL_ROOT_FONT : metric.fontSize)
  const padX = metric.padX
  // Root pill grows to fit the title up to a max width; past that the font shrinks
  // so long titles never overflow. Shared with the layout (src/lib/rootPill) so
  // the trunk meets the pill's edge instead of starting inside it.
  const fontSize = isRootPill ? rootPillFontSize(node.title, baseFontSize) : baseFontSize
  const fontWeight = node.bold ? '700' : (isRoot ? '500' : node.depth === 1 ? '500' : node.depth === 2 ? '600' : '400')

  // Depth-based bg opacity only (text, border and badge stay fully opaque) - one
  // shared ladder with the server renderer (src/lib/color nodeFillOpacity).
  const bgOpacity = nodeFillOpacity(node.depth)
  // L1 nodes get a diagonal gradient fill (lighter top-left -> base -> darker bottom-right).
  const nodeFill = bg
  const fontStyle = node.italic ? 'italic' : 'normal'
  // Text alignment — default left for non-root nodes
  const align = isRoot ? 'center' : node.depth === 1 ? (node.textAlign ?? 'left') : 'left'
  const textAnchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle'

  const [isDragging, setIsDragging] = useState(false)
  const dragStart = useRef<{ x: number; y: number; nodeX: number; nodeY: number; manual?: boolean; allSnap?: { id: string; x: number; y: number }[] } | null>(null)
  // Logic chart: a topic pulled back past its parent, or onto another topic, is shown red
  // and goes back on drop. The ref is what the drop reads; the state only paints the red.
  const [blocked, setBlocked] = useState(false)
  const blockedRef = useRef(false)
  const didDrag = useRef(false)

  function getSVGPoint(e: React.PointerEvent) {
    const svg = svgRef.current
    if (!svg) return null
    const pt = svg.createSVGPoint()
    pt.x = e.clientX; pt.y = e.clientY
    return pt.matrixTransform(svg.getScreenCTM()!.inverse())
  }

  function startEdit() {
    setDraft(node.title)
    setEditing(true)
    setTimeout(() => { inputRef.current?.select() }, 0)
  }

  // The root's new title plus the size it draws at, shared by the commit and the live preview
  function rootUpdates(val: string): Partial<MindmapNode> {
    const updates: Partial<MindmapNode> = { title: val }
    if (rootIsPill(node, diagramType)) {
      // pill: auto width, fixed height
      updates.width = rootPillWidth(val, baseFontSize)
      updates.height = nodeMetrics(0).height
    } else {
      // circle: equal width and height, grown to fit the title
      const diameter = rootCircleDiameter(val, baseFontSize)
      updates.width = diameter
      updates.height = diameter
    }
    return updates
  }

  // Tab, Enter, F2 or a typed letter asked for this node to open for typing
  const caretAtEnd = useRef(false)
  useEffect(() => {
    if (readOnly) return
    const check = () => {
      const st = useMindmapStore.getState()
      if (st.editRequest?.id !== node.id) return
      const seed = st.editRequest.seed
      st.setEditRequest(null)
      setDraft(seed ?? st.activeMindmap?.nodes.find(n => n.id === node.id)?.title ?? '')
      caretAtEnd.current = !!seed
      setEditing(true)
    }
    check()
    return useMindmapStore.subscribe(check)
  }, [node.id, readOnly])
  // Focus as soon as the field is on screen: a seeded title keeps the caret after the typed letter
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!editing || !el) return
    el.focus()
    if (caretAtEnd.current) el.setSelectionRange(el.value.length, el.value.length); else el.select()
    caretAtEnd.current = false
    // A press anywhere else on the page ends typing and keeps the text. Map, panels and
    // toolbars cancel their presses (pan, drag), so the browser would not move focus itself.
    const away = (e: PointerEvent) => { if (e.target !== el) el.blur() }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [editing])

  function commitEdit() {
    setEditing(false)
    const st = useMindmapStore.getState()
    const val = draft.trim()
    // Compare with the saved title: the root on screen already shows the live draft
    const saved = st.activeMindmap?.nodes.find(n => n.id === node.id)?.title
    if (!val || val === saved) { if (isRoot) st.setRootDraft(null); return }
    st.updateNode(node.id, isRoot ? rootUpdates(val) : { title: val })
    // Drop the live preview only once the real layout is in, so the branches never jump back
    if (isRoot) setTimeout(() => { st.rerunLayout(); st.setRootDraft(null) }, 0)
  }

  function onPointerDown(e: React.PointerEvent) {
    // Right button pans the map from anywhere, a node included
    if (editing || readOnly || e.button === 2) return
    // Touch: don't stop propagation — let canvas handle pan/pinch
    if (e.pointerType === 'mouse') e.stopPropagation()
    didDrag.current = false
    onSelect(node.id, e.metaKey || e.ctrlKey || e.shiftKey)
    if (!canDrag) return
    if (e.pointerType !== 'mouse') return // touch = pinch/pan, not drag
    const pt = getSVGPoint(e)
    if (!pt) return
    dragStart.current = { x: pt.x, y: pt.y, nodeX: node.x, nodeY: node.y, manual: node.manuallyPositioned }
    ;(e.target as Element).setPointerCapture(e.pointerId)
    if (isRoot) onRootDragOffset?.({ dx: 0, dy: 0, clientX: e.clientX, clientY: e.clientY })
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!dragStart.current) return
    e.stopPropagation()
    const pt = getSVGPoint(e)
    if (!pt) return
    const dx = pt.x - dragStart.current.x
    const dy = pt.y - dragStart.current.y
    // A click wobbles a pixel or two; only a real drag may move (and re-render) the map
    if (!didDrag.current) {
      if (Math.abs(dx) <= 3 && Math.abs(dy) <= 3) return
      didDrag.current = true
    }
    let newX = dragStart.current.nodeX + dx
    if (isRoot) {
      const l1 = useMindmapStore.getState().activeMindmap?.nodes.find(n => n.depth === 1)
      if (l1) {
        const barX = l1.x - 60
        const minX = barX - 500 - node.width  // trunk = 500px
        const maxX = barX - node.width          // trunk = 0px
        newX = Math.max(minX, Math.min(maxX, newX))
      }
    }
    const newY = isRoot ? node.y : dragStart.current.nodeY + dy
    if (diagramType === 'logic-chart' && !isRoot) {
      const all = useMindmapStore.getState().activeMindmap?.nodes ?? []
      const parent = all.find(n => n.id === node.parentId)
      // Its own branch moves with it, and siblings mean a reorder (the drop sorts those
      // out), so only other topics count as covered
      const own = new Set([node.id])
      for (let grew = true; grew;) {
        grew = false
        for (const n of all) if (n.parentId && own.has(n.parentId) && !own.has(n.id)) { own.add(n.id); grew = true }
      }
      const covers = all.some(n => !own.has(n.id) && n.parentId !== node.parentId
        && newX < n.x + n.width + 4 && newX + node.width + 4 > n.x
        && newY < n.y + n.height + 4 && newY + node.height + 4 > n.y)
      const block = (!!parent && newX < parent.x + parent.width) || covers
      if (block !== blockedRef.current) { blockedRef.current = block; setBlocked(block) }
    }
    useMindmapStore.getState().updateNode(node.id, { x: newX, y: newY, manuallyPositioned: true })
    if (isRoot) onRootDragOffset?.({ dx: Math.round(dx), dy: Math.round(dy), clientX: e.clientX, clientY: e.clientY })
    onDragMove?.(node.id, newX + node.width / 2, newY + node.height / 2)
  }

  function onPointerUp(_e: React.PointerEvent) {
    if (!dragStart.current) return
    const start = dragStart.current
    dragStart.current = null
    if (isRoot) onRootDragOffset?.(null)
    if (blockedRef.current) {
      blockedRef.current = false
      setBlocked(false)
      useMindmapStore.getState().updateNode(node.id, { x: start.nodeX, y: start.nodeY, manuallyPositioned: start.manual })
      return
    }
    if (didDrag.current) onDragEnd(node.id, 0, 0)
  }

  function handleDoubleClick(e: React.MouseEvent) {
    if (readOnly) return
    e.stopPropagation()
    if (!didDrag.current) startEdit()
    else onDoubleClick(node)
  }

  const resolvedEmoji = (isRoot && !isHex) ? undefined : node.emoji
  const hasEmoji = !!resolvedEmoji
  const resolvedIcon = isRoot ? undefined : (!hasEmoji ? node.icon : undefined)
  const hasIcon = !!resolvedIcon && !!getLucideIcon(resolvedIcon)
  // Root pill: always auto-size from title so it never relies on stale stored width.
  // The root pill sizes to its text, so while typing it sizes to the draft
  const autoPillW = isRootPill ? rootDrawnWidth(editing ? { ...node, title: draft } : node, diagramType) : null
  // Circles draw in a square box: force width = height so it's always round
  const circleW = (isRadial || drawCircle) ? Math.max(node.width, node.height) : null
  // While typing, a box node grows with the draft so the text never spills past its edge.
  // Measured, not guessed per character, so wide letters (W, M) never spill past the box
  const draftW = editing ? Math.min(1100, Math.ceil(measureTitleWidth(draft, fontSize, String(fontWeight)))) : 0
  const editGrowW = editing && circleW === null
    ? draftW + ((hasEmoji || hasIcon) && !isRadial && !drawCircle ? node.height + 4 : padX) + padX
    : 0
  const displayW = previewW ?? (autoPillW ?? circleW ?? Math.max(node.width, editGrowW))
  // The title is stored raw (markdown and all); everything drawn and measured uses
  // the display text, so a box never sizes to characters nobody sees.
  const parsedTitle = parseLinkedTitle(node.title)
  const countSuffix = (showChildCount && node.depth >= 1 && childCount > 0) ? ` (${childCount})` : ''
  const label = parsedTitle.text + countSuffix
  const plainLabel = parsedTitle.text
  const labelSegments: LinkSegment[] = countSuffix
    ? [...parsedTitle.segments, { text: countSuffix }]
    : parsedTitle.segments
  const hasLinks = labelSegments.some(s => !!s.url)
  // All coordinates are relative to (node.x, node.y)
  // Circle-shaped nodes draw in a square box; the layout already sizes them square,
  // this Math.max is only a guard so a stale stored box can never clip the circle.
  const boxH = (isRadial || drawCircle) ? Math.max(displayW, node.height) : node.height
  const cx = displayW / 2
  const cy = boxH / 2
  // Honeycomb cell radius, hoisted so the cell and its selection ring share one value.
  const hexR = isHex ? (cellRadius ?? hexCellLayout(node, combSize).r) : 0
  const r = displayW / 2

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    setIsDragging(true)
    onPointerDown(e)
  }, [onPointerDown])

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    setIsDragging(false)
    onPointerUp(e)
  }, [onPointerUp])

  // Resize handle drag
  const resizeStart = useRef<{ startX: number; startW: number } | null>(null)
  function onResizePointerDown(e: React.PointerEvent) {
    e.stopPropagation()
    const pt = getSVGPoint(e)
    if (!pt) return
    resizeStart.current = { startX: pt.x, startW: node.width }
    useMindmapStore.getState().setResizePreview({ depth: node.depth, width: node.width })
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  }
  function onResizePointerMove(e: React.PointerEvent) {
    if (!resizeStart.current) return
    e.stopPropagation()
    const pt = getSVGPoint(e)
    if (!pt) return
    const newW = Math.max(100, Math.min(500, resizeStart.current.startW + (pt.x - resizeStart.current.startX)))
    useMindmapStore.getState().setResizePreview({ depth: node.depth, width: newW })
  }
  function onResizePointerUp(e: React.PointerEvent) {
    e.stopPropagation()
    const preview = useMindmapStore.getState().resizePreview
    if (resizeStart.current && preview) {
      useMindmapStore.getState().resizeNodeDepth(node.depth, preview.width)
    }
    resizeStart.current = null
    useMindmapStore.getState().setResizePreview(null)
  }

  const clipId = `clip-${node.id}`
  // Soft coloured glow under a mind map circle - the reference look's "alive" cue.
  // Only the root and the two labelled rings carry it; the dots are too small to
  // show a blur and one filter per dot would be pure cost.
  const glowId = `glow-${node.id}`
  const showGlow = diagramType === 'graph' && !neon && (isRoot || (isRadial && node.depth <= 2))
  // Neon halo: one shared, diameter-bucketed filter per render (defined in
  // DiagramCanvas), so a 200-node map carries a handful of filters, not 400.
  const neonGlow = neon && (isRoot || isRadial)
  // A parallelogram has no rx, so its gloss overlay needs a real clip to the polygon
  // rather than a matching corner radius.
  const glossFbClipId = `gloss-fb-${node.id}`
  const showFishboneGloss = isFishboneNode && !nodeShape && showGloss
  const hasBadge = (hasEmoji || hasIcon) && !isRoot && !isRadial && !drawCircle
  // On a mind map the badge leads from the root: a left-side topic carries it on its right edge.
  const badgeRight = diagramType === 'mindmap' && !isRoot && !!rootCenter && node.x + displayW / 2 < rootCenter.x
  // Left text: the input's 4px padding puts the caret where the shown text starts (padX)
  const editX = isRoot ? cx - r * 0.75 : hasBadge ? (badgeRight ? 2 : node.height) : (align === 'left' ? Math.max(2, padX - 4) : 2)
  const editW = isRoot ? r * 1.5 : hasBadge ? displayW - node.height - 4 : displayW - editX - 2
  // The editor shows the raw title (markdown links included), which can be far longer
  // than the drawn label, so let the field grow past the box instead of clipping it.
  const rawEditW = draftW + 16
  const editWFit = editing ? Math.max(editW, rawEditW) : editW

  return (
    <g data-node-id={node.id} style={{
      transform: `translate(${node.x}px, ${node.y}px)`,
      transition: isDragging ? 'none' : 'transform 0.22s cubic-bezier(0.4,0,0.2,1)',
      pointerEvents: noInteract ? 'none' : undefined,
    }}>
    {(!isRoot && !isRadial) || showGlow || rootNeon || showFishboneGloss ? (
      <defs>
        {!isRoot && !isRadial && (
          <clipPath id={clipId}>
            <rect x={0} y={0} width={displayW} height={boxH} rx={effectiveRx} ry={effectiveRx} />
          </clipPath>
        )}
        {showGlow && (
          <filter id={glowId} x="-70%" y="-70%" width="240%" height="240%">
            <feGaussianBlur stdDeviation={Math.max(3, displayW * 0.11)} />
          </filter>
        )}
        {/* One root per map, so its gradient costs nothing to define here. */}
        {rootNeon && (
          <radialGradient id={NEON_ROOT_GRADIENT}>
            <stop offset="0%" stopColor={lighten(rootNeon, NEON_ROOT_LIGHTEN)} />
            <stop offset="100%" stopColor={rootNeon} />
          </radialGradient>
        )}
        {showFishboneGloss && (() => {
          const sk = node.height * 0.35
          const w = displayW, h = node.height
          const pts = fishboneAbove
            ? `${sk},0 ${w},0 ${w - sk},${h} 0,${h}`
            : `0,0 ${w - sk},0 ${w},${h} ${sk},${h}`
          return <clipPath id={glossFbClipId}><polygon points={pts} /></clipPath>
        })()}
      </defs>
    ) : null}
    <g
      onPointerDown={handlePointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={handlePointerUp}
      onDoubleClick={handleDoubleClick}
      onClick={noInteract ? undefined : readOnly && node.url ? () => openNodeUrl(node.url!) : undefined}
      style={{ cursor: editing ? 'default' : canDrag ? 'grab' : 'pointer', userSelect: 'none' }}
    >
      {/* Fireflies around nodes with children — count = all descendants */}
      {showDecor && diagramType !== 'graph' && node.depth >= 1 && descendantCount > 0 && (
        <Fireflies cx={displayW / 2} cy={node.height / 2} r={Math.max(displayW, node.height) * 0.45} color={col} count={descendantCount} shape={isHex ? 'hex' : 'dot'} />
      )}

      {isHex ? (() => {
        const pts = hexPoints(cx, cy, hexR)
        return (
        <>
        <polygon points={pts} fill="transparent" />
        {/* Roaming comb-shaped fireflies in the L1 colours around the root cell */}
        {showDecor && isRoot && l1Colors.length > 0 && (
          <Fireflies cx={cx} cy={cy} r={hexR} colors={l1Colors} count={Math.min(20, Math.max(10, l1Colors.length))} color={l1Colors[0]} shape="hex" />
        )}
        <g style={{ pointerEvents: 'none' }}
          filter={isMesh ? undefined : 'drop-shadow(0 1px 4px rgba(0,0,0,0.1))'}>
          <polygon points={pts} fill={nodeFill} fillOpacity={bgOpacity}
            stroke={strokeColor} strokeWidth={strokeW} strokeLinejoin="round" />
        </g>
        </>)
      })() : isRoot ? (
        <>
          {/* Soft coloured glow under the mind map root */}
          {showGlow && (
            <circle cx={cx} cy={cy} r={r * 1.08} fill={col.startsWith('#') ? col : bg}
              opacity={0.22} filter={`url(#${glowId})`} style={{ pointerEvents: 'none' }} />
          )}
          {rootNeon && (
            <circle cx={cx} cy={cy} r={r} fill={rootNeon}
              filter={`url(#${neonFilterId(displayW)})`} style={{ pointerEvents: 'none' }} />
          )}

          {/* Siri glow - circle root only, never on the mind map */}
          {!isRootPill && diagramType !== 'graph' && showDecor && <SiriWave cx={cx} cy={cy} r={r} colors={l1Colors} />}

          {/* Root shape: pill rect for long titles, circle for short */}
          {isRootPill ? (
            <rect x={0} y={0} width={displayW} height={node.height}
              rx={node.height / 2} ry={node.height / 2}
              fill={bg} fillOpacity={1} stroke={strokeColor} strokeWidth={strokeW} />
          ) : (
            <circle cx={cx} cy={cy} r={r} fill={rootNeon ? `url(#${NEON_ROOT_GRADIENT})` : bg} fillOpacity={1}
              stroke={strokeColor} strokeWidth={strokeW} />
          )}

          {/* Gloss - soft top-of-box highlight, root pill or root circle */}
          {showGloss && (isRootPill ? (
            <rect x={0} y={0} width={displayW} height={node.height} rx={node.height / 2} ry={node.height / 2}
              fill={`url(#${GLOSS_LINEAR_ID})`} fillOpacity={glossFillOpacity} style={{ pointerEvents: 'none' }} />
          ) : (
            <circle cx={cx} cy={cy} r={r} fill={`url(#${GLOSS_RADIAL_ID})`} fillOpacity={glossFillOpacity}
              style={{ pointerEvents: 'none' }} />
          ))}


          {/* Roaming fireflies in the L1 colours — twinkle around the root */}
          {showDecor && diagramType !== 'graph' && l1Colors.length > 0 && (
            <Fireflies cx={cx} cy={cy} r={Math.max(displayW, node.height) / 2}
              colors={l1Colors} count={Math.min(20, Math.max(10, l1Colors.length))} color={l1Colors[0]} />
          )}
        </>
      ) : isRadial ? (
        <>
        <circle cx={cx} cy={cy} r={r} fill="transparent" />
        <g style={{ pointerEvents: 'none' }}>
          {showGlow && (
            <circle cx={cx} cy={cy} r={r * 1.1} fill={col} opacity={0.3} filter={`url(#${glowId})`} />
          )}
          {neonGlow && (
            <circle cx={cx} cy={cy} r={r} fill={col} filter={`url(#${neonFilterId(displayW)})`} />
          )}
          <circle cx={cx} cy={cy} r={r} fill={nodeFill} fillOpacity={bgOpacity} />
          <circle cx={cx} cy={cy} r={r} fill="none" stroke={strokeColor} strokeWidth={strokeW} />
          {showGloss && (
            <circle cx={cx} cy={cy} r={r} fill={`url(#${GLOSS_RADIAL_ID})`} fillOpacity={glossFillOpacity} />
          )}
        </g>
        </>
      ) : drawCircle ? (
        <>
        <circle cx={cx} cy={cy} r={r} fill="transparent" />
        <g style={{ pointerEvents: 'none' }}
          filter="drop-shadow(0 1px 4px rgba(0,0,0,0.1))">
          <circle cx={cx} cy={cy} r={r} fill={nodeFill} fillOpacity={bgOpacity} />
          <circle cx={cx} cy={cy} r={r} fill="none" stroke={strokeColor} strokeWidth={strokeW} />
          {showGloss && (
            <circle cx={cx} cy={cy} r={r} fill={`url(#${GLOSS_RADIAL_ID})`} fillOpacity={glossFillOpacity} />
          )}
        </g>
        </>
      ) : isFishboneNode && !nodeShape ? (() => {
        // Parallelogram: skew matches the bone direction
        const sk = node.height * 0.35  // skew amount
        const w = displayW, h = node.height
        // Above spine: leans right (top shifts right)
        // Below spine: leans left (top shifts left)
        const pts = fishboneAbove
          ? `${sk},0 ${w},0 ${w - sk},${h} 0,${h}`
          : `0,0 ${w - sk},0 ${w},${h} ${sk},${h}`
        return (
        <>
        <polygon points={pts} fill="transparent" />
        <g style={{ pointerEvents: 'none' }}
          filter="drop-shadow(0 1px 4px rgba(0,0,0,0.1))">
          <polygon points={pts} fill={nodeFill} fillOpacity={bgOpacity} />
          {(hasEmoji || hasIcon) && (() => {
            // White badge area as a clipped rect inside the parallelogram
            const badgeW = node.height + 1
            const badgePts = fishboneAbove
              ? `${sk},0 ${sk + badgeW},0 ${badgeW},${h} 0,${h}`
              : `0,0 ${badgeW},0 ${badgeW + sk},${h} ${sk},${h}`
            return <polygon points={badgePts} fill="#ffffff" />
          })()}
          <polygon points={pts} fill="none" stroke={strokeColor} strokeWidth={strokeW} />
          {showGloss && (
            <rect x={0} y={0} width={w} height={h} clipPath={`url(#${glossFbClipId})`}
              fill={`url(#${GLOSS_LINEAR_ID})`} fillOpacity={glossFillOpacity} />
          )}
        </g>
        </>)
      })() : (
        <>
        {/* Invisible hit-area so pointer events reach the <g> handlers */}
        <rect x={0} y={0} width={displayW} height={node.height} fill="transparent" />
        {/* Filter on the clip group = shadow cast from clipped shape, no external rect needed,
           so no corner colour-bleed regardless of what's inside (white badge, coloured bg, etc.) */}
        <g clipPath={`url(#${clipId})`} style={{ pointerEvents: 'none' }}
          filter={previewW !== null ? 'drop-shadow(0 0 8px rgba(59,130,246,0.7))' : 'drop-shadow(0 1px 4px rgba(0,0,0,0.1))'}>
          <rect x={0} y={0} width={displayW} height={node.height} fill={nodeFill} fillOpacity={bgOpacity} />
          {/* Gloss - soft top-of-box highlight, root/L1/L2 boxes only */}
          {showGloss && (
            <rect x={0} y={0} width={displayW} height={node.height} rx={effectiveRx} ry={effectiveRx}
              fill={`url(#${GLOSS_LINEAR_ID})`} fillOpacity={glossFillOpacity} />
          )}
          {/* White badge behind border — border ring sits on top */}
          {(hasEmoji || hasIcon) && (
            <rect x={badgeRight ? displayW - node.height - 1 : 0} y={0} width={node.height + 1} height={node.height} fill="#ffffff" />
          )}
          {/* Border ring — doubled stroke so clip cuts outer half, stays inset */}
          {(strokeW > 0 || previewW !== null) && (
            <rect x={0} y={0} width={displayW} height={node.height} rx={effectiveRx} ry={effectiveRx}
              fill="none"
              stroke={previewW !== null ? '#3b82f6' : strokeColor}
              strokeWidth={(previewW !== null ? 3.5 : strokeW) * 2}
            />
          )}
        </g>
        </>
      )}

      {editing ? (
        <foreignObject
          x={isRoot ? Math.min(editX, cx - editWFit / 2) : editX}
          y={isRoot ? cy - fontSize * 0.7 : 2}
          width={editWFit}
          height={isRoot ? fontSize * 1.6 : node.height - 4}
        >
          <input
            ref={inputRef}
            value={draft}
            autoComplete="off"
            onChange={e => {
              setDraft(e.target.value)
              // The root re-lays out the map as it is typed, so the branches move with it
              if (isRoot && e.target.value.trim()) useMindmapStore.getState().setRootDraft(rootUpdates(e.target.value.trim()))
            }}
            // Keep clicks inside the field so they place the caret instead of panning/dragging the map
            onPointerDown={e => e.stopPropagation()}
            onPointerMove={e => e.stopPropagation()}
            onPointerUp={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            onBlur={commitEdit}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); commitEdit() }
              // Tab keeps the typing flow going: save, then add a child and type in it
              if (e.key === 'Tab') {
                e.preventDefault()
                commitEdit()
                const st = useMindmapStore.getState()
                if (node.collapsed) st.updateNode(node.id, { collapsed: false })
                const kid = st.addNode(node.id)
                st.setSelectedNodeIds([kid.id])
                st.setEditRequest({ id: kid.id })
              }
              if (e.key === 'Escape') { setEditing(false); if (isRoot) useMindmapStore.getState().setRootDraft(null) }
              // Cmd+S still reaches the app's save handler mid-typing
              if (!((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's')) e.stopPropagation()
            }}
            style={{
              width: '100%', height: '100%', boxSizing: 'border-box',
              background: 'transparent', border: 'none', outline: 'none',
              color: textColor, fontSize, fontWeight, fontStyle,
              fontFamily: 'Inter, system-ui, sans-serif',
              textAlign: isRoot ? 'center' : align, padding: '0 4px', caretColor: textColor,
              userSelect: 'text', WebkitUserSelect: 'text',
            }}
          />
        </foreignObject>
      ) : isHex ? (() => {
        // Honeycomb: the label lives INSIDE the cell (no external label box like the
        // mind map's circles), so the emoji/icon sits near the top and the wrapped
        // title under it, both centred - no markdown link anchors for this type.
        const cell = hexCellLayout(node, combSize)
        const iconSize = cell.glyph
        const iconCY = cy + cell.glyphDy
        const titleFontSize = cell.font
        const titleLines = cell.lines
        const titleWeight = isRoot ? '700' : node.depth === 1 ? '600' : '500'
        const lineH = cell.lineH
        const firstLineY = cy + cell.firstLineDy
        const showCount = node.depth === 1 && showChildCount && descendantCount > 0
        const countFontSize = hexFontSize(1, combSize) - 2
        return (
        <g style={{ pointerEvents: 'none' }}>
          <title>{plainLabel}</title>
          {hasEmoji && resolvedEmoji ? (
            <text x={cx} y={iconCY + iconSize * 0.36} textAnchor="middle" fontSize={iconSize}>{resolvedEmoji}</text>
          ) : hasIcon && resolvedIcon ? (
            <NodeIcon icon={resolvedIcon} x={cx - iconSize / 2} y={iconCY - iconSize / 2}
              size={iconSize} color={textColor} strokeWidth={2} />
          ) : null}
          <text x={cx} textAnchor="middle" fontSize={titleFontSize} fontWeight={titleWeight}
            fontFamily="Inter, system-ui, sans-serif" fill={textColor}>
            {titleLines.map((line, i) => (
              <tspan key={i} x={cx} y={i === 0 ? firstLineY : undefined} dy={i === 0 ? undefined : lineH}>{line}</tspan>
            ))}
          </text>
          {showCount && (
            <text x={cx} y={cy + cell.countDy}
              textAnchor="middle" fontSize={countFontSize} fontWeight="600"
              fontFamily="Inter, system-ui, sans-serif" fill={textColor}>{descendantCount}</text>
          )}
        </g>
        )
      })() : isRadial ? (() => {
        // Labels live OUTSIDE the circle, so this group is never clipped to the box.
        // Where each one sits, and how far it is cut, comes from the same helper the
        // layout used to reserve room for it (src/lib/layout/graph radialLabelFor),
        // so a label can never land where nothing was kept clear for it.
        const glyph = node.fontSize ?? initialFontSize(node.depth, displayW)
        // Selecting a node shows its whole title, however long; otherwise it is cut.
        const label = radialLabelFor(node, rootCenter?.x ?? 0, rootCenter?.y ?? 0, isSelected)
        // A markdown link in the title still renders as a real anchor in the label -
        // but only while the whole title is on show, since a cut one no longer lines
        // up with the runs.
        const hasLinkRuns = parsedTitle.segments.some(seg => !!seg.url)
        const titleBody = label && hasLinkRuns && label.text === plainLabel
          ? renderRuns(parsedTitle.segments, 'rl')
          : label?.text
        return (
        <g style={{ pointerEvents: 'none' }}>
          <title>{plainLabel}</title>
          {/* Inside the circle: the node's emoji or icon, else the title's initial */}
          {!isRadialDot && (
            hasEmoji && resolvedEmoji ? (
              <text x={cx} y={cy + glyph * 0.36} textAnchor="middle" fontSize={glyph}>{resolvedEmoji}</text>
            ) : hasIcon && resolvedIcon ? (
              <NodeIcon icon={resolvedIcon} x={cx - glyph / 2} y={cy - glyph / 2}
                size={glyph} color={textColor} strokeWidth={2} />
            ) : (
              <>
                {/* Faint glow under the white initial, from the one shared text filter */}
                {neon && (
                  <text x={cx} y={cy + glyph * 0.36} textAnchor="middle"
                    fontSize={glyph} fontWeight="600" fontStyle={fontStyle}
                    fontFamily="Inter, system-ui, sans-serif" fill={NEON_TEXT}
                    filter={`url(#${NEON_TEXT_FILTER})`}>{nodeInitial(node.title)}</text>
                )}
                <text x={cx} y={cy + glyph * 0.36} textAnchor="middle"
                  fontSize={glyph} fontWeight="600" fontStyle={fontStyle}
                  fontFamily="Inter, system-ui, sans-serif" fill={textColor}>{nodeInitial(node.title)}</text>
              </>
            )
          )}
          {/* Depth 1 carries the map: its name and its subtree size sit under the circle.
              Depth 2 reads outward, away from the root. A dot carries no drawn label. */}
          {label && (
            <>
              <text x={label.tx} y={label.ty} textAnchor={label.anchor}
                fontSize={node.depth === 1 ? LABEL_FONT.title1 : LABEL_FONT.title2}
                fontWeight={node.depth === 1 ? '600' : '400'}
                fontFamily="Inter, system-ui, sans-serif"
                fillOpacity={neon && node.depth !== 1 ? NEON_TEXT_MUTED_OPACITY : 1}
                fill={neon
                  ? (node.depth === 1 ? NEON_TEXT : NEON_TEXT_MUTED)
                  : (node.depth === 1 ? '#1a1d2e' : '#475569')}>{titleBody}</text>
              {showChildCount && label.countY !== null && descendantCount > 0 && (
                <text x={label.tx} y={label.countY} textAnchor={label.anchor}
                  fontSize={LABEL_FONT.count1} fontWeight="600"
                  fontFamily="Inter, system-ui, sans-serif"
                  fillOpacity={neon ? NEON_TEXT_MUTED_OPACITY : 1}
                  fill={neon ? NEON_TEXT_MUTED : col}>{descendantCount}</text>
              )}
            </>
          )}
        </g>
        )
      })() : (
        <g clipPath={isRoot ? undefined : `url(#${clipId})`}>
          {hasEmoji && resolvedEmoji && !drawCircle && (() => {
            const sq = node.height
            const emojiSize = Math.round(sq * 0.52)
            // For fishbone: shift icon center to account for parallelogram skew
            const skOff = isFishboneNode ? node.height * 0.35 / 2 : 0
            const emojiCX = badgeRight ? displayW - sq / 2 : sq / 2 + skOff
            const textX = badgeRight ? displayW - sq - ICON_GAP : sq + ICON_GAP + skOff
            const h = node.height
            return (
              <>
                <text
                  x={emojiCX} y={h / 2 + emojiSize * 0.36}
                  textAnchor="middle" fontSize={emojiSize}
                  style={{ pointerEvents: 'none', userSelect: 'none' }}
                >{resolvedEmoji}</text>
                <text
                  x={textX}
                  y={h / 2 + fontSize * 0.38}
                  textAnchor={badgeRight ? 'end' : 'start'}
                  fontSize={fontSize} fontWeight={fontWeight} fontStyle={fontStyle}
                  fontFamily="Inter, system-ui, sans-serif"
                  fill={textColor}
                  style={{ pointerEvents: 'none' }}
                >{hasLinks ? renderRuns(labelSegments, 'lbl') : label}</text>
              </>
            )
          })()}
          {hasIcon && resolvedIcon && !drawCircle && (() => {
            const sq = node.height  // white square = full node height
            const iconSize = Math.round(sq * 0.48)
            // For fishbone: center icon within the skewed badge area
            const skOff = isFishboneNode ? node.height * 0.35 / 2 : 0
            const iconX = badgeRight ? displayW - sq + (sq - iconSize) / 2 : (sq - iconSize) / 2 + skOff
            const iconY = (sq - iconSize) / 2
            const textX = badgeRight ? displayW - sq - ICON_GAP : sq + ICON_GAP + skOff
            return (
              <>
                <NodeIcon icon={resolvedIcon} x={iconX} y={iconY} size={iconSize} color={col} strokeWidth={node.depth === 1 ? 2.5 : 1.8} />
                <text
                  x={textX}
                  y={node.height / 2 + fontSize * 0.38}
                  textAnchor={badgeRight ? 'end' : 'start'}
                  fontSize={fontSize} fontWeight={fontWeight} fontStyle={fontStyle}
                  fontFamily="Inter, system-ui, sans-serif"
                  fill={textColor}
                  style={{ pointerEvents: 'none' }}
                >{hasLinks ? renderRuns(labelSegments, 'lbl') : label}</text>
              </>
            )
          })()}
          {((!hasIcon && !hasEmoji) || isRoot || drawCircle) && (() => {
            if (drawCircle) {
              const maxChars = Math.max(8, Math.ceil(Math.sqrt(label.length * 1.8)))
              const lines = wrapText(label, maxChars)
              const ranges = lineRanges(label, lines)
              const lineH = fontSize * 1.3
              const hasVisual = hasIcon || hasEmoji
              const iconSize = fontSize * 1.4
              const iconGap = 4
              const textBlockH = lines.length * lineH
              const totalH = hasVisual ? iconSize + iconGap + textBlockH : textBlockH
              const groupCY = boxH / 2
              // Icon sits above text, both centered as a group
              const iconY = groupCY - totalH / 2
              const firstLineY = hasVisual
                ? iconY + iconSize + iconGap + fontSize * 0.38
                : groupCY - textBlockH / 2 + fontSize * 0.38
              return (
                <g style={{ pointerEvents: 'none' }}>
                  {hasEmoji && resolvedEmoji && (
                    <text x={displayW / 2} y={iconY + iconSize * 0.8}
                      textAnchor="middle" fontSize={iconSize}
                      style={{ pointerEvents: 'none' }}>{resolvedEmoji}</text>
                  )}
                  {hasIcon && resolvedIcon && !hasEmoji && (
                    <NodeIcon icon={resolvedIcon}
                      x={displayW / 2 - iconSize / 2} y={iconY}
                      size={iconSize} color={textColor} strokeWidth={1.8} />
                  )}
                  <text
                    x={displayW / 2}
                    textAnchor="middle"
                    fontSize={fontSize} fontWeight={fontWeight} fontStyle={fontStyle}
                    fontFamily="Inter, system-ui, sans-serif"
                    fill={textColor}
                    style={{ pointerEvents: 'none' }}
                  >
                    {lines.map((line, i) => (
                      <tspan key={i} x={displayW / 2} y={i === 0 ? firstLineY : undefined} dy={i === 0 ? undefined : lineH}>
                        {hasLinks ? renderRuns(sliceSegments(labelSegments, ranges[i][0], ranges[i][1]), `l${i}`) : line}
                      </tspan>
                    ))}
                  </text>
                </g>
              )
            }
            if (isRoot && diagramType === 'graph') {
              const maxChars = Math.max(8, Math.ceil(Math.sqrt(label.length * 1.8)))
              const lines = wrapText(label, maxChars)
              const ranges = lineRanges(label, lines)
              const lineH = fontSize * 1.3
              const startY = cy - ((lines.length - 1) * lineH) / 2
              return (
                <text
                  x={cx} textAnchor="middle"
                  fontSize={fontSize} fontWeight={fontWeight} fontStyle={fontStyle}
                  fontFamily="Inter, system-ui, sans-serif"
                  fill={textColor}
                  style={{ pointerEvents: 'none' }}
                >
                  {lines.map((line, i) => (
                    <tspan key={i} x={cx} dy={i === 0 ? startY + fontSize * 0.38 : lineH}>
                      {hasLinks ? renderRuns(sliceSegments(labelSegments, ranges[i][0], ranges[i][1]), `r${i}`) : line}
                    </tspan>
                  ))}
                </text>
              )
            }
            return (
              <text
                x={isRoot ? cx : align === 'left' ? padX : align === 'right' ? displayW - padX : displayW / 2}
                y={isRoot ? cy + fontSize * 0.38 : node.height / 2 + fontSize * 0.38}
                textAnchor={isRoot ? 'middle' : textAnchor}
                fontSize={fontSize} fontWeight={fontWeight} fontStyle={fontStyle}
                fontFamily="Inter, system-ui, sans-serif"
                fill={textColor}
                style={{ pointerEvents: 'none' }}
              >{hasLinks ? renderRuns(labelSegments, 'lbl') : label}</text>
            )
          })()}
        </g>
      )}

      {/* Resize handle — right edge, non-root boxes only. A radial mind map circle
          takes its diameter from its subtree, so there is nothing to drag. */}
      {!isRoot && !readOnly && !isRadial && (
        <g style={{ cursor: 'ew-resize', userSelect: 'none' }}>
          {/* Hit area — all pointer events on this rect so capture works */}
          <rect
            x={displayW - 6} y={0} width={14} height={node.height}
            fill="transparent"
            onPointerDown={onResizePointerDown}
            onPointerMove={onResizePointerMove}
            onPointerUp={onResizePointerUp}
          />
        </g>
      )}



      {/* Branch controls on box layouts: a dot that hides/shows the children (always shown
          while collapsed, with the hidden count) and a blue + that adds a child. They sit
          on the node's outward side - away from the root on a mind map. */}
      {!noInteract && !readOnly && !editing && (diagramType === 'mindmap' || diagramType === 'logic-chart') && (soloSelected || node.collapsed) && (() => {
        const outRight = isRoot || diagramType === 'logic-chart' || !rootCenter || node.x + displayW / 2 >= rootCenter.x
        const edgeX = outRight ? displayW : 0, dir = outRight ? 1 : -1
        const branch = paletteColor ?? node.color
        const stop = (e: React.SyntheticEvent) => e.stopPropagation()
        const dotX = edgeX + dir * 12, plusX = edgeX + dir * (childCount > 0 ? 34 : 16)
        return (
          <g onPointerDown={stop} onDoubleClick={stop}>
            {childCount > 0 && (soloSelected || node.collapsed) && (
              <g role="button" aria-label={node.collapsed ? 'Show children' : 'Hide children'} style={{ cursor: 'pointer' }}
                onClick={e => { e.stopPropagation(); useMindmapStore.getState().updateNode(node.id, { collapsed: !node.collapsed }) }}>
                <circle cx={dotX} cy={cy} r={node.collapsed ? 10 : 6} fill="#ffffff" stroke={branch} strokeWidth={2} />
                {node.collapsed && <text x={dotX} y={cy} textAnchor="middle" dominantBaseline="central" fontSize={descendantCount > 99 ? 8 : 10} fontWeight={700}
                  fontFamily="Inter, system-ui, sans-serif" fill={branch} style={{ pointerEvents: 'none' }}>{descendantCount}</text>}
              </g>
            )}
            {soloSelected && (
              <g role="button" aria-label="Add child" style={{ cursor: 'pointer' }}
                onClick={e => {
                  e.stopPropagation()
                  const st = useMindmapStore.getState()
                  if (node.collapsed) st.updateNode(node.id, { collapsed: false })
                  onSelect(st.addNode(node.id).id, false)
                }}>
                <circle cx={plusX} cy={cy} r={10} fill="#3b82f6" />
                <path d={`M ${plusX - 4.5} ${cy} H ${plusX + 4.5} M ${plusX} ${cy - 4.5} V ${cy + 4.5}`} stroke="#ffffff" strokeWidth={2} strokeLinecap="round" />
              </g>
            )}
          </g>
        )
      })()}

      {/* Selection ring — always on top. Hidden on touch devices (noInteract), not merely on
          read-only maps (readOnly) — a desktop-mouse read-only/locked map should still show
          what's selected; only a touch device should never show the blue ring. */}
      {isSelected && !noInteract && (isHex ? (
        /* A comb selects in its own comb shape, not in a box around it. */
        <>
          <polygon points={hexPoints(cx, cy, hexR + 5)}
            fill="none" stroke="rgba(59,130,246,0.18)" strokeWidth={6} strokeLinejoin="round"
            style={{ pointerEvents: 'none' }} />
          <polygon points={hexPoints(cx, cy, hexR + 3)}
            fill="none" stroke="#3b82f6" strokeWidth={3.5} strokeLinejoin="round"
            filter="drop-shadow(0 0 8px rgba(59,130,246,0.7))"
            style={{ pointerEvents: 'none' }} />
        </>
      ) : isRoot ? (
        isRootPill ? (
          <>
            <rect x={-5} y={-5} width={displayW + 10} height={node.height + 10}
              rx={node.height / 2 + 5} ry={node.height / 2 + 5}
              fill="none" stroke="rgba(59,130,246,0.18)" strokeWidth={6}
              style={{ pointerEvents: 'none' }} />
            <rect x={-2} y={-2} width={displayW + 4} height={node.height + 4}
              rx={node.height / 2 + 2} ry={node.height / 2 + 2}
              fill="none" stroke="#3b82f6" strokeWidth={3.5}
              filter="drop-shadow(0 0 8px rgba(59,130,246,0.7))"
              style={{ pointerEvents: 'none' }} />
          </>
        ) : (
          <>
            <circle cx={cx} cy={cy} r={r + 5}
              fill="none" stroke="rgba(59,130,246,0.18)" strokeWidth={6}
              style={{ pointerEvents: 'none' }} />
            <circle cx={cx} cy={cy} r={r + 3}
              fill="none" stroke="#3b82f6" strokeWidth={3.5}
              filter="drop-shadow(0 0 8px rgba(59,130,246,0.7))"
              style={{ pointerEvents: 'none' }} />
          </>
        )
      ) : (drawCircle || isRadial) ? (
        <>
          <circle cx={cx} cy={cy} r={r + 5}
            fill="none" stroke="rgba(59,130,246,0.18)" strokeWidth={6}
            style={{ pointerEvents: 'none' }} />
          <circle cx={cx} cy={cy} r={r + 3}
            fill="none" stroke="#3b82f6" strokeWidth={3.5}
            filter="drop-shadow(0 0 8px rgba(59,130,246,0.7))"
            style={{ pointerEvents: 'none' }} />
        </>
      ) : isFishboneNode && !nodeShape ? (() => {
        const sk = node.height * 0.35
        const w = displayW, h = node.height
        const pad1 = 5, pad2 = 2
        const outerPts = fishboneAbove
          ? `${sk - pad1},${-pad1} ${w + pad1},${-pad1} ${w - sk + pad1},${h + pad1} ${-pad1},${h + pad1}`
          : `${-pad1},${-pad1} ${w - sk + pad1},${-pad1} ${w + pad1},${h + pad1} ${sk - pad1},${h + pad1}`
        const innerPts = fishboneAbove
          ? `${sk - pad2},${-pad2} ${w + pad2},${-pad2} ${w - sk + pad2},${h + pad2} ${-pad2},${h + pad2}`
          : `${-pad2},${-pad2} ${w - sk + pad2},${-pad2} ${w + pad2},${h + pad2} ${sk - pad2},${h + pad2}`
        return (
        <>
          <polygon points={outerPts}
            fill="none" stroke="rgba(59,130,246,0.18)" strokeWidth={6}
            style={{ pointerEvents: 'none' }} />
          <polygon points={innerPts}
            fill="none" stroke="#3b82f6" strokeWidth={3.5}
            filter="drop-shadow(0 0 8px rgba(59,130,246,0.7))"
            style={{ pointerEvents: 'none' }} />
        </>)
      })() : (
        <>
          <rect
            x={-5} y={-5}
            width={displayW + 10} height={node.height + 10}
            rx={effectiveRx + 4} ry={effectiveRx + 4}
            fill="none" stroke="rgba(59,130,246,0.18)" strokeWidth={6}
            style={{ pointerEvents: 'none' }} />
          <rect
            x={-2} y={-2}
            width={displayW + 4} height={node.height + 4}
            rx={effectiveRx + 2} ry={effectiveRx + 2}
            fill="none" stroke="#3b82f6" strokeWidth={3.5}
            filter="drop-shadow(0 0 8px rgba(59,130,246,0.7))"
            style={{ pointerEvents: 'none' }} />
        </>
      ))}

      {/* Link badge — node has a hyperlink; click opens it in a new tab */}
      {node.url && !isRoot && (
        <g style={{ cursor: 'pointer' }}
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); openNodeUrl(node.url!) }}>
          <circle cx={displayW - 15} cy={15} r={9.5} fill="#ffffff" stroke={strokeColor} strokeWidth={1.25} />
          <NodeIcon icon="link" x={displayW - 15 - 6} y={15 - 6} size={12} color={strokeColor} strokeWidth={2.2} />
        </g>
      )}
      {blocked && (
        <rect data-testid="drop-blocked" x={-4} y={-4} width={displayW + 8} height={node.height + 8} rx={6}
          fill="rgba(239,68,68,0.25)" stroke="#ef4444" strokeWidth={3} pointerEvents="none" />
      )}
    </g>
    </g>
  )
}

// How far each glow blob sits from the root centre, as a fraction of the root
// radius. One ring of blobs, so the spread is a single number instead of the old
// hand-placed offset table.
const BLOB_SPREAD = 0.46
const FALLBACK_COLORS = ['#0080FF','#BF5AF2','#FF375F','#34C8E8','#FF9F0A','#30D158']

/** Generate shades of a color — lighter variations, same hue */
function colorShades(hex: string, count: number): string[] {
  if (!hex.startsWith('#')) return Array.from({ length: count }, () => hex)
  const [r, g, b] = hexToRgb(hex)
  return Array.from({ length: count }, (_, i) => {
    // Same random factor for all channels to preserve hue
    const mix = 0.3 + (i / count) * 0.4 + Math.random() * 0.2
    const nr = Math.round(r + (255 - r) * mix)
    const ng = Math.round(g + (255 - g) * mix)
    const nb = Math.round(b + (255 - b) * mix)
    return `rgb(${nr},${ng},${nb})`
  })
}

function Fireflies({ cx, cy, r, color, colors, count = 10, shape = 'dot' }: { cx: number; cy: number; r: number; color: string; colors?: string[]; count?: number; shape?: 'dot' | 'hex' }) {
  const n = Math.min(count, 20) // cap at 20 to avoid perf issues
  const [flies] = useState(() => {
    const shades = colors && colors.length
      ? Array.from({ length: n }, (_, i) => colors[i % colors.length])
      : colorShades(color, n)
    return Array.from({ length: n }, (_, i) => {
      const angle = Math.random() * Math.PI * 2
      const dist = r * (0.7 + Math.random() * 0.3)
      const maxDrift = r * 0.35
      return {
        x: cx + Math.cos(angle) * dist,
        y: cy + Math.sin(angle) * dist,
        size: 1.0 + Math.random() * 1.5,
        color: shades[i],
        key: i,
        d1: { dx: (Math.random() - 0.5) * maxDrift, dy: (Math.random() - 0.5) * maxDrift },
        d2: { dx: (Math.random() - 0.5) * maxDrift, dy: (Math.random() - 0.5) * maxDrift },
        dur: 5 + Math.random() * 8,
        blinkDur: 1.2 + Math.random() * 2,
        blinkBegin: Math.random() * 3,
      }
    })
  })
  return (
    <g style={{ pointerEvents: 'none' }}>
      {flies.map(f => shape === 'hex' ? (
        <g key={f.key}>
          {/* Comb-shaped fly: a faint big hex glow under a crisp small hex core */}
          <polygon points={hexPoints(f.x, f.y, f.size * 3.5)} fill={f.color}>
            <animate attributeName="opacity" values="0.04;0.25;0.04"
              dur={`${f.blinkDur}s`} repeatCount="indefinite" begin={`${f.blinkBegin}s`} />
            <animateTransform attributeName="transform" type="translate"
              values={`0 0; ${f.d1.dx} ${f.d1.dy}; ${f.d2.dx} ${f.d2.dy}; 0 0`}
              dur={`${f.dur}s`} repeatCount="indefinite"
              calcMode="spline" keyTimes="0;0.33;0.67;1"
              keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" />
          </polygon>
          <polygon points={hexPoints(f.x, f.y, f.size * 1.3)} fill={f.color}>
            <animate attributeName="opacity" values="0.3;0.9;0.3"
              dur={`${f.blinkDur}s`} repeatCount="indefinite" begin={`${f.blinkBegin}s`} />
            <animateTransform attributeName="transform" type="translate"
              values={`0 0; ${f.d1.dx} ${f.d1.dy}; ${f.d2.dx} ${f.d2.dy}; 0 0`}
              dur={`${f.dur}s`} repeatCount="indefinite"
              calcMode="spline" keyTimes="0;0.33;0.67;1"
              keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" />
          </polygon>
        </g>
      ) : (
        <g key={f.key}>
          {/* Glow */}
          <circle cx={f.x} cy={f.y} r={f.size * 3.5} fill={f.color}>
            <animate attributeName="opacity" values="0.04;0.25;0.04"
              dur={`${f.blinkDur}s`} repeatCount="indefinite" begin={`${f.blinkBegin}s`} />
            <animateTransform attributeName="transform" type="translate"
              values={`0 0; ${f.d1.dx} ${f.d1.dy}; ${f.d2.dx} ${f.d2.dy}; 0 0`}
              dur={`${f.dur}s`} repeatCount="indefinite"
              calcMode="spline" keyTimes="0;0.33;0.67;1"
              keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" />
          </circle>
          {/* Core */}
          <circle cx={f.x} cy={f.y} r={f.size} fill={f.color}>
            <animate attributeName="opacity" values="0.3;0.9;0.3"
              dur={`${f.blinkDur}s`} repeatCount="indefinite" begin={`${f.blinkBegin}s`} />
            <animateTransform attributeName="transform" type="translate"
              values={`0 0; ${f.d1.dx} ${f.d1.dy}; ${f.d2.dx} ${f.d2.dy}; 0 0`}
              dur={`${f.dur}s`} repeatCount="indefinite"
              calcMode="spline" keyTimes="0;0.33;0.67;1"
              keySplines="0.45 0 0.55 1;0.45 0 0.55 1;0.45 0 0.55 1" />
          </circle>
        </g>
      ))}
    </g>
  )
}

function SiriWave({ cx, cy, r, colors }: { cx: number; cy: number; r: number; colors: string[] }) {
  const palette = colors.length > 0 ? colors : FALLBACK_COLORS
  // One blob per topic colour, evenly spaced around the root, so EVERY branch is
  // represented in the glow. The old fixed table of 6 offsets cycled the palette:
  // a 5-topic map repeated a colour and an 8-topic map lost 2 entirely.
  // Start at -90deg so the first topic's colour sits at the top, where the eye lands.
  const blobs = palette.map((color, i) => {
    const a = (i / palette.length) * Math.PI * 2 - Math.PI / 2
    return { color, ox: Math.cos(a) * r * BLOB_SPREAD, oy: Math.sin(a) * r * BLOB_SPREAD }
  })
  const filterId = `siri-blur-${Math.round(cx)}`

  return (
    <g style={{ pointerEvents: 'none' }}>
      <defs>
        <filter id={filterId} x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation={r * 0.30} />
        </filter>
      </defs>

      {/* Still colourful blobs - they glow and stay put (owner rule 2026-10-04).
          No rotation and no pulse: the spin pulled the eye away from the labels
          and burned GPU on an idle canvas. */}
      <g filter={`url(#${filterId})`} opacity={0.72}>
        {blobs.map((b, i) => (
          <circle key={i} cx={cx + b.ox} cy={cy + b.oy} r={r * 0.88} fill={b.color} />
        ))}
      </g>

      {/* Fireflies moved to L1 nodes — no longer on root */}
    </g>
  )
}

// Memoized so selecting one node does not re-render the whole map
export const Node = memo(NodeImpl)
