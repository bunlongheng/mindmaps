import type { MindmapNode } from '../../types/index.js'
import { rootPillWidth, rootCircleDiameter, rootIsPill, ROOT_FONT } from '../rootPill.js'
import { shapedNodeSize } from '../nodeShape.js'
import { nodeFontSize, nodeHeight, nodeMinWidth, nodeWidth, estimateTextWidth } from '../nodeMetrics.js'

const H_GAPS: Record<number, number> = { 0: 100, 1: 50 }
const DEFAULT_H_GAP = 40
export const V_GAP = 8
// Between 2 siblings when either carries a subtree, so 1 group's children never butt up
// against the next group's (Repo Template under AI right on Vaibhav under Testing)
export const GROUP_GAP = 26
// Each layout run asks for a node's children thousands of times; scanning the whole array
// each time made big maps quadratic. Index them once per nodes array (never mutated here).
type Index = { byId: Map<string, MindmapNode>; kids: Map<string, MindmapNode[]>; heights: Map<string, number> }
const indexes = new WeakMap<MindmapNode[], Index>()
function index(nodes: MindmapNode[]): Index {
  let ix = indexes.get(nodes)
  if (!ix) {
    ix = { byId: new Map(), kids: new Map(), heights: new Map() }
    for (const n of nodes) {
      ix.byId.set(n.id, n)
      if (n.parentId) {
        const list = ix.kids.get(n.parentId)
        if (list) list.push(n); else ix.kids.set(n.parentId, [n])
      }
    }
    indexes.set(nodes, ix)
  }
  return ix
}
const kidsOf = (id: string, nodes: MindmapNode[]) => index(nodes).kids.get(id) ?? []
const hasKids = (id: string, nodes: MindmapNode[]) => kidsOf(id, nodes).length > 0
export function gapAfter(sibs: MindmapNode[], i: number, nodes: MindmapNode[]) {
  return hasKids(sibs[i].id, nodes) || hasKids(sibs[i + 1].id, nodes) ? GROUP_GAP : V_GAP
}
/** Heights of the stacked subtrees plus the gaps between them */
export function stackH(sibs: MindmapNode[], depth: number, nodes: MindmapNode[], cols = 1) {
  return sibs.reduce((sum, c, i) => sum + subtreeH(c.id, depth, nodes, cols) + (i < sibs.length - 1 ? gapAfter(sibs, i, nodes) : 0), 0)
}
export { H_GAPS }

function getHGap(depth: number) { return H_GAPS[depth] ?? DEFAULT_H_GAP }

/** Auto-compute width from title text so every node fits its content */
export function autoWidth(node: MindmapNode, depth: number): number {
  const hasVisual = !!(node.icon || node.emoji)
  // Only L1 draws the white icon badge, so only L1 reserves the zone for it.
  return nodeWidth(estimateTextWidth(node.title, nodeFontSize(depth)), depth, {
    hasIcon: hasVisual && depth === 1,
    height: nodeHeight(depth),
  })
}

/** Effective size: root pill always auto-sizes from title; circle uses stored or default */
export function nodeSize(node: MindmapNode, depth: number) {
  if (depth === 0) {
    const fs = node.fontSize ?? ROOT_FONT
    // This layout only ever serves the box diagrams, never the radial mindmap.
    if (rootIsPill(node, 'logic-chart')) {
      // Same width the canvas draws (src/lib/rootPill) so the trunk meets the
      // pill's edge instead of starting inside it.
      const w = rootPillWidth(node.title, fs)
      // Height comes from the shared table's root row, the same one the store and the
      // server renderer reserve, so the drawn pill matches what was reserved for it.
      return { w, h: nodeHeight(0) }
    }
    // Circle: grow to fit the title (never smaller), so it never overflows.
    const sq = Math.max(rootCircleDiameter(node.title, fs), node.width > 0 ? node.width : 0)
    return { w: sq, h: sq }
  }
  const w = node.width > 0 ? node.width : autoWidth(node, depth)
  const h = node.height > 0 ? node.height : nodeHeight(depth)
  // A circle-shaped node reserves a square box, so siblings keep clear of it.
  return shapedNodeSize(node, nodeFontSize(depth), w, h)
}

/** A run of more than this many leaf children may wrap into 2 columns (mind map only). */
const WRAP_MIN_LEAVES = 4
const WRAP_COL_GAP = 28

/** The leaf grid a node's children wrap into, or null when they stay in 1 column. */
function leafGrid(children: MindmapNode[], childDepth: number, nodes: MindmapNode[], cols: number) {
  if (cols < 2 || children.length <= WRAP_MIN_LEAVES) return null
  if (children.some(c => hasKids(c.id, nodes))) return null
  const h = Math.max(...children.map(c => nodeSize(c, childDepth).h))
  const pitch = h + V_GAP
  const rows = Math.ceil(children.length / 2)
  // Column 2 sits half a row down, so its connectors pass through column 1's gaps
  return { h, pitch, rows, colW: Math.max(...children.map(c => nodeSize(c, childDepth).w)), totalH: rows * h + (rows - 1) * V_GAP + pitch / 2 }
}

