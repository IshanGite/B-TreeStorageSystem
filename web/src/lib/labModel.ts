// ─────────────────────────────────────────────────────────────────────────────
// Lab model: an in-browser B+ tree with a tiny fan-out, written to mirror
// include/b_plus_tree_impl.h step for step (same split point, separator
// copy-up vs push-up, borrow-left-then-right, merge-left-then-right).
// Every operation records a list of frames for step-by-step playback.
// ─────────────────────────────────────────────────────────────────────────────
import type { NodeInfo, Snapshot } from './api';
import type { CanvasMarks } from '../components/TreeCanvas';

interface LNode {
  id: number;
  leaf: boolean;
  keys: number[];
  children: number[];
  parent: number;
  prev: number;
  next: number;
}

export interface Frame {
  snap: Snapshot;
  marks: CanvasMarks;
  text: string;
  op: OpName;
  line: number;
  focus: number[];
}

export type OpName = 'insert' | 'delete' | 'search' | 'range';

export const PSEUDO: Record<OpName, string[]> = {
  insert: [
    'insert(k):',
    '  if root == INVALID: root ← new leaf [k]; return',
    '  leaf ← descend(k)            // child i: sep[i-1] ≤ k < sep[i]',
    '  if k ∈ leaf: reject duplicate',
    '  put k into leaf in sorted position',
    '  if |leaf| ≤ M: done',
    '  split: left ← first ⌊(M+1)/2⌋, right ← rest',
    '  link left ⇄ right in the leaf chain',
    '  sep ← right[0]               // copied up, stays in leaf',
    '  insert (sep, right) into parent',
    '  if |parent| > M: split internal,',
    '        push middle key up (moved, not copied)',
    '  no parent? new root [sep]  → height + 1',
  ],
  delete: [
    'delete(k):',
    '  leaf ← descend(k)',
    '  if k ∉ leaf: return "not present"',
    '  remove k from leaf',
    '  if leaf is root or |leaf| ≥ ⌊(M+1)/2⌋: done',
    '  underflow ▸ left sibling has spare? borrow its last key',
    '            ▸ right sibling has spare? borrow its first key',
    '            ▸ otherwise merge with a sibling,',
    '              drop the separator from the parent',
    '  parent below ⌊M/2⌋ keys? rotate through grandparent',
    '            or merge internal (pull separator down)',
    '  root left with 0 keys? child becomes root → height − 1',
  ],
  search: [
    'search(k):',
    '  node ← root',
    '  while node is internal:',
    '    i ← #{ sep ∈ node : sep ≤ k }',
    '    node ← node.child[i]',
    '  scan leaf for k → hit or miss',
  ],
  range: [
    'range(lo, hi):',
    '  leaf ← descend(lo)',
    '  skip keys < lo',
    '  emit keys ≤ hi',
    '  follow leaf.next →  until a key > hi',
  ],
};

export class LabTree {
  M: number;
  nodes = new Map<number, LNode>();
  root = -1;
  nid = 1;
  frames: Frame[] = [];
  private op: OpName = 'insert';

  constructor(M: number) {
    this.M = M;
  }

  get minLeaf() {
    return Math.floor((this.M + 1) / 2);
  }
  get minInternal() {
    return Math.floor(this.M / 2);
  }

  keys(): number[] {
    const out: number[] = [];
    for (const n of this.nodes.values()) if (n.leaf) out.push(...n.keys);
    return out.sort((a, b) => a - b);
  }

  // ── snapshot / frames ──────────────────────────────────────────────────
  snapshot(): Snapshot {
    const nodes: NodeInfo[] = [];
    if (this.root < 0) return { root: -1, height: 0, nodes };
    const q: [number, number][] = [[this.root, 0]];
    let height = 0;
    while (q.length) {
      const [id, lv] = q.shift()!;
      const n = this.nodes.get(id)!;
      height = Math.max(height, lv + 1);
      nodes.push({
        id,
        parent: n.parent,
        leaf: n.leaf,
        level: lv,
        capacity: this.M,
        prev: n.prev,
        next: n.next,
        keys: n.keys.map(String),
        children: [...n.children],
      });
      for (const c of n.children) q.push([c, lv + 1]);
    }
    return { root: this.root, height, nodes };
  }

