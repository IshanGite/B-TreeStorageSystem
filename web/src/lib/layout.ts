import type { NodeInfo, Snapshot } from './api';

// Geometry of a drawn page card (SVG user units)
export const G = {
  pad: 6,
  headH: 18,
  cellH: 26,
  footH: 8,
  charW: 6.9, // IBM Plex Mono @ 11.5px
  minCell: 28,
  minNode: 84,
  leafGap: 26,
  levelGap: 104,
};
export const NODE_H = G.headH + G.cellH + G.footH;

export interface LaidNode {
  node: NodeInfo;
  x: number; // left
  y: number; // top
  w: number;
  h: number;
  cells: number[]; // cell widths
  cellX: number[]; // cell left offsets (relative to node x)
}

export interface TreeLayout {
  nodes: Map<number, LaidNode>;
  order: LaidNode[]; // BFS order from snapshot
  leaves: LaidNode[]; // left → right
  width: number;
  height: number;
}

export function cellWidth(key: string) {
  return Math.max(G.minCell, Math.ceil(key.length * G.charW + 14));
}

function measure(node: NodeInfo) {
  const cells = node.keys.map(cellWidth);
  const cellX: number[] = [];
  let acc = G.pad;
  for (const c of cells) {
    cellX.push(acc);
    acc += c;
  }
  // header needs room for "#id KIND" on the left and "n/cap" (+ RAM badge) on the right
  const title = String(node.id).length + 1 + (node.leaf ? 4 : 8) + 2 + String(node.keys.length).length + 1 + String(node.capacity).length;
  const headW = Math.ceil(title * 6.1 + 20 + 28);
  const w = Math.max(G.minNode, headW, acc + G.pad);
  return { cells, cellX, w };
}

/** x of child pointer port i, relative to node left */
export function portX(n: LaidNode, i: number) {
  if (n.cells.length === 0) return n.w / 2;
  if (i <= 0) return n.cellX[0];
  if (i >= n.cells.length) return n.cellX[n.cells.length - 1] + n.cells[n.cells.length - 1];
  return n.cellX[i];
}

export function layoutTree(snap: Snapshot): TreeLayout {
  const byId = new Map(snap.nodes.map((n) => [n.id, n]));
  const nodes = new Map<number, LaidNode>();
  const leaves: LaidNode[] = [];

  for (const n of snap.nodes) {
    const m = measure(n);
    nodes.set(n.id, {
      node: n,
      x: 0,
      y: n.level * (NODE_H + G.levelGap),
      w: m.w,
      h: NODE_H,
      cells: m.cells,
      cellX: m.cellX,
    });
  }

  // In-order leaves (DFS following child order)
  const seen = new Set<number>();
  const stack = snap.root >= 0 ? [snap.root] : [];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = byId.get(id);
    if (!n) continue;
    if (n.leaf) leaves.push(nodes.get(id)!);
    else for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }

  let cursor = 0;
  for (const l of leaves) {
    l.x = cursor;
    cursor += l.w + G.leafGap;
  }

  // Internal nodes, deepest level first: centre over children
  const maxLevel = Math.max(0, ...snap.nodes.map((n) => n.level));
  for (let lv = maxLevel; lv >= 0; lv--) {
    const row = snap.nodes.filter((n) => n.level === lv && !n.leaf).map((n) => nodes.get(n.id)!);
    for (const ln of row) {
      const kids = ln.node.children.map((c) => nodes.get(c)).filter(Boolean) as LaidNode[];
      if (!kids.length) continue;
      const first = kids[0];
      const last = kids[kids.length - 1];
      const cx = (first.x + first.w / 2 + last.x + last.w / 2) / 2;
      ln.x = cx - ln.w / 2;
    }
    // resolve overlaps left → right
    row.sort((a, b) => a.x - b.x);
    for (let i = 1; i < row.length; i++) {
      const min = row[i - 1].x + row[i - 1].w + G.leafGap;
      if (row[i].x < min) row[i].x = min;
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  for (const n of nodes.values()) {
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x + n.w);
  }
  if (minX !== Infinity && minX !== 0) for (const n of nodes.values()) n.x -= minX;

  return {
    nodes,
    order: snap.nodes.map((n) => nodes.get(n.id)!),
    leaves,
    width: minX === Infinity ? 0 : maxX - minX,
    height: (maxLevel + 1) * NODE_H + maxLevel * G.levelGap,
  };
}

// ── Diff between two snapshots ─────────────────────────────────────────────
export interface TreeDiff {
  added: Set<number>;
  changed: Set<number>;
  removed: NodeInfo[];
  newKeys: Map<number, Set<string>>; // page → keys that weren't on that page before
  at: number;
}

export function diffSnapshots(prev: Snapshot | null, next: Snapshot): TreeDiff {
  const d: TreeDiff = { added: new Set(), changed: new Set(), removed: [], newKeys: new Map(), at: Date.now() };
  if (!prev) return d;
  const old = new Map(prev.nodes.map((n) => [n.id, n]));
  const cur = new Map(next.nodes.map((n) => [n.id, n]));
  for (const n of next.nodes) {
    const o = old.get(n.id);
    if (!o || o.leaf !== n.leaf) {
      d.added.add(n.id);
      d.newKeys.set(n.id, new Set(n.keys));
      continue;
    }
    const sameKeys = o.keys.length === n.keys.length && o.keys.every((k, i) => k === n.keys[i]);
    const sameKids = o.children.length === n.children.length && o.children.every((c, i) => c === n.children[i]);
    if (!sameKeys || !sameKids) {
      d.changed.add(n.id);
      const before = new Set(o.keys);
      const fresh = new Set(n.keys.filter((k) => !before.has(k)));
      if (fresh.size) d.newKeys.set(n.id, fresh);
    }
  }
  for (const o of prev.nodes) if (!cur.has(o.id)) d.removed.push(o);
  return d;
}
