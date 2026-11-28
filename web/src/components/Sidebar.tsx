import { useState } from 'react';
import { useStore } from '../lib/store';
import { chunkedInsert, seedKeys, TEMPLATES, type SeedMode } from '../lib/sqlgen';
import { nf } from '../lib/format';
import { IPlus, ITrash } from './Icons';

const COL_COLORS = ['#8ec5ff', '#f2b33d', '#b4f04a', '#c3a2ff', '#ff8a52', '#5fd4c4', '#e6a0c4', '#d9d2bd'];

export default function Sidebar({ open }: { open: boolean }) {
  const tables = useStore((s) => s.tables);
  const selected = useStore((s) => s.selected);
  const selectTable = useStore((s) => s.selectTable);
  const tree = useStore((s) => s.tree);
  const exec = useStore((s) => s.exec);
  const running = useStore((s) => s.running);
  const setEditor = useStore((s) => s.setEditor);
  const [mode, setMode] = useState<SeedMode>('random');
  const [showNew, setShowNew] = useState(false);
  const [confirmDrop, setConfirmDrop] = useState(false);

  const info = tables.find((t) => t.name === selected);
  const schema = tree?.schema ?? info?.schema;
  const lay = tree?.layout ?? info?.layout;

  const seed = async (n: number) => {
    if (!schema || !tree) return;
    const existing = new Set(tree.snapshot.nodes.filter((x) => x.leaf).flatMap((x) => x.keys));
    const keys = seedKeys(schema, n, mode, existing);
    const sql = chunkedInsert(schema, keys);
    await exec(sql);
  };

  const create = async (tpl: (typeof TEMPLATES)[number]) => {
    setShowNew(false);
    const exists = tables.some((t) => t.name === tpl.title);
    if (!exists) await exec(tpl.sql);
    else await selectTable(tpl.title);
  };

  const pkCol = schema?.columns[schema.primaryKeyIndex];
  const valCols = schema?.columns.filter((c) => !c.primaryKey) ?? [];
  const payload = lay?.leaf.valSize ?? 256;

  return (
    <aside className={`sidebar${open ? ' open' : ''}`}>
      <div className="side-section">
        <div className="side-head">
          <span className="label">Tables · data/</span>
          <button className="btn ghost sm icon" title="New table" onClick={() => setShowNew((v) => !v)}>
            <IPlus size={13} />
          </button>
        </div>
        {showNew && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 10 }}>
            {TEMPLATES.map((t) => (
              <button key={t.id} className="table-item" onClick={() => create(t)} style={{ border: '1px dashed var(--line-2)' }}>
                <span className="t-name">+ {t.title}</span>
                <span className="t-meta" style={{ whiteSpace: 'normal' }}>{t.blurb}</span>
              </button>
            ))}
            <button
              className="btn ghost sm"
              onClick={() => {
                setShowNew(false);
                setEditor('CREATE TABLE items (\n  sku VARCHAR(32) PRIMARY KEY,\n  title VARCHAR(64),\n  price DOUBLE,\n  stock INT\n);');
              }}
            >
              Write custom CREATE TABLE…
            </button>
          </div>
        )}
        <div className="table-list">
          {tables.length === 0 && <div className="muted" style={{ padding: '4px 6px', fontSize: 12 }}>No tables yet.</div>}
          {tables.map((t) => (
            <button key={t.name} className="table-item" aria-selected={t.name === selected} onClick={() => selectTable(t.name)}>
              <span className="t-name">{t.name}</span>
              <span className="t-rows">{nf.format(t.rows)}</span>
              <span className="t-meta">
                <span>h={t.height}</span>
                <span>{t.pages} pages</span>
                <span>{t.schema.columns[t.schema.primaryKeyIndex]?.type}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="side-scroll">
        {schema && lay && (
          <>
            <div className="side-section">
              <div className="side-head">
                <span className="label">Schema</span>
                <span className="label" style={{ color: 'var(--fg-4)' }}>schema.dat</span>
              </div>
              <div className="schema-cols">
                {schema.columns.map((c) => {
                  const vi = valCols.indexOf(c);
                  return (
                    <div className="schema-col" key={c.name}>
                      <span className="sw" style={{ background: c.primaryKey ? 'var(--accent)' : COL_COLORS[vi % COL_COLORS.length] }} />
                      <span>
                        {c.name}
                        {c.primaryKey && <span className="pk">PK</span>}
                      </span>
                      <span className="ty">{c.type}</span>
                    </div>
                  );
                })}
              </div>
              {valCols.length > 0 && (
                <>
                  <div className="label" style={{ marginTop: 14 }}>
                    Row payload · {payload} B per slot
                  </div>
                  <div className="payload-bar" title="How non-key columns are packed into the fixed-size RowPayload stored next to each key">
                    {valCols.map((c, i) => (
                      <div
                        key={c.name}
                        title={`${c.name} · offset ${c.offset} · ${c.size} B`}
                        style={{ width: `${(c.size / payload) * 100}%`, background: COL_COLORS[i % COL_COLORS.length], opacity: 0.85 }}
                      />
                    ))}
                  </div>
                  <div className="payload-legend">
                    <span>0</span>
                    <span>{schema.payloadSize} B used</span>
                    <span>{payload}</span>
                  </div>
                </>
              )}
              <div className="capacity-grid">
                <div className="cap-cell" title="(4096 − 20) / (keySize + valSize)">
                  <div className="label">Leaf slots</div>
                  <div className="v">
                    {lay.leaf.maxKeys}
                    <small>× {lay.leaf.keySize + lay.leaf.valSize} B</small>
                  </div>
                </div>
                <div className="cap-cell" title="(4096 − 16) / (keySize + 4)">
                  <div className="label">Internal keys</div>
                  <div className="v">
                    {lay.internal.maxKeys}
                    <small>× {lay.internal.keySize + 4} B</small>
                  </div>
                </div>
                <div className="cap-cell">
                  <div className="label">Key</div>
                  <div className="v" style={{ fontSize: 13 }}>
                    {pkCol?.type}
                    <small>{lay.leaf.keySize} B</small>
                  </div>
                </div>
                <div className="cap-cell">
                  <div className="label">Value</div>
                  <div className="v" style={{ fontSize: 13 }}>
                    {lay.valType === 'char' ? 'none' : 'row'}
                    <small>{lay.leaf.valSize} B</small>
                  </div>
                </div>
              </div>
            </div>

            <div className="side-section">
              <div className="side-head">
                <span className="label">Bulk load</span>
                <div className="seg">
                  {(['random', 'sequential', 'reverse'] as SeedMode[]).map((m) => (
                    <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
                      {m === 'random' ? 'rand' : m === 'sequential' ? 'asc' : 'desc'}
                    </button>
                  ))}
                </div>
              </div>
              <div className="seed-row">
                {[10, 50, 200, 1000].map((n) => (
                  <button key={n} className="btn sm" disabled={running} onClick={() => seed(n)}>
                    +{nf.format(n)}
                  </button>
                ))}
              </div>
              <p className="muted" style={{ fontSize: 11.5, margin: '10px 0 0', lineHeight: 1.5 }}>
                Ascending keys always split the right-most leaf, leaving half-full pages behind. Random keys spread splits across the tree.
              </p>
            </div>

            <div className="side-section" style={{ borderBottom: 0 }}>
              {!confirmDrop ? (
                <button className="btn sm danger" onClick={() => setConfirmDrop(true)}>
                  <ITrash size={12} /> Drop {schema.name}
                </button>
              ) : (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="muted" style={{ fontSize: 12 }}>Delete data/{schema.name}?</span>
                  <button
                    className="btn sm danger"
                    style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
                    onClick={async () => {
                      setConfirmDrop(false);
                      await exec(`DROP TABLE ${schema.name};`);
                    }}
                  >
                    Drop
                  </button>
                  <button className="btn sm ghost" onClick={() => setConfirmDrop(false)}>
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