  private frame(text: string, line: number, m: Partial<MarkSpec> = {}) {
    const marks: CanvasMarks = {
      nodeClass: new Map(),
      cellClass: new Map(),
      portTaken: new Map(),
      edgeLit: new Set(),
      linkLit: new Set(),
      fresh: new Map(),
      caret: m.caret ?? null,
      probe: null,
    };
    const add = (id: number, c: string) => marks.nodeClass!.set(id, ((marks.nodeClass!.get(id) ?? '') + ' ' + c).trim());
    m.path?.forEach((id, i, arr) => {
      add(id, i === arr.length - 1 ? 'on-path current' : 'on-path');
      if (i + 1 < arr.length) marks.edgeLit!.add(`${id}:${arr[i + 1]}`);
    });
    m.current?.forEach((id) => add(id, 'on-path current'));
    m.added?.forEach((id) => add(id, 'added'));
    m.changed?.forEach((id) => add(id, 'changed'));
    m.bad?.forEach((id) => add(id, 'has-issue'));
    m.ports?.forEach(([id, i]) => marks.portTaken!.set(id, i));
    m.cells?.forEach(([id, i, c]) => {
      if (!marks.cellClass!.has(id)) marks.cellClass!.set(id, new Map());
      marks.cellClass!.get(id)!.set(i, c);
    });
    m.links?.forEach((l) => marks.linkLit!.add(l));
    m.fresh?.forEach(([id, k]) => marks.fresh!.set(id, new Set([String(k)])));
    if (m.probe) marks.probe = { ...m.probe, key: `${this.frames.length}` };
    const focus = [...(m.path ?? []).slice(-2), ...(m.current ?? []), ...(m.added ?? [])];
    this.frames.push({ snap: this.snapshot(), marks, text, op: this.op, line, focus });
  }

  private mk(leaf: boolean, parent = -1): LNode {
    const n: LNode = { id: this.nid++, leaf, keys: [], children: [], parent, prev: -1, next: -1 };
    this.nodes.set(n.id, n);
    return n;
  }
  private N(id: number) {
    return this.nodes.get(id)!;
  }

  /** descent mirroring findLeaf(): child = #keys ≤ k */
  private descend(k: number, lineDescend: number) {
    const path: number[] = [];
    let cur = this.root;
    while (true) {
      const n = this.N(cur);
      path.push(cur);
      if (n.leaf) break;
      let i = 0;
      while (i < n.keys.length && n.keys[i] <= k) i++;
      const cells: [number, number, string][] = [];
      for (let j = 0; j < i; j++) cells.push([cur, j, 'cmp']);
      const why =
        i === 0 ? `${k} < ${n.keys[0]}` : i === n.keys.length ? `${k} ≥ ${n.keys[i - 1]}` : `${n.keys[i - 1]} ≤ ${k} < ${n.keys[i]}`;
      this.frame(`At internal <code>N${cur}</code>: ${why}, so follow child[${i}].`, lineDescend, {
        path: [...path],
        cells,
        ports: [[cur, i]],
        probe: path.length > 1 ? { from: path[path.length - 2], to: cur } : undefined,
      });
      cur = n.children[i];
    }
    return path;
  }

