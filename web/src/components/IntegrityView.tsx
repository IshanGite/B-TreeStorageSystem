import { useState } from 'react';
import { api, type FaultKind } from '../lib/api';
import { useStore } from '../lib/store';
import { fmtMs, nf } from '../lib/format';
import { IRefresh, IShield } from './Icons';

const FAULTS: { kind: FaultKind; label: string; expect: string }[] = [
  { kind: 'swap-keys', label: 'Swap two keys in a leaf', expect: 'Sorted keys' },
  { kind: 'break-link', label: 'Break a leaf next pointer', expect: 'Leaf chain' },
  { kind: 'bad-parent', label: 'Corrupt a parent pointer', expect: 'Parent links' },
  { kind: 'leak-page', label: 'Leak an unlinked page', expect: 'Free list' },
];

export default function IntegrityView() {
  const selected = useStore((s) => s.selected);
  const v = useStore((s) => s.validation);
  const validating = useStore((s) => s.validating);
  const stale = useStore((s) => s.validationStale);
  const run = useStore((s) => s.runValidation);
  const selectPage = useStore((s) => s.selectPage);
  const setView = useStore((s) => s.setView);
  const refreshTree = useStore((s) => s.refreshTree);
  const refreshTables = useStore((s) => s.refreshTables);
  const [filter, setFilter] = useState<string | null>(null);
  const [faultMsg, setFaultMsg] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);

  const inject = async (kind: FaultKind) => {
    if (!selected) return;
    try {
      const r = await api.fault(selected, kind);
      setFaultMsg(r.description);
      await refreshTables();
      await refreshTree(true);
      await run();
    } catch (e) {
      setFaultMsg(`Could not inject: ${(e as Error).message}`);
    }
  };

  const errors = v?.issues.filter((i) => i.severity === 'error').length ?? 0;
  const warnings = v?.issues.filter((i) => i.severity === 'warning').length ?? 0;
  const issues = v?.issues.filter((i) => !filter || i.check === filter) ?? [];

  return (
    <div className="view-pad">
      <div className="view-head">
        <div>
          <span className="label">tree integrity check · data/{selected}</span>
          <h2>Structure verification</h2>
          <p>
            Walks every page reachable from the root and tests the invariants a B+ tree must satisfy: ordering, separator bounds, uniform depth,
            back-pointers, occupancy, the leaf chain, and agreement between the tree and the free list. Reads go through{' '}
            <code className="mono">peekPage()</code>, so checking never disturbs the buffer pool.
          </p>
        </div>
        <button className="btn primary" onClick={run} disabled={validating}>
          <IRefresh size={13} /> {validating ? 'Checking…' : stale && v ? 'Re-check (tree changed)' : 'Run check'}
        </button>
      </div>

      <div className={`verdict ${v ? (v.ok ? 'ok' : 'bad') : ''}`}>
        {validating && <div className="sweep" />}
        <IShield size={34} style={{ color: v ? (v.ok ? 'var(--new)' : 'var(--danger)') : 'var(--fg-3)', flex: 'none' }} />
        <div style={{ flex: 1 }}>
          <div className="big">{!v ? 'Not checked yet' : v.ok ? (warnings ? 'Valid B+ tree, with warnings' : 'Valid B+ tree') : 'Tree is corrupt'}</div>
          <div className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>
            {v
              ? `${errors} error${errors === 1 ? '' : 's'} · ${warnings} warning${warnings === 1 ? '' : 's'} · ${nf.format(v.pagesVisited)} pages walked, ${nf.format(v.keys)} keys, height ${v.height} · ${fmtMs(v.elapsedMs)}`
              : 'Run the check to verify every page.'}
          </div>
        </div>
      </div>

      {v && (
        <div className="checks">
          {v.checks.map((c) => {
            const st = c.errors ? 'fail' : c.warnings ? 'warn' : 'pass';
            return (
              <button
                key={c.id}
                className={`check ${st}`}
                onClick={() => setFilter(filter === c.id ? null : c.id)}
                style={filter === c.id ? { borderColor: 'var(--fg-3)' } : undefined}
              >
                <span className="ci">{st === 'pass' ? '✓' : st === 'warn' ? '!' : '×'}</span>
                <span className="cl">{c.label}</span>
                <span className="cc">{st === 'pass' ? 'pass' : `${c.errors ? c.errors + ' err' : ''}${c.errors && c.warnings ? ' · ' : ''}${c.warnings ? c.warnings + ' warn' : ''}`}</span>
                <span className="cd">{c.description}</span>
              </button>
            );
          })}
        </div>
      )}

      {v && v.issues.length > 0 && (
        <>
          <div className="section-title">
            <span className="label">
              Findings{filter ? ` · ${filter}` : ''} · {issues.length}
              {v.truncated ? ' (first 500)' : ''}
            </span>
          </div>
          <div className="issues">
            {issues.map((i, k) => (
              <button
                key={k}
                className="issue"
                onClick={() => {
                  if (i.pageId >= 0) {
                    setView('tree');
                    selectPage(i.pageId, true);
                  }
                }}
              >
                <span className={`sev ${i.severity}`}>{i.severity}</span>
                <span className="muted">{i.check}</span>
                <span className="pg-link">{i.pageId >= 0 ? `#${i.pageId}` : '—'}</span>
                <span>{i.detail}</span>
              </button>
            ))}
          </div>
        </>
      )}

      <div className="section-title">
        <span className="label">Fault injection · prove the checker works</span>
      </div>
      <div className="explain" style={{ marginBottom: 12 }}>
        Each button damages one page of <code>{selected}</code> through the buffer pool, writes it to disk, and re-runs the check. This{' '}
        <b style={{ color: 'var(--danger)' }}>really corrupts the table</b>. Use a scratch table, then <code>DROP TABLE</code> it when you're done.
      </div>
      {!armed ? (
        <button className="btn danger" onClick={() => setArmed(true)}>
          I understand, show fault controls
        </button>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', maxWidth: 900 }}>
          {FAULTS.map((f) => (
            <button key={f.kind} className="btn danger" onClick={() => inject(f.kind)} title={`Expected to trip: ${f.expect}`}>
              {f.label}
            </button>
          ))}
        </div>
      )}
      {faultMsg && (
        <div className="mono" style={{ marginTop: 12, fontSize: 12, color: 'var(--fg-2)' }}>
          <span style={{ color: 'var(--danger)' }}>injected ▸</span> {faultMsg}
        </div>
      )}
    </div>
  );
}