export function subtreeH(nodeId: string, depth: number, nodes: MindmapNode[], cols = 1): number {
  const ix = index(nodes)
  const key = `${nodeId}|${depth}|${cols}`
  const cached = ix.heights.get(key)
  if (cached !== undefined) return cached
  const node = ix.byId.get(nodeId)
  const children = kidsOf(nodeId, nodes)
  const fallbackH = nodeHeight(depth)
  const h = node ? nodeSize(node, depth).h : fallbackH
  let out = h
  if (children.length) {
    const childDepth = depth + 1
    const grid = leafGrid(children, childDepth, nodes, cols)
    out = Math.max(h, grid ? grid.totalH : stackH(children, childDepth, nodes, cols))
  }
  ix.heights.set(key, out)
  return out
}

/**
 * Place a node and its subtree.
 * goRight=true:  x is the LEFT edge;  children go to the right.
 * goRight=false: x is the RIGHT edge; children go to the left.
 */
export function place(
  nodeId: string,
  depth: number,
  x: number,
  centerY: number,
  nodes: MindmapNode[],
  result: MindmapNode[],
  goRight = true,
  cols = 1,
) {
  const node = index(nodes).byId.get(nodeId)
  if (!node) return

  const { w, h } = nodeSize(node, depth)
  // A topic dropped by hand stays put, and its children hang off where it now sits
  const nodeX = node.manuallyPositioned ? node.x : goRight ? x : x - w
  if (node.manuallyPositioned) centerY = node.y + h / 2

  if (!node.manuallyPositioned) {
    result.push({ ...node, x: nodeX, y: centerY - h / 2, width: w, height: h })
  } else {
    result.push(node)
  }

  const children = [...kidsOf(nodeId, nodes)]
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  if (children.length === 0) return

  // For goRight: childAnchorX is the left edge of the child column
  // For goLeft:  childAnchorX is the right edge of the child column
  const childAnchorX = goRight ? nodeX + w + getHGap(depth) : nodeX - getHGap(depth)
  const childDepth = depth + 1
  const grid = leafGrid(children, childDepth, nodes, cols)
  if (grid) {
    // Column-major: read down column 1, then column 2
    const top = centerY - grid.totalH / 2
    children.forEach((child, i) => {
      const col = Math.floor(i / grid.rows), row = i % grid.rows
      const colX = goRight ? childAnchorX + col * (grid.colW + WRAP_COL_GAP) : childAnchorX - col * (grid.colW + WRAP_COL_GAP)
      place(child.id, childDepth, colX, top + grid.h / 2 + row * grid.pitch + col * grid.pitch / 2, nodes, result, goRight)
    })
    return
  }
  const totalH = stackH(children, childDepth, nodes, cols)

  let curY = centerY - totalH / 2
  children.forEach((child, i) => {
    const ch = subtreeH(child.id, childDepth, nodes, cols)
    place(child.id, childDepth, childAnchorX, curY + ch / 2, nodes, result, goRight, cols)
    if (i < children.length - 1) curY += ch + gapAfter(children, i, nodes)
  })
}

export function computeMindmapsLayout(nodes: MindmapNode[]): MindmapNode[] {
  const root = nodes.find(n => n.parentId === null)
  if (!root) return nodes

  const l1s = nodes.filter(n => n.parentId === root.id)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))

  // ── Uniform L1 width: all AUTO L1 nodes share the width of the widest one;
  // a manual L1 node keeps the width the user dragged ─────────────────────
  const autoL1s = l1s.filter(n => n.widthMode !== 'manual')
  const l1UniformW = autoL1s.length > 0
    ? Math.max(...autoL1s.map(n => autoWidth(n, 1)))
    : nodeMinWidth(1)
  // Inject uniform width so nodeSize() picks it up via node.width > 0
  const l1Ids = new Set(l1s.map(l => l.id))
  const nodesForLayout = nodes.map(n =>
    (l1Ids.has(n.id) && n.widthMode !== 'manual') ? { ...n, width: l1UniformW } : n
  )

  const ROOT_X = 60
  const centerY = 340
  const { w: rw, h: rh } = nodeSize(root, 0)

  const result: MindmapNode[] = []
  const rootX = root.manuallyPositioned ? root.x : ROOT_X

  // anchorX stays at the original position so L1 column doesn't move
  const anchorX = 200 + rw + (root.branchGap ?? H_GAPS[0])
  const totalH = stackH(l1s, 1, nodesForLayout)
  let curY = centerY - totalH / 2
  l1s.forEach((l1, i) => {
    const h = subtreeH(l1.id, 1, nodesForLayout)
    place(l1.id, 1, anchorX, curY + h / 2, nodesForLayout, result)
    if (i < l1s.length - 1) curY += h + gapAfter(l1s, i, nodesForLayout)
  })

  // Root y always = vertical midpoint of L1 nodes so trunk connects cleanly
  const l1Results = result.filter(n => n.depth === 1)
  const l1MidY = l1Results.length > 0
    ? (Math.min(...l1Results.map(n => n.y + n.height / 2)) + Math.max(...l1Results.map(n => n.y + n.height / 2))) / 2
    : centerY
  result.push({ ...root, x: rootX, y: l1MidY - rh / 2, width: rw, height: rh })

  const placed = new Set(result.map(n => n.id))
  for (const n of nodes) {
    if (!placed.has(n.id)) result.push(n)
  }

  return result
}
