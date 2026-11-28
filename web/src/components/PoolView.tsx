import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type PoolResponse } from '../lib/api';
import { useStore } from '../lib/store';
import { nf, pct } from '../lib/format';
import { keyLiteral, pkName } from '../lib/sqlgen';

export default function PoolView() {
  const selected = useStore((s) => s.selected);
  const tree = useStore((s) => s.tree);
  const results = useStore((s) => s.results);
  const exec = useStore((s) => s.exec);
  const running = useStore((s) => s.running);
  const selectPage = useStore((s) => s.selectPage);
  const [pool, setPool] = useState<PoolResponse | null>(null);
  const prevFrames = useRef<Map<number, number>>(new Map());
  const [changed, setChanged] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    api.pool(selected).then((p) => {
      if (!alive) return;
      const ch = new Set<number>();
      for (const f of p.frames) if (prevFrames.current.size && prevFrames.current.get(f.frame) !== f.pageId) ch.add(f.frame);
      prevFrames.current = new Map(p.frames.map((f) => [f.frame, f.pageId]));
      setChanged(ch);
      setPool(p);
    });
    return () => {
      alive = false;
    };
  }, [selected, tree, results.length]);

  const kinds = useMemo(() => new Map(tree?.snapshot.nodes.map((n) => [n.id, n.leaf ? 'leaf' : 'internal']) ?? []), [tree]);
  const history = useMemo(() => results.filter((r) => r.io && r.table === selected).slice(0, 48).reverse(), [results, selected]);

  if (!pool || !tree) return <div className="view-pad muted">Reading buffer pool…</div>;
  const s = pool.stats;
  const total = s.hits + s.misses;
  const ratio = total ? s.hits / total : 0;
  const used = pool.frames.filter((f) => f.pageId >= 0).length;
  const maxIo = Math.max(1, ...history.map((r) => r.io!.hits + r.io!.misses));
  const R = 30;
  const C = 2 * Math.PI * R;
  const t = tree.schema.name;
  const keys = tree.snapshot.nodes.filter((n) => n.leaf).flatMap((n) => n.keys);
  const someKey = keys[Math.floor(Math.random() * Math.max(1, keys.length))] ?? '1';
  const pages = tree.snapshot.nodes.length;

  return (
    <div className="view-pad">
      <div className="view-head">
        <div>
          <span className="label">PageManager · {pool.size} frames × 4 KiB</span>
          <h2>Buffer pool</h2>
          <p>
            Every page access goes through <code className="mono">pin()</code>. A resident page is a hit. A miss evicts the least-recently-used unpinned
            frame (writing it back first if dirty) and reads the page from disk.
          </p>
        </div>
        <div className="kpis">
          <div className="kpi">
            <div className="ratio">
              <svg className="ratio-ring" viewBox="0 0 72 72">
                <circle cx="36" cy="36" r={R} fill="none" stroke="var(--line-2)" strokeWidth="6" />
                <circle
                  cx="36"
                  cy="36"
                  r={R}
                  fill="none"
                  stroke="var(--new)"
                  strokeWidth="6"
                  strokeDasharray={`${C * ratio} ${C}`}
                  transform="rotate(-90 36 36)"
                  style={{ transition: 'stroke-dasharray .5s' }}
                />
                <text x="36" y="40" textAnchor="middle" fill="var(--fg)" style={{ font: '500 13px var(--mono)' }}>
                  {pct(ratio)}
                </text>
              </svg>
              <div>
                <div className="label">Hit ratio</div>
                <div className="num" style={{ marginTop: 6, color: 'var(--fg-2)', fontSize: 12 }}>
                  {nf.format(s.hits)} / {nf.format(total)}
                </div>
              </div>
            </div>
          </div>
          <div className="kpi">
            <div className="label">Misses</div>
            <div className="v">{nf.format(s.misses)}</div>
          </div>
          <div className="kpi">
            <div className="label">Evictions</div>
            <div className="v">{nf.format(s.evictions)}</div>
          </div>
          <div className="kpi">
            <div className="label">Disk R / W</div>
            <div className="v">
              {nf.format(s.diskReads)}
              <small>/ {nf.format(s.diskWrites)}</small>
            </div>
          </div>
          <div className="kpi">
            <div className="label">Resident</div>
            <div className="v">
              {used}
              <small>/ {pool.size}</small>
            </div>
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        <span className="label" style={{ alignSelf: 'center', marginRight: 4 }}>
          Experiments
        </span>
        <button className="btn sm" disabled={running} onClick={() => exec(`SELECT * FROM ${t} WHERE ${pkName(tree.schema)} = ${keyLiteral(tree.schema, someKey)};`)}>
          Point lookup (hot path)
        </button>
        <button className="btn sm" disabled={running} onClick={() => exec(`SELECT * FROM ${t};`)}>
          Full scan {pages > pool.size ? `(${pages} pages > ${pool.size} frames → evictions)` : ''}
        </button>
      </div>

      <div className="section-title">
        <span className="label">Frames · bar = recency (LRU rank)</span>
      </div>
      <div className="pool-grid">
        {pool.frames.map((f) => {
          const kind = kinds.get(f.pageId) ?? '';
          const empty = f.pageId < 0;
          const heat = f.lruRank < 0 ? 1 : 1 - f.lruRank / pool.size;
          return (
            <button
              key={f.frame}
              className={`frame ${kind}${empty ? ' empty-f' : ''}${changed.has(f.frame) ? ' flash' : ''}`}
              onClick={() => !empty && selectPage(f.pageId)}
              title={empty ? `frame ${f.frame}: empty` : `frame ${f.frame} holds page #${f.pageId} · LRU rank ${f.lruRank}${f.dirty ? ' · dirty' : ''}`}
            >
              <span className="fi">F{String(f.frame).padStart(2, '0')}</span>
              <span className="fp">{empty ? '—' : `#${f.pageId}`}</span>
              {!empty && <span className="heat" style={{ opacity: 0.15 + heat * 0.85, width: `${heat * 100}%` }} />}
              {f.dirty && <span className="dirty" />}
            </button>
          );
        })}
      </div>

      <div className="section-title">
        <span className="label">Per-statement page accesses · last {history.length}</span>
      </div>
      {history.length === 0 ? (
        <div className="muted" style={{ fontSize: 12 }}>
          Run a few queries; each bar shows hits (green) and misses (orange) for one statement.
        </div>
      ) : (
        <>
          <div className="io-history">
            {history.map((r) => (
              <div className="bar" key={r.id} title={`${r.sql}\nhits ${r.io!.hits} · misses ${r.io!.misses}`}>
                <i style={{ height: (r.io!.hits / maxIo) * 88, background: 'var(--new)', opacity: 0.8 }} />
                <i style={{ height: (r.io!.misses / maxIo) * 88, background: 'var(--accent)' }} />
              </div>
            ))}
          </div>
          <div className="payload-legend" style={{ maxWidth: 760 }}>
            <span>older</span>
            <span>max {maxIo} accesses</span>
            <span>newer</span>
          </div>
        </>
      )}
      <p className="explain" style={{ marginTop: 22 }}>
        Each table opens its own <code>PageManager</code> with {pool.size} frames. A point lookup pins one page per level ({tree.snapshot.height}{' '}
        here), so after the first access it stays entirely in memory. A full scan walks every leaf through the sibling chain, and once the tree
        has more pages than frames, LRU evicts the oldest leaves to make room.
      </p>
    </div>
  );
}
