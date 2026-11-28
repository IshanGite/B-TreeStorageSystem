import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, type DiskPage, type DiskResponse } from '../lib/api';
import { useStore } from '../lib/store';
import { fmtBytes, nf, pageOffset, pct } from '../lib/format';

const CELL = 26;
const GAP = 4;

export default function DiskView() {
  const selected = useStore((s) => s.selected);
  const tree = useStore((s) => s.tree);
  const selectedPage = useStore((s) => s.selectedPage);
  const selectPage = useStore((s) => s.selectPage);
  const [disk, setDisk] = useState<DiskResponse | null>(null);
  const [tip, setTip] = useState<{ p: DiskPage; x: number; y: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(20);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    api.disk(selected).then((d) => alive && setDisk(d));
    return () => {
      alive = false;
    };
  }, [selected, tree]);

  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCols(Math.max(1, Math.floor((el.clientWidth + GAP) / (CELL + GAP)))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [disk === null]);

  const cap = tree?.layout;
  const stats = useMemo(() => {
    if (!disk) return null;
    const c = { leaf: 0, internal: 0, free: 0, orphan: 0, header: 0 };
    let keys = 0;
    for (const p of disk.pages) {
      c[p.kind]++;
      if (p.kind === 'leaf') keys += p.numKeys;
    }
    const fill = c.leaf && cap ? keys / (c.leaf * cap.leaf.maxKeys) : 0;
    return { ...c, fill };
  }, [disk, cap]);

  const center = (id: number) => ({ x: (id % cols) * (CELL + GAP) + CELL / 2, y: Math.floor(id / cols) * (CELL + GAP) + CELL / 2 });
  const freeArcs = useMemo(() => {
    if (!disk) return [];
    const byId = new Map(disk.pages.map((p) => [p.id, p]));
    const arcs: string[] = [];
    let f = disk.freeListHead;
    const seen = new Set<number>();
    while (f >= 0 && !seen.has(f)) {
      seen.add(f);
      const p = byId.get(f);
      if (!p || p.nextFree < 0) break;
      const a = center(f);
      const b = center(p.nextFree);
      const mx = (a.x + b.x) / 2;
      const my = Math.min(a.y, b.y) - 18 - Math.min(60, Math.abs(a.x - b.x) * 0.15 + Math.abs(a.y - b.y) * 0.3);
      arcs.push(`M${a.x},${a.y - 8} Q${mx},${my} ${b.x},${b.y - 8}`);
      f = p.nextFree;
    }
    return arcs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disk, cols]);

  if (!disk || !stats || !cap) return <div className="view-pad muted">Reading tree.db…</div>;

  const rows = Math.ceil(disk.pages.length / cols);
  const maxFor = (p: DiskPage) => (p.kind === 'leaf' ? cap.leaf.maxKeys : cap.internal.maxKeys);

  return (
    <div className="view-pad">
      <div className="view-head">
        <div>
          <span className="label">data/{selected}/tree.db</span>
          <h2>On-disk page map</h2>
          <p>
            Every 4 KiB page in the file, in file order. Page 0 is the header. Freed pages form a linked free list (dashed arcs) that{' '}
            <code className="mono">allocatePage()</code> reuses before it grows the file.
          </p>
        </div>
        <div className="kpis">
          <div className="kpi">
            <div className="label">File</div>
            <div className="v">{fmtBytes(disk.fileBytes)}</div>
          </div>
          <div className="kpi">
            <div className="label">Pages</div>
            <div className="v">{nf.format(disk.numPages)}</div>
          </div>
          <div className="kpi">
            <div className="label">Leaf / int</div>
            <div className="v">
              {stats.leaf}
              <small>/ {stats.internal}</small>
            </div>
          </div>
          <div className="kpi">
            <div className="label">Free</div>
            <div className="v" style={{ color: stats.free ? 'var(--fg)' : 'var(--fg-3)' }}>
              {stats.free}
              <small>{pct(stats.free / Math.max(1, disk.numPages - 1))}</small>
            </div>
          </div>
          <div className="kpi">
            <div className="label">Leaf fill</div>
            <div className="v">{pct(stats.fill)}</div>
          </div>
          {stats.orphan > 0 && (
            <div className="kpi">
              <div className="label" style={{ color: 'var(--danger)' }}>
                Leaked
              </div>
              <div className="v" style={{ color: 'var(--danger)' }}>
                {stats.orphan}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="legend" style={{ flexDirection: 'row', gap: 16, marginBottom: 14, flexWrap: 'wrap' }}>
        <span>
          <i style={{ background: 'var(--accent)' }} /> header
        </span>
        <span>
          <i style={{ background: 'var(--internal)' }} /> internal
        </span>
        <span>
          <i style={{ background: 'var(--leaf)' }} /> leaf (height = fill)
        </span>
        <span>
          <i style={{ background: 'repeating-linear-gradient(135deg, var(--panel) 0 2px, var(--line-3) 2px 3px)' }} /> free
        </span>
        <span>
          <i style={{ background: 'var(--danger-wash)', border: '1px solid var(--danger)' }} /> leaked (unreachable, not free)
        </span>
        <span>R = root</span>
      </div>

      <div style={{ position: 'relative' }}>
        <div className="disk-grid" ref={gridRef}>
          {disk.pages.map((p) => (
            <button
              key={p.id}
              className={`dcell ${p.kind}${p.id === disk.root ? ' root' : ''}${p.id === selectedPage ? ' sel' : ''}`}
              onClick={() => selectPage(p.id)}
              onMouseEnter={(e) => setTip({ p, x: e.clientX, y: e.clientY })}
              onMouseMove={(e) => setTip({ p, x: e.clientX, y: e.clientY })}
              onMouseLeave={() => setTip(null)}
              aria-label={`page ${p.id} ${p.kind}`}
            >
              {(p.kind === 'leaf' || p.kind === 'internal') && (
                <span className="fillv" style={{ height: `${Math.max(8, (p.numKeys / maxFor(p)) * 100)}%`, opacity: p.kind === 'internal' ? 0.85 : undefined }} />
              )}
              {p.kind !== 'header' && p.id !== disk.root && <span className="pid">{p.id}</span>}
            </button>
          ))}
        </div>
        <svg className="free-svg" width={cols * (CELL + GAP)} height={rows * (CELL + GAP)}>
          {freeArcs.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </svg>
      </div>

      {tip && (
        <div className="tooltip" style={{ left: tip.x + 14, top: tip.y + 14 }}>
          <b>page #{tip.p.id}</b> · {tip.p.kind}
          <br />
          offset {pageOffset(tip.p.id)}
          {(tip.p.kind === 'leaf' || tip.p.kind === 'internal') && (
            <>
              <br />
              {tip.p.numKeys} / {maxFor(tip.p)} keys
            </>
          )}
          {tip.p.kind === 'free' && (
            <>
              <br />
              next free → {tip.p.nextFree < 0 ? 'end' : '#' + tip.p.nextFree}
            </>
          )}
        </div>
      )}
    </div>
  );
}
