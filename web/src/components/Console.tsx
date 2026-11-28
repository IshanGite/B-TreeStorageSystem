import { useMemo, useRef, useState } from 'react';
import { useStore, type ResultEntry } from '../lib/store';
import { fmtMs } from '../lib/format';
import { keyLiteral, pkName } from '../lib/sqlgen';
import SqlEditor from './SqlEditor';
import { IChevron, IPlay, ITarget } from './Icons';

export default function Console() {
  const open = useStore((s) => s.consoleOpen);
  const toggle = useStore((s) => s.toggleConsole);
  const editor = useStore((s) => s.editor);
  const setEditor = useStore((s) => s.setEditor);
  const exec = useStore((s) => s.exec);
  const running = useStore((s) => s.running);
  const results = useStore((s) => s.results);
  const clear = useStore((s) => s.clearResults);
  const tables = useStore((s) => s.tables);
  const tree = useStore((s) => s.tree);
  const [height, setHeight] = useState(() => Math.round(Math.min(330, window.innerHeight * 0.34)));
  const [resizing, setResizing] = useState(false);
  const startRef = useRef<{ y: number; h: number } | null>(null);

  const schema = useMemo(() => Object.fromEntries(tables.map((t) => [t.name, t.schema.columns.map((c) => c.name)])), [tables]);

  const snippets = useMemo(() => {
    if (!tree) return [['SHOW TABLES;', 'SHOW TABLES;'], ['HELP;', 'HELP;']];
    const s = tree.schema;
    const t = s.name;
    const pk = pkName(s);
    const keys = tree.snapshot.nodes.filter((n) => n.leaf).flatMap((n) => n.keys);
    const k = keys[Math.floor(keys.length / 2)] ?? '1';
    const lo = keys[Math.floor(keys.length * 0.2)] ?? '1';
    const hi = keys[Math.floor(keys.length * 0.35)] ?? '10';
    const other = s.columns.find((c) => !c.primaryKey);
    return [
      ['point', `SELECT * FROM ${t} WHERE ${pk} = ${keyLiteral(s, k)};`],
      ['range', `SELECT * FROM ${t} WHERE ${pk} BETWEEN ${keyLiteral(s, lo)} AND ${keyLiteral(s, hi)};`],
      ['full scan', `SELECT * FROM ${t};`],
      ...(other ? [['filter', `SELECT ${pk}, ${other.name} FROM ${t} WHERE ${other.name} > 0;`]] : []),
      ['delete', `DELETE FROM ${t} WHERE ${pk} = ${keyLiteral(s, k)};`],
      ['describe', `DESCRIBE ${t};`],
      ['print tree', `PRINT TREE ${t};`],
      ['show', 'SHOW TABLES;'],
    ];
  }, [tree]);

  const onDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    startRef.current = { y: e.clientY, h: height };
    setResizing(true);
  };
  const onMove = (e: React.PointerEvent) => {
    if (!startRef.current) return;
    setHeight(Math.max(160, Math.min(window.innerHeight - 200, startRef.current.h + startRef.current.y - e.clientY)));
  };
  const onUp = () => {
    startRef.current = null;
    setResizing(false);
  };

  const run = (text: string) => {
    if (text.trim() && !running) exec(text);
  };

  return (
    <section className={`console${open ? '' : ' closed'}`} style={open ? { height } : undefined}>
      {open && <div className={`resize-handle${resizing ? ' active' : ''}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />}
      <div className="console-bar">
        <span className="label">Query console</span>
        <span className="label" style={{ color: 'var(--fg-4)' }}>
          {results.length ? `${results.length} statement${results.length === 1 ? '' : 's'}` : 'mysql-style dialect'}
        </span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          {open && results.length > 0 && (
            <button className="btn ghost sm" onClick={clear}>
              Clear
            </button>
          )}
          {open && (
            <button className="btn primary sm" disabled={running} onClick={() => run(editor)}>
              <IPlay size={11} /> Run <kbd>⌘↵</kbd>
            </button>
          )}
          <button className="btn ghost sm icon" onClick={() => toggle()} title={open ? 'Collapse console' : 'Expand console'}>
            <IChevron size={13} style={{ transform: open ? undefined : 'rotate(180deg)' }} />
          </button>
        </span>
      </div>
      {open && (
        <div className="console-body">
          <div className="editor-pane">
            <SqlEditor value={editor} onChange={setEditor} onRun={run} schema={schema} />
            <div className="editor-foot">
              {snippets.map(([label, sqlText]) => (
                <button key={label} className="chip" onClick={() => setEditor(sqlText)} title={sqlText}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="results">
            {results.length === 0 ? (
              <div className="results-empty">
                <div>
                  Results appear here, along with the engine's
                  <br />
                  access path and buffer-pool I/O for each statement.
                </div>
              </div>
            ) : (
              results.map((r) => <ResultBlock key={r.id} r={r} />)
            )}
          </div>
        </div>
      )}
    </section>
  );
}

const MAX_ROWS = 200;

function ResultBlock({ r }: { r: ResultEntry }) {
  const replay = useStore((s) => s.replay);
  const selected = useStore((s) => s.selected);
  const selectTable = useStore((s) => s.selectTable);
  const tables = useStore((s) => s.tables);
  const sch = tables.find((t) => t.name === r.table)?.schema;
  const pkCol = sch?.columns[sch.primaryKeyIndex]?.name;
  const pkIdx = r.kind === 'meta' || !pkCol ? -1 : r.headers.findIndex((h) => h.toLowerCase() === pkCol.toLowerCase());
  const io = r.io;
  const canReplay = !!r.trace && r.trace.steps.length > 0;
  return (
    <div className="res">
      <div className="res-head">
        <span className={`res-status ${r.success ? 'ok' : 'err'}`}>{r.success ? 'OK' : 'ERR'}</span>
        <div className="res-sql">{r.sql}</div>
        <span className="res-time">{fmtMs(r.elapsedMs)}</span>
      </div>
      {r.message && <div className={`res-msg${r.success ? '' : ' err'}`}>{r.message}</div>}
      {r.success && (r.access || io) && (
        <div className="plan">
          {r.access && <span className="access">{r.access}</span>}
          {r.trace && (
            <span className="io">
              pages <b>{r.trace.steps.length}</b>
            </span>
          )}
          {io && (
            <>
              <span className="io" title="pin() calls satisfied from the buffer pool">
                hit <b>{io.hits}</b>
              </span>
              <span className={`io${io.misses ? ' warn' : ''}`} title="pin() calls that read from disk">
                miss <b>{io.misses}</b>
              </span>
              <span className="io" title="Page writes to tree.db (incl. header flushes)">
                write <b>{io.diskWrites}</b>
              </span>
              {io.evictions > 0 && (
                <span className="io warn">
                  evict <b>{io.evictions}</b>
                </span>
              )}
              {io.allocations > 0 && (
                <span className="io" style={{ color: 'var(--new)' }}>
                  +page <b>{io.allocations}</b>
                </span>
              )}
              {io.deallocations > 0 && (
                <span className="io" style={{ color: 'var(--danger)' }}>
                  −page <b>{io.deallocations}</b>
                </span>
              )}
            </>
          )}
          {canReplay && (
            <button
              className="btn sm"
              onClick={async () => {
                if (selected !== r.table) await selectTable(r.table);
                replay(r);
              }}
            >
              <ITarget size={12} /> Trace
            </button>
          )}
        </div>
      )}
      {r.output && <pre className="output">{r.output}</pre>}
      {r.headers.length > 0 && (
        <div className="grid-wrap">
          {r.rows.length === 0 ? (
            <div className="grid-more">Empty set</div>
          ) : (
            <table className="grid">
              <thead>
                <tr>
                  {r.headers.map((h, i) => (
                    <th key={i} className={i === pkIdx ? 'pk' : ''}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.rows.slice(0, MAX_ROWS).map((row, i) => (
                  <tr key={i}>
                    {row.map((c, j) => (
                      <td key={j} className={j === pkIdx ? 'pk' : ''}>
                        {c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {r.rows.length > MAX_ROWS && <div className="grid-more">… {r.rows.length - MAX_ROWS} more rows ({r.rows.length} total)</div>}
        </div>
      )}
    </div>
  );
}
