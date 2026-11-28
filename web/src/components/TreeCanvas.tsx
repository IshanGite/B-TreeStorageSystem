import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { G, NODE_H, portX, type LaidNode, type TreeLayout } from '../lib/layout';

export interface CanvasMarks {
  nodeClass?: Map<number, string>;
  cellClass?: Map<number, Map<number, string>>;
  portTaken?: Map<number, number>;
  edgeLit?: Set<string>; // `${parent}:${child}`
  linkLit?: Set<string>; // `${leaf}:${next}`
  fresh?: Map<number, Set<string>>;
  caret?: { id: number; slot: number } | null;
  probe?: { from: number; to: number; key: string } | null;
  ram?: Set<number>;
}

export type CameraRequest = { cmd: { type: 'fit' } | { type: 'focus'; ids: number[] }; nonce: number } | null;

interface Props {
  layout: TreeLayout;
  marks: CanvasMarks;
  selected: number | null;
  onSelect?: (id: number | null) => void;
  camera: CameraRequest;
  follow?: number[] | null; // ids to keep in view (trace following)
  kindLabel?: (n: LaidNode) => string;
  idLabel?: (id: number) => string;
  insets?: { top: number; bottom: number; left: number; right: number };
  minimap?: boolean;
  children?: ReactNode;
}

interface Pt {
  x: number;
  y: number;
  o: number;
}
interface Cam {
  tx: number;
  ty: number;
  k: number;
}

const ease = (t: number) => 1 - Math.pow(1 - t, 3);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const TWEEN_MS = 680;
const GHOST_MS = 1500;
const LOD_K = 0.42;