  // ── search ─────────────────────────────────────────────────────────────
  search(k: number) {
    this.op = 'search';
    if (this.root < 0) return this.frame('The tree is empty.', 1);
    this.frame(`Search for <code>${k}</code>, starting at the root.`, 1, { current: [this.root] });
    const path = this.descend(k, 3);
    const leaf = this.N(path[path.length - 1]);
    const i = leaf.keys.findIndex((x) => x >= k);
    const pos = i < 0 ? leaf.keys.length : i;
    const cells: [number, number, string][] = [];
    for (let j = 0; j < pos; j++) cells.push([leaf.id, j, 'cmp']);
    if (leaf.keys[pos] === k) {
      cells.push([leaf.id, pos, 'hit']);
      const probe = path.length > 1 ? { from: path[path.length - 2], to: leaf.id } : undefined;
      this.frame(`Found <code>${k}</code> in leaf <code>N${leaf.id}</code>, slot ${pos}. ${path.length} page${path.length > 1 ? 's' : ''} read.`, 5, {
        path,
        cells,
        probe,
      });
    } else {
      this.frame(`<code>${k}</code> is not in leaf <code>N${leaf.id}</code>. Miss. It would go at slot ${pos}.`, 5, {
        path,
        cells,
        caret: { id: leaf.id, slot: pos },
      });
    }
  }

  range(lo: number, hi: number) {
    this.op = 'range';
    if (this.root < 0) return this.frame('The tree is empty.', 0);
    const path = this.descend(lo, 1);
    let leafId = path[path.length - 1];
    const links: string[] = [];
    const out: number[] = [];
    let visited = [...path];
    while (leafId >= 0) {
      const leaf = this.N(leafId);
      const cells: [number, number, string][] = [];
      let stop = false;
      leaf.keys.forEach((x, j) => {
        if (x < lo) cells.push([leafId, j, 'cmp']);
        else if (x <= hi) {
          cells.push([leafId, j, 'range']);
          out.push(x);
        } else stop = true;
      });
      this.frame(
        stop || leaf.next < 0
          ? `Leaf <code>N${leafId}</code>: ${stop ? `hit a key > ${hi}, stop` : 'end of the chain'}. ${out.length} key${out.length === 1 ? '' : 's'} in range.`
          : `Leaf <code>N${leafId}</code>: emit keys in [${lo}, ${hi}], then follow <code>next</code>.`,
        stop || leaf.next < 0 ? 3 : 4,
        { path: visited, cells, links: [...links] },
      );
      if (stop || leaf.next < 0) break;
      links.push(`${leafId}:${leaf.next}`);
      visited = [...visited, leaf.next];
      leafId = leaf.next;
    }
  }

  // ── insert ─────────────────────────────────────────────────────────────
  insert(k: number) {
    this.op = 'insert';
    if (this.root < 0) {
      const n = this.mk(true);
      n.keys.push(k);
      this.root = n.id;
      this.frame(`Empty tree: allocate leaf <code>N${n.id}</code> as the root and store <code>${k}</code>.`, 1, { added: [n.id], fresh: [[n.id, k]] });
      return;
    }
    this.frame(`Insert <code>${k}</code>: descend from the root to the leaf that owns it.`, 2, { current: [this.root] });
    const path = this.descend(k, 2);
    const leaf = this.N(path[path.length - 1]);
    if (leaf.keys.includes(k)) {
      this.frame(`<code>${k}</code> already exists in <code>N${leaf.id}</code>. Primary keys are unique, so it's rejected.`, 3, {
        path,
        cells: [[leaf.id, leaf.keys.indexOf(k), 'hit']],
      });
      return;
    }
    let pos = 0;
    while (pos < leaf.keys.length && leaf.keys[pos] < k) pos++;
    leaf.keys.splice(pos, 0, k);
    if (leaf.keys.length <= this.M) {
      this.frame(`Put <code>${k}</code> into <code>N${leaf.id}</code> at slot ${pos}. ${leaf.keys.length}/${this.M} keys, no split needed.`, 5, {
        path,
        fresh: [[leaf.id, k]],
        cells: [[leaf.id, pos, 'hit']],
      });
      return;
    }
    this.frame(`<code>N${leaf.id}</code> now holds ${leaf.keys.length} keys, over the limit of ${this.M}. Overflow: the leaf must split.`, 5, {
      path,
      bad: [leaf.id],
      fresh: [[leaf.id, k]],
    });

    // split leaf (mirrors: mid = total/2, right = [mid..])
    const mid = Math.floor(leaf.keys.length / 2);
    const right = this.mk(true, leaf.parent);
    right.keys = leaf.keys.splice(mid);
    right.next = leaf.next;
    right.prev = leaf.id;
    if (leaf.next >= 0) this.N(leaf.next).prev = right.id;
    leaf.next = right.id;
    const sep = right.keys[0];
    this.frame(
      `Split: <code>N${leaf.id}</code> keeps [${leaf.keys.join(', ')}], new leaf <code>N${right.id}</code> gets [${right.keys.join(', ')}] and joins the leaf chain.`,
      7,
      { added: [right.id], changed: [leaf.id], links: [`${leaf.id}:${right.id}`] },
    );
    this.propagate(path.slice(0, -1), leaf.id, right.id, sep);
  }

