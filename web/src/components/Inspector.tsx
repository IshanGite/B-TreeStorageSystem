import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type PageResponse } from '../lib/api';
import { useStore } from '../lib/store';
import { byteInfo, hexToBytes, REGION_CLASS, REGION_COLOR, regionBytes, regionMap, type Region } from '../lib/regions';
import { hex, pageOffset } from '../lib/format';
import { IX } from './Icons';

export default function Inspector() {
  const open = useStore((s) => s.inspectorOpen);
  const toggle = useStore((s) => s.toggleInspector);
  const selected = useStore((s) => s.selected);
  const pageId = useStore((s) => s.selectedPage);
  const tree = useStore((s) => s.tree);
  const selectPage = useStore((s) => s.selectPage);
  const validation = useStore((s) => s.validation);
  const [page, setPage] = useState<PageResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hoverOff, setHoverOff] = useState<number | null>(null);
  const [jump, setJump] = useState<{ off: number; n: number } | null>(null);

  useEffect(() => {
    setErr(null);
    if (!selected || pageId === null) {
      setPage(null);
      return;
    }
    let alive = true;
    api
      .page(selected, pageId)
      .then((p) => alive && setPage(p))
      .catch((e) => alive && setErr(String(e.message ?? e)));
    return () => {
      alive = false;
    };
  }, [selected, pageId, tree]);

  const layout = tree?.layout;
  const bytes = useMemo(() => (page ? hexToBytes(page.hex) : null), [page]);
  const numKeys = page?.header.numKeys ?? 0;
  const kind = page?.kind ?? 'unknown';
  const map = useMemo(() => (page && layout ? regionMap(kind, numKeys, layout) : null), [page, layout, kind, numKeys]);
  const counts = useMemo(() => (map ? regionBytes(map) : null), [map]);
  const node = tree?.snapshot.nodes.find((n) => n.id === pageId);
  const issues = validation?.issues.filter((i) => i.pageId === pageId) ?? [];

  if (!open) return <aside className="inspector closed" />;

  const capacity = kind === 'leaf' ? layout?.leaf.maxKeys ?? 0 : layout?.internal.maxKeys ?? 0;

  return (
    <aside className="inspector">
      <div className="insp-head">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="label">Page inspector</span>
          <button className="btn ghost sm icon" onClick={() => toggle(false)} title="Close inspector">
            <IX size={12} />
          </button>
        </div>
        {page && (
          <div className="insp-title">
            <h2>#{page.id}</h2>
            <span className={`kind-tag ${kind}`}>{kind}</span>
            <span className="num muted" style={{ marginLeft: 'auto', fontSize: 11 }}>
              file offset {pageOffset(page.id)}
            </span>
          </div>
        )}
      </div>

      {!page && (
        <div className="insp-empty">
          <h3>{err ? 'Could not read page' : 'Select a page'}</h3>
          {err ? (
            <p>{err}</p>
          ) : (
            <>
              <p style={{ margin: 0 }}>Click any page in the tree or disk map. You get the raw 4096 bytes and what they mean.</p>
              <ul>
                <li>PageHeader fields and sibling links</li>
                <li>Every key slot, decoded rows</li>
                <li>A byte map of how full the page is</li>
                <li>A hex dump, coloured by region</li>
              </ul>
            </>
          )}
        </div>
      )}

      {page && layout && bytes && map && counts && (
        <div className="insp-scroll">
          {issues.length > 0 && (
            <div className="insp-sec" style={{ background: 'var(--danger-wash)' }}>
              <div className="label" style={{ color: 'var(--danger)' }}>
                Integrity · {issues.length} issue{issues.length > 1 ? 's' : ''}
              </div>
              {issues.slice(0, 6).map((i, k) => (
                <div key={k} className="mono" style={{ fontSize: 11.5, color: 'var(--fg-2)', marginTop: 4 }}>
                  <span style={{ color: i.severity === 'error' ? 'var(--danger)' : 'var(--internal)' }}>{i.check}</span> {i.detail}
                </div>
              ))}
            </div>
          )}

          <div className="insp-sec">
            <div className="label">
              <span>Header</span>
              <span style={{ color: 'var(--fg-4)' }}>{kind === 'header' ? 'HeaderPageData' : 'PageHeader · 12 B'}</span>
            </div>
            <dl className="fields">
              {kind === 'header' ? (
                <>
                  <dt>magic</dt>
                  <dd>0x{(page.header.magic ?? 0).toString(16).toUpperCase()}</dd>
                  <dt>rootPageId</dt>
                  <dd>
                    <PageLink id={page.header.rootPageId ?? -1} />
                  </dd>
                  <dt>freeListHead</dt>
                  <dd>
                    <PageLink id={page.header.freeListHead ?? -1} />
                  </dd>
                  <dt>numPages</dt>
                  <dd>{page.header.numPages}</dd>
                </>
              ) : kind === 'free' ? (
                <>
                  <dt>next free</dt>
                  <dd>
                    <PageLink id={new DataView(bytes.buffer).getInt32(0, true)} />
                  </dd>
                  <dt>state</dt>
                  <dd>on free list — reused by the next allocatePage()</dd>
                </>
              ) : (
                <>
                  <dt>
                    <span className="off">+0</span>pageId
                  </dt>
                  <dd>{page.header.pageId}</dd>
                  <dt>
                    <span className="off">+4</span>parentPageId
                  </dt>
                  <dd>
                    <PageLink id={page.header.parentPageId ?? -1} />
                  </dd>
                  <dt>
                    <span className="off">+8</span>pageType
                  </dt>
                  <dd>
                    {page.header.pageType} · {kind.toUpperCase()}
                  </dd>
                  <dt>
                    <span className="off">+9</span>numKeys
                  </dt>
                  <dd>{numKeys}</dd>
                  {kind === 'leaf' && (
                    <>
                      <dt>
                        <span className="off">+12</span>prev
                      </dt>
                      <dd>
                        <PageLink id={new DataView(bytes.buffer).getInt32(layout.leaf.prevOffset, true)} />
                      </dd>
                      <dt>
                        <span className="off">+16</span>next
                      </dt>
                      <dd>
                        <PageLink id={new DataView(bytes.buffer).getInt32(layout.leaf.nextOffset, true)} />
                      </dd>
                    </>
                  )}
                </>
              )}
            </dl>
          </div>

          {(kind === 'leaf' || kind === 'internal') && (
            <div className="insp-sec">
              <div className="label">
                <span>Occupancy</span>
                <span className="num" style={{ color: 'var(--fg-2)' }}>
                  {numKeys} / {capacity} · min {Math.floor((capacity + 1) / 2)}
                </span>
              </div>
              {capacity <= 64 ? (
                <div className={`gauge ${kind}`}>
                  {Array.from({ length: capacity }, (_, i) => (
                    <i key={i} className={i < numKeys ? 'on' : ''} />
                  ))}
                </div>
              ) : (
                <div className="gauge-bar">
                  <div style={{ width: `${(numKeys / capacity) * 100}%`, background: kind === 'leaf' ? 'var(--leaf)' : 'var(--internal)' }} />
                </div>
              )}
              <div className="muted" style={{ fontSize: 11.5 }}>
                {numKeys < Math.floor((capacity + 1) / 2) && page.header.parentPageId !== -1
                  ? 'Below minimum. The next delete here borrows from a sibling or merges.'
                  : numKeys >= capacity
                    ? 'Full. The next insert into this page splits it.'
                    : `${capacity - numKeys} free slots before a split.`}
              </div>
            </div>
          )}

          {kind === 'leaf' && page.rows && tree && (
            <div className="insp-sec">
              <div className="label">
                <span>Slots · decoded rows</span>
                <span style={{ color: 'var(--fg-4)' }}>keys[] ‖ values[]</span>
              </div>
              <div className="slot-list">
                {page.rows.map((r, i) => (
                  <div className="slot" key={i}>
                    <span className="si">[{i}]</span>
                    <span className="sk">{r[tree.schema.primaryKeyIndex]}</span>
                    <span className="sv">{r.filter((_, c) => c !== tree.schema.primaryKeyIndex).join(' · ') || '—'}</span>
                  </div>
                ))}
                {page.rows.length === 0 && <div className="slot muted">empty</div>}
              </div>
            </div>
          )}

          {kind === 'internal' && node && (
            <div className="insp-sec">
              <div className="label">
                <span>Routing · keys & child pointers</span>
              </div>
              <div className="slot-list">
                {node.children.map((c, i) => (
                  <div key={i}>
                    <button className="slot ptr" style={{ width: '100%' }} onClick={() => selectPage(c, true)}>
                      <span className="si">c[{i}]</span>
                      <span className="sk">→ #{c}</span>
                      <span className="sv">
                        {i === 0 ? `k < ${node.keys[0] ?? '∞'}` : i === node.keys.length ? `k ≥ ${node.keys[i - 1]}` : `${node.keys[i - 1]} ≤ k < ${node.keys[i]}`}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="insp-sec">
            <div className="label">
              <span>Byte map · 4096 B</span>
              <span style={{ color: 'var(--fg-4)' }}>64 × 64</span>
            </div>
            <div className="bytemap-wrap">
              <ByteMap bytes={bytes} map={map} hover={hoverOff} onHover={setHoverOff} onPick={(off) => setJump({ off, n: Date.now() })} />
              <div className="legend">
                {(['header', 'meta', 'link', 'key', 'val', 'child', 'unused'] as Region[])
                  .filter((r) => counts[r] > 0)
                  .map((r) => (
                    <span key={r}>
                      <i style={{ background: REGION_COLOR[r] }} />
                      {LABEL[r]} <span style={{ color: 'var(--fg-4)', marginLeft: 'auto' }}>{counts[r]}</span>
                    </span>
                  ))}
                <span style={{ marginTop: 6, color: 'var(--fg-2)' }}>
                  {Math.round(((layout.pageSize - counts.unused) / layout.pageSize) * 100)}% of page in use
                </span>
              </div>
            </div>
          </div>

          <div className="insp-sec" style={{ borderBottom: 0 }}>
            <div className="label">
              <span>Hex dump</span>
              <span style={{ color: 'var(--fg-4)' }}>little-endian</span>
            </div>
            <HexView bytes={bytes} map={map} hover={hoverOff} onHover={setHoverOff} jump={jump} />
            <div className="hex-hover">
              {hoverOff !== null ? (
                <>
                  <span className="muted">+{hoverOff}</span> <span className="muted">0x{hex(hoverOff, 3)}</span>{' '}
                  <span className={REGION_CLASS[map[hoverOff]]}>{byteInfo(hoverOff, kind, numKeys, layout).label}</span>{' '}
                  <span className="muted">
                    = 0x{hex(bytes[hoverOff])}
                    {bytes[hoverOff] >= 32 && bytes[hoverOff] < 127 ? ` '${String.fromCharCode(bytes[hoverOff])}'` : ''}
                  </span>
                </>
              ) : (
                <span className="muted">Hover a byte to see which field it belongs to.</span>
              )}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

const LABEL: Record<Region, string> = {
  header: 'page header',
  meta: 'file header',
  link: 'sibling / free link',
  key: 'keys',
  val: 'row payloads',
  child: 'child pointers',
  unused: 'unused',
};

function PageLink({ id }: { id: number }) {
  const selectPage = useStore((s) => s.selectPage);
  if (id < 0) return <span className="muted">INVALID (−1)</span>;
  return <button onClick={() => selectPage(id, true)}>#{id}</button>;
}

function ByteMap({
  bytes,
  map,
  hover,
  onHover,
  onPick,
}: {
  bytes: Uint8Array;
  map: Region[];
  hover: number | null;
  onHover: (o: number | null) => void;
  onPick: (o: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const S = 3; // px per byte
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = 64 * S * dpr;
    cv.height = 64 * S * dpr;
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#080807';
    g.fillRect(0, 0, 64 * S, 64 * S);
    for (let i = 0; i < bytes.length; i++) {
      const r = map[i];
      g.fillStyle = REGION_COLOR[r];
      g.globalAlpha = r === 'unused' ? (bytes[i] ? 0.9 : 0.5) : bytes[i] ? 1 : 0.2;
      g.fillRect((i % 64) * S, Math.floor(i / 64) * S, S - (S > 2 ? 0.5 : 0), S - (S > 2 ? 0.5 : 0));
    }
    g.globalAlpha = 1;
    if (hover !== null) {
      g.strokeStyle = '#fff';
      g.lineWidth = 1;
      g.strokeRect((hover % 64) * S - 0.5, Math.floor(hover / 64) * S - 0.5, S + 1, S + 1);
    }
  }, [bytes, map, hover]);
  const at = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const x = Math.floor((e.clientX - r.left) / S);
    const y = Math.floor((e.clientY - r.top) / S);
    if (x < 0 || y < 0 || x >= 64 || y >= 64) return null;
    return y * 64 + x;
  };
  return (
    <canvas
      ref={ref}
      className="bytemap"
      style={{ width: 64 * S, height: 64 * S }}
      onMouseMove={(e) => onHover(at(e))}
      onMouseLeave={() => onHover(null)}
      onClick={(e) => {
        const o = at(e);
        if (o !== null) onPick(o);
      }}
    />
  );
}

const ROW_H = 18;
function HexView({
  bytes,
  map,
  hover,
  onHover,
  jump,
}: {
  bytes: Uint8Array;
  map: Region[];
  hover: number | null;
  onHover: (o: number | null) => void;
  jump: { off: number; n: number } | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const rows = bytes.length / 16;
  const visible = 20;
  const first = Math.max(0, Math.floor(top / ROW_H) - 2);
  const last = Math.min(rows, first + visible + 4);

  useEffect(() => {
    if (!jump || !ref.current) return;
    ref.current.scrollTop = Math.max(0, Math.floor(jump.off / 16) * ROW_H - 120);
  }, [jump]);

  const out = [];
  for (let r = first; r < last; r++) {
    const cells = [];
    for (let c = 0; c < 16; c++) {
      const o = r * 16 + c;
      const b = bytes[o];
      cells.push(
        <span key={c} className={`${REGION_CLASS[map[o]]}${b === 0 ? ' z' : ''}${hover === o ? ' hov' : ''}`} onMouseEnter={() => onHover(o)}>
          {hex(b)}
        </span>,
      );
    }
    out.push(
      <div className="hexrow" key={r} style={{ top: r * ROW_H }}>
        <span className="ho">{hex(r * 16, 3)}</span>
        <span className="hb">{cells}</span>
      </div>,
    );
  }
  return (
    <div className="hexview" ref={ref} onScroll={(e) => setTop((e.target as HTMLDivElement).scrollTop)} onMouseLeave={() => onHover(null)}>
      <div style={{ height: rows * ROW_H, position: 'relative' }}>{out}</div>
    </div>
  );
}