export default function TreeCanvas({
  layout,
  marks,
  selected,
  onSelect,
  camera,
  follow,
  kindLabel,
  idLabel = (id) => `#${id}`,
  insets = { top: 70, bottom: 80, left: 24, right: 24 },
  minimap = true,
  children,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [, force] = useReducer((x: number) => x + 1, 0);

  const cam = useRef<Cam>({ tx: 40, ty: 80, k: 1 });
  const camTarget = useRef<Cam | null>(null);
  const tween = useRef<{ from: Map<number, Pt>; start: number } | null>(null);
  const ghosts = useRef<{ n: LaidNode; start: number }[]>([]);
  const prevLayout = useRef<TreeLayout | null>(null);
  const raf = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);

  // ── animation loop (layout tween + camera glide + ghosts) ────────────────
  const loop = useCallback(() => {
    raf.current = null;
    const now = performance.now();
    let more = false;
    if (tween.current && now - tween.current.start < TWEEN_MS) more = true;
    else tween.current = null;
    ghosts.current = ghosts.current.filter((g) => now - g.start < GHOST_MS);
    if (ghosts.current.length) more = true;
    const tgt = camTarget.current;
    if (tgt) {
      const c = cam.current;
      const a = 0.16;
      c.tx += (tgt.tx - c.tx) * a;
      c.ty += (tgt.ty - c.ty) * a;
      c.k += (tgt.k - c.k) * a;
      if (Math.abs(tgt.tx - c.tx) < 0.5 && Math.abs(tgt.ty - c.ty) < 0.5 && Math.abs(tgt.k - c.k) < 0.001) {
        cam.current = { ...tgt };
        camTarget.current = null;
      } else more = true;
    }
    force();
    if (more) raf.current = requestAnimationFrame(loop);
  }, []);
  const kick = useCallback(() => {
    if (raf.current == null) raf.current = requestAnimationFrame(loop);
  }, [loop]);
  useEffect(() => () => void (raf.current != null && cancelAnimationFrame(raf.current)), []);

  // ── size ─────────────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // ── layout transitions ───────────────────────────────────────────────────
  useLayoutEffect(() => {
    const prev = prevLayout.current;
    if (prev && prev !== layout) {
      const now = performance.now();
      const from = new Map<number, Pt>();
      for (const [id, ln] of layout.nodes) {
        const p = prev.nodes.get(id);
        if (p) {
          from.set(id, { x: p.x, y: p.y, o: 1 });
          continue;
        }
        // A brand-new page slides out of the page it split from.
        const origin =
          (ln.node.prev >= 0 && prev.nodes.get(ln.node.prev)) ||
          (ln.node.children.length && prev.nodes.get(ln.node.children[0])) ||
          (ln.node.parent >= 0 && prev.nodes.get(ln.node.parent)) ||
          null;
        from.set(id, origin ? { x: origin.x, y: origin.y, o: 0 } : { x: ln.x, y: ln.y - 24, o: 0 });
      }
      for (const [id, p] of prev.nodes) if (!layout.nodes.has(id)) ghosts.current.push({ n: p, start: now });
      tween.current = { from, start: now };
      kick();
    }
    prevLayout.current = layout;
  }, [layout, kick]);

  // ── camera helpers ───────────────────────────────────────────────────────
  const boundsOf = useCallback(
    (ids?: number[]) => {
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      const list = ids ? (ids.map((i) => layout.nodes.get(i)).filter(Boolean) as LaidNode[]) : [...layout.nodes.values()];
      for (const n of list) {
        x0 = Math.min(x0, n.x);
        y0 = Math.min(y0, n.y);
        x1 = Math.max(x1, n.x + n.w);
        y1 = Math.max(y1, n.y + n.h);
      }
      return x0 === Infinity ? null : { x0, y0, x1, y1 };
    },
    [layout],
  );

  const camFor = useCallback(
    (b: { x0: number; y0: number; x1: number; y1: number }, maxK: number, minK = 0.04) => {
      const aw = Math.max(50, size.w - insets.left - insets.right);
      const ah = Math.max(50, size.h - insets.top - insets.bottom);
      const k = clamp(Math.min(aw / (b.x1 - b.x0 || 1), ah / (b.y1 - b.y0 || 1)), minK, maxK);
      const cx = (b.x0 + b.x1) / 2;
      const cy = (b.y0 + b.y1) / 2;
      return { k, tx: insets.left + aw / 2 - cx * k, ty: insets.top + ah / 2 - cy * k };
    },
    [size, insets.left, insets.right, insets.top, insets.bottom],
  );

  // Fit everything; if that would be unreadably small, show the top of the
  // tree at a floor zoom centred on the root and let the minimap do the rest.
  const fitCam = useCallback((): Cam | null => {
    const b = boundsOf();
    if (!b) return null;
    const c = camFor(b, 1.25);
    const FLOOR = 0.3;
    if (c.k >= FLOOR) return c;
    const rootNode = layout.order[0];
    const aw = Math.max(50, size.w - insets.left - insets.right);
    const cx = rootNode ? rootNode.x + rootNode.w / 2 : (b.x0 + b.x1) / 2;
    return { k: FLOOR, tx: insets.left + aw / 2 - cx * FLOOR, ty: insets.top + 10 - b.y0 * FLOOR };
  }, [boundsOf, camFor, layout, size.w, insets.left, insets.right, insets.top]);

  const fitK = useCallback(() => {
    const b = boundsOf();
    return b ? camFor(b, 1.25).k : 1;
  }, [boundsOf, camFor]);

  const glide = useCallback(
    (c: Cam) => {
      camTarget.current = c;
      kick();
    },
    [kick],
  );

  useEffect(() => {
    if (!camera) return;
    if (camera.cmd.type === 'fit') {
      const c = fitCam();
      if (c) {
        // first fit after mount: jump, later fits: glide
        if (!prevLayout.current || layout.nodes.size < 2) cam.current = c;
        glide(c);
      }
    } else {
      const b = boundsOf(camera.cmd.ids);
      if (b) {
        const pad = 140;
        glide(camFor({ x0: b.x0 - pad, y0: b.y0 - pad, x1: b.x1 + pad, y1: b.y1 + pad }, 1.15, Math.min(0.5, fitK())));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera?.nonce]);

  // Follow a trace: if the whole tree is readable, stay; otherwise track the probe.
  const followKey = follow?.join(',') ?? '';
  useEffect(() => {
    if (!follow || !follow.length) return;
    if (fitK() >= 0.72) {
      const b = boundsOf();
      if (b) glide(camFor(b, 1.25));
      return;
    }
    const b = boundsOf(follow);
    if (!b) return;
    const padX = 160;
    const padY = 120;
    glide(camFor({ x0: b.x0 - padX, y0: b.y0 - padY, x1: b.x1 + padX, y1: b.y1 + padY }, 1.05, 0.55));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followKey]);

  // ── pan / zoom input ─────────────────────────────────────────────────────
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ x: number; y: number; moved: number; pinch?: number; page: number | null } | null>(null);

  const onWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();
      camTarget.current = null;
      const rect = wrapRef.current!.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const c = cam.current;
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > Math.abs(e.deltaX) * 1.2) {
        const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016));
        const k = clamp(c.k * factor, 0.03, 3);
        c.tx = mx - ((mx - c.tx) * k) / c.k;
        c.ty = my - ((my - c.ty) * k) / c.k;
        c.k = k;
      } else {
        c.tx -= e.deltaX;
        c.ty -= e.deltaY;
      }
      force();
    },
    [],
  );
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onWheel]);

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as Element).closest('[data-noclick]')) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    camTarget.current = null;
    // pointer capture retargets pointerup to the <svg>, so remember the page now
    const hit = (e.target as Element).closest('[data-page]');
    drag.current = { x: e.clientX, y: e.clientY, moved: 0, page: hit ? Number(hit.getAttribute('data-page')) : null };
    if (ptrs.current.size === 2) {
      const [a, b] = [...ptrs.current.values()];
      drag.current.pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current || !ptrs.current.has(e.pointerId)) return;
    const prev = ptrs.current.get(e.pointerId)!;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const c = cam.current;
    if (ptrs.current.size === 2 && drag.current.pinch) {
      const [a, b] = [...ptrs.current.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const rect = wrapRef.current!.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - rect.left;
      const my = (a.y + b.y) / 2 - rect.top;
      const k = clamp((c.k * d) / drag.current.pinch, 0.03, 3);
      c.tx = mx - ((mx - c.tx) * k) / c.k;
      c.ty = my - ((my - c.ty) * k) / c.k;
      c.k = k;
      drag.current.pinch = d;
      drag.current.moved += 10;
    } else {
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      c.tx += dx;
      c.ty += dy;
      drag.current.moved += Math.abs(dx) + Math.abs(dy);
    }
    force();
  };
  const onPointerUp = (e: React.PointerEvent) => {
    ptrs.current.delete(e.pointerId);
    const d = drag.current;
    if (ptrs.current.size === 0) {
      drag.current = null;
      setDragging(false);
      if (d && d.moved < 5 && onSelect) onSelect(d.page);
    }
  };

  const zoomBy = (f: number) => {
    const c = camTarget.current ?? cam.current;
    const mx = size.w / 2;
    const my = size.h / 2;
    const k = clamp(c.k * f, 0.03, 3);
    glide({ k, tx: mx - ((mx - c.tx) * k) / c.k, ty: my - ((my - c.ty) * k) / c.k });
  };

  // ── render ───────────────────────────────────────────────────────────────
  const now = performance.now();
  const tw = tween.current;
  const te = tw ? ease(clamp((now - tw.start) / TWEEN_MS, 0, 1)) : 1;
  const pos = (ln: LaidNode): Pt => {
    const f = tw?.from.get(ln.node.id);
    if (!f) return { x: ln.x, y: ln.y, o: 1 };
    return { x: f.x + (ln.x - f.x) * te, y: f.y + (ln.y - f.y) * te, o: f.o + (1 - f.o) * te };
  };

  const c = cam.current;
  const lod = c.k < LOD_K;
  const lodH = Math.min(NODE_H + G.levelGap * 0.55, Math.max(NODE_H, 20 / c.k));
  const view = { x0: -c.tx / c.k - 60, y0: -c.ty / c.k - 60, x1: (size.w - c.tx) / c.k + 60, y1: (size.h - c.ty) / c.k + 60 };
  const visible = (p: Pt, w: number, h: number) => p.x + w >= view.x0 && p.x <= view.x1 && p.y + h >= view.y0 && p.y <= view.y1;

  const P = new Map<number, Pt>();
  for (const ln of layout.order) P.set(ln.node.id, pos(ln));

  const edges: ReactNode[] = [];
  const litEdges: ReactNode[] = [];
  for (const ln of layout.order) {
    if (ln.node.leaf) continue;
    const pp = P.get(ln.node.id)!;
    ln.node.children.forEach((cid, i) => {
      const ch = layout.nodes.get(cid);
      if (!ch) return;
      const cp = P.get(cid)!;
      const x1 = pp.x + portX(ln, i);
      const y1 = pp.y + G.headH + G.cellH;
      const x2 = cp.x + ch.w / 2;
      const y2 = cp.y;
      if (Math.max(x1, x2) < view.x0 || Math.min(x1, x2) > view.x1 || y2 < view.y0 || y1 > view.y1) return;
      const my = (y1 + y2) / 2;
      const d = `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}`;
      const key = `${ln.node.id}:${cid}`;
      const lit = marks.edgeLit?.has(key);
      const el = <path key={key} d={d} className={`edge${lit ? ' on-path' : ''}`} opacity={Math.min(pp.o, cp.o)} />;
      (lit ? litEdges : edges).push(el);
    });
  }

  const links: ReactNode[] = [];
  for (let i = 0; i < layout.leaves.length; i++) {
    const a = layout.leaves[i];
    if (a.node.next < 0) continue;
    const b = layout.nodes.get(a.node.next);
    if (!b) continue;
    const ap = P.get(a.node.id)!;
    const bp = P.get(b.node.id)!;
    const y = ap.y + G.headH + G.cellH / 2;
    const x1 = ap.x + a.w;
    const x2 = bp.x;
    if (Math.max(x1, x2) < view.x0 || Math.min(x1, x2) > view.x1 || y < view.y0 || y > view.y1) continue;
    const key = `${a.node.id}:${b.node.id}`;
    const adjacent = layout.leaves[i + 1] === b && x2 > x1;
    const d = adjacent
      ? `M${x1 + 2},${y} L${x2 - 4},${bp.y + G.headH + G.cellH / 2}`
      : `M${x1},${y} C${x1 + 40},${y + 90} ${x2 - 40},${bp.y + 90} ${x2},${bp.y + G.headH + G.cellH / 2}`;
    links.push(
      <path key={key} d={d} className={`link${marks.linkLit?.has(key) ? ' on-path' : ''}`} markerEnd="url(#arrow)" opacity={Math.min(ap.o, bp.o)} />,
    );
  }

  const renderNode = (ln: LaidNode, p: Pt, ghost = false, ghostO = 1) => {
    const n = ln.node;
    const cls = ghost ? '' : marks.nodeClass?.get(n.id) ?? '';
    const cellCls = ghost ? undefined : marks.cellClass?.get(n.id);
    const fresh = ghost ? undefined : marks.fresh?.get(n.id);
    const fillW = ((ln.w - G.pad * 2) * Math.min(1, n.keys.length / Math.max(1, n.capacity)));
    const kind = kindLabel ? kindLabel(ln) : n.leaf ? 'LEAF' : 'INTERNAL';
    const sel = selected === n.id && !ghost;
    const taken = marks.portTaken?.get(n.id);
    const ram = marks.ram?.has(n.id);
    // cull cells for very wide pages
    const cx0 = view.x0 - p.x;
    const cx1 = view.x1 - p.x;
    return (
      <g
        key={(ghost ? 'ghost-' : '') + n.id}
        transform={`translate(${p.x},${p.y})`}
        opacity={ghost ? ghostO : p.o}
        className={`pg ${n.leaf ? 'leaf' : 'internal'} ${cls}${sel ? ' selected' : ''}${ghost ? ' ghost' : ''}`}
        data-page={ghost ? undefined : n.id}
        style={{ cursor: ghost ? undefined : 'pointer' }}
      >
        <rect className="pg-body" width={ln.w} height={lod ? lodH : ln.h} rx={lod ? 2 / c.k : 3} />
        {!lod && (
          <>
            <rect className="pg-head" x={0.5} y={0.5} width={ln.w - 1} height={G.headH - 0.5} rx={2.5} />
            <rect className="pg-tab" x={0.5} y={0.5} width={3} height={G.headH - 0.5} />
            <text className="pg-title" x={10} y={12.5}>
              <tspan className="id">{idLabel(n.id)}</tspan>
              <tspan dx={6}>{kind}</tspan>
            </text>
            <text className="pg-title" x={ln.w - 7} y={12.5} textAnchor="end">
              {n.keys.length}/{n.capacity}
            </text>
            {ram && (
              <g transform={`translate(${ln.w - 7 - (String(n.keys.length).length + String(n.capacity).length + 1) * 6 - 26},4)`}>
                <rect className="pg-ram" width={20} height={10} rx={2} />
                <text className="pg-ram-t" x={10} y={7.6} textAnchor="middle">
                  RAM
                </text>
              </g>
            )}
            {n.keys.map((k, i) => {
              const x = ln.cellX[i];
              const w = ln.cells[i];
              if (x + w < cx0 || x > cx1) return null;
              const cc = cellCls?.get(i) ?? '';
              const isHit = cc.includes('hit');
              return (
                <g key={i}>
                  <rect className={`pg-cell ${cc}`} x={x} y={G.headH} width={w} height={G.cellH} />
                  {i > 0 && <line className="pg-cell-div" x1={x} x2={x} y1={G.headH + 5} y2={G.headH + G.cellH - 5} />}
                  <text
                    className={`pg-key${isHit ? ' hit' : ''}${fresh?.has(k) ? ' fresh' : ''}`}
                    x={x + w / 2}
                    y={G.headH + G.cellH / 2 + 4}
                    textAnchor="middle"
                  >
                    {k}
                  </text>
                </g>
              );
            })}
            {n.keys.length === 0 && (
              <text className="pg-title" x={ln.w / 2} y={G.headH + G.cellH / 2 + 4} textAnchor="middle">
                EMPTY
              </text>
            )}
            {!n.leaf &&
              n.children.map((_, i) => {
                const x = portX(ln, i);
                if (x < cx0 || x > cx1) return null;
                return <circle key={'p' + i} className={`pg-port${taken === i ? ' taken' : ''}`} cx={x} cy={G.headH + G.cellH} r={taken === i ? 3.2 : 2.2} />;
              })}
            {marks.caret && marks.caret.id === n.id && !ghost && (
              <line
                className="insert-caret"
                x1={marks.caret.slot >= n.keys.length ? ln.w - G.pad : ln.cellX[marks.caret.slot] ?? G.pad}
                x2={marks.caret.slot >= n.keys.length ? ln.w - G.pad : ln.cellX[marks.caret.slot] ?? G.pad}
                y1={G.headH + 3}
                y2={G.headH + G.cellH - 3}
              />
            )}
          </>
        )}
        {lod && (
          <>
            <rect className="pg-tab" x={0} y={0} width={3 / c.k} height={lodH} />
            {cellCls &&
              [...cellCls.entries()].map(([i, cc]) =>
                ln.cellX[i] !== undefined && /hit|range/.test(cc) ? (
                  <rect key={i} className={`pg-cell ${cc}`} x={ln.cellX[i]} y={0} width={ln.cells[i]} height={lodH} />
                ) : null,
              )}
            {ln.w * c.k > 46 && (
              <text className="pg-title" x={7 / c.k} y={lodH / 2 + 3.6 / c.k} style={{ fontSize: 10 / c.k }}>
                <tspan className="id">{idLabel(n.id)}</tspan>
                {ln.w * c.k > 110 && n.keys.length > 0 && (
                  <tspan dx={6 / c.k}>{n.keys.length > 1 ? `${n.keys[0]}–${n.keys[n.keys.length - 1]}` : n.keys[0]}</tspan>
                )}
              </text>
            )}
          </>
        )}
        <rect className="pg-fill-bg" x={G.pad} y={(lod ? lodH : ln.h) - 6} width={ln.w - G.pad * 2} height={lod ? 2 / c.k : 2.5} rx={1} />
        <rect className="pg-fill" x={G.pad} y={(lod ? lodH : ln.h) - 6} width={fillW} height={lod ? 2 / c.k : 2.5} rx={1} />
      </g>
    );
  };

  const nodes: ReactNode[] = [];
  for (const ln of layout.order) {
    const p = P.get(ln.node.id)!;
    if (!visible(p, ln.w, ln.h)) continue;
    nodes.push(renderNode(ln, p));
  }
  const ghostEls = ghosts.current.map((g) => {
    const t = clamp((now - g.start) / GHOST_MS, 0, 1);
    return renderNode(g.n, { x: g.n.x, y: g.n.y, o: 1 }, true, 1 - t * t);
  });

  // probe dot travelling along the edge / link it just took
  let probe: ReactNode = null;
  if (marks.probe) {
    const a = layout.nodes.get(marks.probe.from);
    const b = layout.nodes.get(marks.probe.to);
    if (a && b) {
      const ap = P.get(a.node.id)!;
      const bp = P.get(b.node.id)!;
      let d: string;
      if (a.node.leaf) {
        const y1 = ap.y + G.headH + G.cellH / 2;
        d = `M${ap.x + a.w},${y1} L${bp.x},${bp.y + G.headH + G.cellH / 2}`;
      } else {
        const idx = a.node.children.indexOf(b.node.id);
        const x1 = ap.x + portX(a, Math.max(0, idx));
        const y1 = ap.y + G.headH + G.cellH;
        const x2 = bp.x + b.w / 2;
        const my = (y1 + bp.y) / 2;
        d = `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${bp.y}`;
      }
      probe = (
        <circle key={marks.probe.key} r={4.5} className="probe">
          <animateMotion dur="0.34s" fill="freeze" path={d} calcMode="spline" keySplines="0.3 0 0.2 1" keyTimes="0;1" />
        </circle>
      );
    }
  }

  return (
    <div ref={wrapRef} style={{ position: 'absolute', inset: 0 }}>
      <svg
        className={`tree-svg${dragging ? ' dragging' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <defs>
          <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0.5 L7.5,4 L0,7.5 z" fill="var(--leaf)" />
          </marker>
        </defs>
        <g transform={`translate(${c.tx},${c.ty}) scale(${c.k})`}>
          <g>{edges}</g>
          <g>{litEdges}</g>
          <g>{links}</g>
          <g>{ghostEls}</g>
          <g>{nodes}</g>
          {probe}
        </g>
      </svg>
      {minimap && layout.nodes.size > 0 && (
        <Minimap layout={layout} cam={c} size={size} onJump={(wx, wy) => glide({ k: c.k, tx: size.w / 2 - wx * c.k, ty: size.h / 2 - wy * c.k })} />
      )}
      <ZoomControls onIn={() => zoomBy(1.35)} onOut={() => zoomBy(1 / 1.35)} onFit={() => { const f = fitCam(); if (f) glide(f); }} k={c.k} />
      {children}
    </div>
  );
}

function ZoomControls({ onIn, onOut, onFit, k }: { onIn: () => void; onOut: () => void; onFit: () => void; k: number }) {
  return (
    <div className="toolcluster" style={{ position: 'absolute', right: 12, top: 12, zIndex: 4 }} data-noclick>
      <button className="btn ghost sm icon" onClick={onOut} title="Zoom out">
        −
      </button>
      <span className="num" style={{ fontSize: 11, color: 'var(--fg-3)', width: 38, textAlign: 'center' }}>
        {Math.round(k * 100)}%
      </span>
      <button className="btn ghost sm icon" onClick={onIn} title="Zoom in">
        +
      </button>
      <span className="sep" />
      <button className="btn ghost sm" onClick={onFit} title="Fit tree (F)">
        Fit
      </button>
    </div>
  );
}

function Minimap({
  layout,
  cam,
  size,
  onJump,
}: {
  layout: TreeLayout;
  cam: Cam;
  size: { w: number; h: number };
  onJump: (wx: number, wy: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const W = 200;
  const H = 76;
  const pad = 6;
  const sx = (W - pad * 2) / Math.max(1, layout.width);
  const sy = (H - pad * 2) / Math.max(1, layout.height);
  const s = Math.min(sx, sy * 4);
  const sY = Math.min(sy, s * 6);
  const ox = (W - layout.width * s) / 2;
  const oy = (H - layout.height * sY) / 2;

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr;
    cv.height = H * dpr;
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const css = getComputedStyle(document.documentElement);
    const leaf = css.getPropertyValue('--leaf').trim();
    const internal = css.getPropertyValue('--internal').trim();
    for (const n of layout.order) {
      g.fillStyle = n.node.leaf ? leaf : internal;
      g.globalAlpha = n.node.leaf ? 0.55 : 0.85;
      g.fillRect(ox + n.x * s, oy + n.y * sY, Math.max(1, n.w * s), Math.max(2, n.h * sY));
    }
    g.globalAlpha = 1;
    g.strokeStyle = css.getPropertyValue('--accent').trim();
    g.lineWidth = 1;
    const vx = (-cam.tx / cam.k) * s + ox;
    const vy = (-cam.ty / cam.k) * sY + oy;
    g.strokeRect(vx, vy, (size.w / cam.k) * s, (size.h / cam.k) * sY);
  });

  const jump = (e: React.PointerEvent) => {
    if (e.buttons !== 1 && e.type !== 'pointerdown') return;
    const r = ref.current!.getBoundingClientRect();
    onJump((e.clientX - r.left - ox) / s, (e.clientY - r.top - oy) / sY);
  };
  return (
    <div className="minimap" data-noclick>
      <canvas ref={ref} style={{ width: W, height: H }} onPointerDown={jump} onPointerMove={jump} />
    </div>
  );
}