  private propagate(ancestors: number[], leftId: number, rightId: number, sep: number) {
    while (true) {
      if (!ancestors.length) {
        const root = this.mk(false);
        root.keys = [sep];
        root.children = [leftId, rightId];
        this.N(leftId).parent = root.id;
        this.N(rightId).parent = root.id;
        this.root = root.id;
        this.frame(
          `No parent to absorb <code>${sep}</code>, so allocate a new root <code>N${root.id}</code> = [${sep}]. The tree grows one level, from the top.`,
          12,
          { added: [root.id], fresh: [[root.id, sep]] },
        );
        return;
      }
      const pid = ancestors.pop()!;
      const p = this.N(pid);
      let ki = 0;
      while (ki < p.keys.length && p.keys[ki] < sep) ki++;
      p.keys.splice(ki, 0, sep);
      p.children.splice(ki + 1, 0, rightId);
      this.N(rightId).parent = pid;
      if (p.keys.length <= this.M) {
        this.frame(
          `Copy separator <code>${sep}</code> up into parent <code>N${pid}</code> at slot ${ki}, with a pointer to <code>N${rightId}</code>. Done.`,
          9,
          { changed: [pid], fresh: [[pid, sep]], cells: [[pid, ki, 'hit']] },
        );
        return;
      }
      this.frame(`Parent <code>N${pid}</code> overflows with ${p.keys.length} keys. Split the internal page too.`, 10, {
        bad: [pid],
        fresh: [[pid, sep]],
      });
      const pMid = Math.floor(p.keys.length / 2);
      const promoted = p.keys[pMid];
      const r = this.mk(false, p.parent);
      r.keys = p.keys.splice(pMid + 1);
      p.keys.pop(); // remove promoted
      r.children = p.children.splice(pMid + 1);
      for (const c of r.children) this.N(c).parent = r.id;
      this.frame(
        `<code>N${pid}</code> keeps [${p.keys.join(', ')}], new internal <code>N${r.id}</code> takes [${r.keys.join(', ')}]. Middle key <code>${promoted}</code> moves up (it is not copied, unlike leaf separators).`,
        11,
        { added: [r.id], changed: [pid] },
      );
      leftId = pid;
      rightId = r.id;
      sep = promoted;
    }
  }

  // ── delete ─────────────────────────────────────────────────────────────
  delete(k: number) {
    this.op = 'delete';
    if (this.root < 0) return this.frame('The tree is empty.', 2);
    this.frame(`Delete <code>${k}</code>: descend to its leaf.`, 1, { current: [this.root] });
    const path = this.descend(k, 1);
    const leaf = this.N(path[path.length - 1]);
    const idx = leaf.keys.indexOf(k);
    if (idx < 0) {
      this.frame(`<code>${k}</code> is not in <code>N${leaf.id}</code>. Nothing to delete.`, 2, { path });
      return;
    }
    this.frame(`Found <code>${k}</code> at slot ${idx} of <code>N${leaf.id}</code>.`, 3, { path, cells: [[leaf.id, idx, 'hit']] });
    leaf.keys.splice(idx, 1);
    const ancestors = path.slice(0, -1);

    if (leaf.id === this.root) {
      if (!leaf.keys.length) {
        this.nodes.delete(leaf.id);
        this.root = -1;
        this.frame('The root leaf is now empty. Free it; the tree is empty.', 4);
      } else this.frame(`Removed. The root leaf can hold any number of keys, so we're done.`, 4, { changed: [leaf.id] });
      return;
    }
    if (leaf.keys.length >= this.minLeaf) {
      const extra: Partial<MarkSpec> = { changed: [leaf.id] };
      if (idx === 0 && ancestors.length) {
        const p = this.N(ancestors[ancestors.length - 1]);
        const ci = p.children.indexOf(leaf.id);
        if (ci > 0) {
          p.keys[ci - 1] = leaf.keys[0];
          extra.changed!.push(p.id);
          extra.cells = [[p.id, ci - 1, 'hit']];
        }
      }
      this.frame(
        `Removed. <code>N${leaf.id}</code> still has ${leaf.keys.length} ≥ ${this.minLeaf} keys, so no rebalancing.${idx === 0 ? ' Its first key changed, so the parent separator is refreshed.' : ''}`,
        4,
        extra,
      );
      return;
    }
    this.frame(`<code>N${leaf.id}</code> drops to ${leaf.keys.length} keys, below the minimum of ${this.minLeaf}. Underflow.`, 5, { bad: [leaf.id] });

    const pid = ancestors.pop()!;
    const p = this.N(pid);
    const ci = p.children.indexOf(leaf.id);
    // borrow left
    if (ci > 0) {
      const L = this.N(p.children[ci - 1]);
      if (L.keys.length > this.minLeaf) {
        const b = L.keys.pop()!;
        leaf.keys.unshift(b);
        p.keys[ci - 1] = leaf.keys[0];
        this.frame(`Left sibling <code>N${L.id}</code> has a spare key. Move <code>${b}</code> over and set separator ${ci - 1} of <code>N${pid}</code> to ${b}.`, 5, {
          changed: [L.id, leaf.id, pid],
          fresh: [[leaf.id, b]],
          cells: [[pid, ci - 1, 'hit']],
        });
        return;
      }
    }
    if (ci < p.keys.length) {
      const R = this.N(p.children[ci + 1]);
      if (R.keys.length > this.minLeaf) {
        const b = R.keys.shift()!;
        leaf.keys.push(b);
        p.keys[ci] = R.keys[0];
        this.frame(`Right sibling <code>N${R.id}</code> has a spare key. Move <code>${b}</code> over and set separator ${ci} of <code>N${pid}</code> to ${R.keys[0]}.`, 6, {
          changed: [R.id, leaf.id, pid],
          fresh: [[leaf.id, b]],
          cells: [[pid, ci, 'hit']],
        });
        return;
      }
    }
    // merge
    if (ci > 0) {
      const L = this.N(p.children[ci - 1]);
      L.keys.push(...leaf.keys);
      L.next = leaf.next;
      if (leaf.next >= 0) this.N(leaf.next).prev = L.id;
      const dropped = p.keys.splice(ci - 1, 1)[0];
      p.children.splice(ci, 1);
      this.nodes.delete(leaf.id);
      this.frame(
        `Neither sibling can spare a key. Merge <code>N${leaf.id}</code> into left sibling <code>N${L.id}</code>, free <code>N${leaf.id}</code>, and drop separator ${dropped} from <code>N${pid}</code>.`,
        7,
        { changed: [L.id, pid] },
      );
    } else {
      const R = this.N(p.children[ci + 1]);
      leaf.keys.push(...R.keys);
      leaf.next = R.next;
      if (R.next >= 0) this.N(R.next).prev = leaf.id;
      const dropped = p.keys.splice(ci, 1)[0];
      p.children.splice(ci + 1, 1);
      this.nodes.delete(R.id);
      this.frame(
        `Neither sibling can spare a key. Absorb right sibling <code>N${R.id}</code> into <code>N${leaf.id}</code>, free it, and drop separator ${dropped} from <code>N${pid}</code>.`,
        8,
        { changed: [leaf.id, pid] },
      );
    }
    this.rebalanceInternal(pid, ancestors);
  }

  private rebalanceInternal(curId: number, ancestors: number[]) {
    while (true) {
      const cur = this.N(curId);
      if (curId === this.root) {
        if (cur.keys.length === 0) {
          const nr = cur.children[0];
          this.nodes.delete(curId);
          this.N(nr).parent = -1;
          this.root = nr;
          this.frame(`Root <code>N${curId}</code> has no keys left. Its only child <code>N${nr}</code> becomes the root. Height shrinks by one.`, 11, {
            current: [nr],
          });
        }
        return;
      }
      if (cur.keys.length >= this.minInternal || !ancestors.length) return;
      this.frame(`Internal <code>N${curId}</code> has ${cur.keys.length} keys, below ⌊M/2⌋ = ${this.minInternal}.`, 9, { bad: [curId] });
      const gid = ancestors.pop()!;
      const g = this.N(gid);
      const gi = g.children.indexOf(curId);
      if (gi > 0) {
        const L = this.N(g.children[gi - 1]);
        if (L.keys.length > this.minInternal) {
          const down = g.keys[gi - 1];
          const up = L.keys.pop()!;
          const child = L.children.pop()!;
          cur.keys.unshift(down);
          cur.children.unshift(child);
          this.N(child).parent = curId;
          g.keys[gi - 1] = up;
          this.frame(`Rotate right through <code>N${gid}</code>: ${down} comes down into <code>N${curId}</code>, ${up} goes up from <code>N${L.id}</code>, and one child pointer moves across.`, 9, {
            changed: [L.id, curId, gid],
          });
          return;
        }
      }
      if (gi < g.keys.length) {
        const R = this.N(g.children[gi + 1]);
        if (R.keys.length > this.minInternal) {
          const down = g.keys[gi];
          const up = R.keys.shift()!;
          const child = R.children.shift()!;
          cur.keys.push(down);
          cur.children.push(child);
          this.N(child).parent = curId;
          g.keys[gi] = up;
          this.frame(`Rotate left through <code>N${gid}</code>: ${down} comes down into <code>N${curId}</code>, ${up} goes up from <code>N${R.id}</code>.`, 9, {
            changed: [R.id, curId, gid],
          });
          return;
        }
      }
      if (gi > 0) {
        const L = this.N(g.children[gi - 1]);
        const down = g.keys.splice(gi - 1, 1)[0];
        g.children.splice(gi, 1);
        L.keys.push(down, ...cur.keys);
        for (const c of cur.children) this.N(c).parent = L.id;
        L.children.push(...cur.children);
        this.nodes.delete(curId);
        this.frame(`Merge <code>N${curId}</code> into <code>N${L.id}</code>, pulling separator ${down} down from <code>N${gid}</code>.`, 10, {
          changed: [L.id, gid],
        });
      } else {
        const R = this.N(g.children[gi + 1]);
        const down = g.keys.splice(gi, 1)[0];
        g.children.splice(gi + 1, 1);
        cur.keys.push(down, ...R.keys);
        for (const c of R.children) this.N(c).parent = curId;
        cur.children.push(...R.children);
        this.nodes.delete(R.id);
        this.frame(`Merge <code>N${R.id}</code> into <code>N${curId}</code>, pulling separator ${down} down from <code>N${gid}</code>.`, 10, {
          changed: [curId, gid],
        });
      }
      curId = gid;
    }
  }
}

interface MarkSpec {
  path: number[];
  current: number[];
  added: number[];
  changed: number[];
  bad: number[];
  ports: [number, number][];
  cells: [number, number, string][];
  links: string[];
  fresh: [number, number][];
  caret: { id: number; slot: number } | null;
  probe: { from: number; to: number };
}
