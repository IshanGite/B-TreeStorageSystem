import { useEffect, useMemo, useState } from 'react';
import { layoutTree } from '../lib/layout';
import { useStore } from '../lib/store';
import { insertSql, keyLiteral, pkName, pkType, randomValue, seedKeys, isNumericType } from '../lib/sqlgen';
import { nf, pct } from '../lib/format';
import TreeCanvas, { type CanvasMarks } from './TreeCanvas';
import { IPlay, IX, ISearch, IPlus, ITrash, IChip } from './Icons';
import type { TraceStep } from '../lib/api';

export default function EngineTree() {
  const tree = useStore((s) => s.tree);
  const diff = useStore((s) => s.diff);
  const traceRun = useStore((s) => s.traceRun);
  const speed = useStore((s) => s.speed);
  const follow = useStore((s) => s.follow);
  const selectedPage = useStore((s) => s.selectedPage);
  const selectPage = useStore((s) => s.selectPage);
  const camera = useStore((s) => s.camera);
  const residency = useStore((s) => s.residency);
  const resident = useStore((s) => s.resident);
  const validation = useStore((s) => s.validation);
  const advanceTrace = useStore((s) => s.advanceTrace);

  const layout = useMemo(() => (tree ? layoutTree(tree.snapshot) : null), [tree]);

  // Diff highlight fades after a few seconds
  const [diffLive, setDiffLive] = useState(false);
  useEffect(() => {
    if (!diff) return;
    setDiffLive(true);
    const t = setTimeout(() => setDiffLive(false), 3200);
    return () => clearTimeout(t);
  }, [diff]);

  // Drive the trace animation
  useEffect(() => {
    if (!traceRun || traceRun.done) return;
    const inChain = traceRun.step + 1 >= traceRun.trace.descentLength;
    const ms = inChain ? Math.max(45, speed / 3.5) : speed;
    const t = setTimeout(advanceTrace, ms);
    return () => clearTimeout(t);
  }, [traceRun, speed, advanceTrace]);

  const marks = useMemo<CanvasMarks>(() => {
    const m: CanvasMarks = {
      nodeClass: new Map(),
      cellClass: new Map(),
      portTaken: new Map(),
      edgeLit: new Set(),
      linkLit: new Set(),
      fresh: new Map(),
      caret: null,
      probe: null,
      ram: residency ? resident : undefined,
    };
    const addCls = (id: number, c: string) => m.nodeClass!.set(id, ((m.nodeClass!.get(id) ?? '') + ' ' + c).trim());
    const cell = (id: number, i: number, c: string) => {
      if (!m.cellClass!.has(id)) m.cellClass!.set(id, new Map());
      m.cellClass!.get(id)!.set(i, c);
    };

    if (validation) for (const i of validation.issues) if (i.severity === 'error') addCls(i.pageId, 'has-issue');

    if (diff && diffLive) {
      diff.added.forEach((id) => addCls(id, 'added'));
      diff.changed.forEach((id) => addCls(id, 'changed'));
      m.fresh = diff.newKeys;
    }

    if (traceRun && tree) {
      const steps = traceRun.trace.steps;
      const s = Math.min(traceRun.step, steps.length - 1);
      const ranged = traceRun.kind === 'range' || traceRun.kind === 'scan';
      for (let i = 0; i <= s; i++) {
        const st = steps[i];
        addCls(st.pageId, i === s ? 'on-path current' : 'on-path');
        if (!st.isLeaf) {
          m.portTaken!.set(st.pageId, st.childIdx);
          for (let k = 0; k < st.childIdx; k++) cell(st.pageId, k, 'cmp');
          if (i + 1 <= s) m.edgeLit!.add(`${st.pageId}:${steps[i + 1].pageId}`);
        } else {
          if (ranged) {
            if (st.slotHi >= st.slotLo && st.slotHi >= 0) for (let k = st.slotLo; k <= st.slotHi; k++) cell(st.pageId, k, 'range');
            if (i + 1 <= s && steps[i + 1].isLeaf) m.linkLit!.add(`${st.pageId}:${steps[i + 1].pageId}`);
          } else if (st.slotHi >= 0) {
            for (let k = 0; k < st.slotLo; k++) cell(st.pageId, k, 'cmp');
            cell(st.pageId, st.slotHi, 'hit');
          } else {
            for (let k = 0; k < st.slotLo; k++) cell(st.pageId, k, 'cmp');
            m.caret = { id: st.pageId, slot: st.slotLo };
          }
        }
      }
      if (s > 0) m.probe = { from: steps[s - 1].pageId, to: steps[s].pageId, key: `${traceRun.id}-${s}` };
    }
    return m;
  }, [traceRun, tree, diff, diffLive, residency, resident, validation]);

  const followIds = useMemo(() => {
    if (!follow || !traceRun) return null;
    const st = traceRun.trace.steps;
    const s = Math.min(traceRun.step, st.length - 1);
    return [st[s].pageId, ...(st[s + 1] ? [st[s + 1].pageId] : [])];
  }, [follow, traceRun]);

  if (!tree || !layout) return null;
  const snap = tree.snapshot;
  const leaves = snap.nodes.filter((n) => n.leaf);
  const rows = leaves.reduce((a, n) => a + n.keys.length, 0);
  const fill = leaves.length ? rows / (leaves.length * tree.layout.leaf.maxKeys) : 0;

  return (
    <>
      <TreeCanvas layout={layout} marks={marks} selected={selectedPage} onSelect={(id) => selectPage(id)} camera={camera} follow={followIds} insets={traceRun ? { top: 80, bottom: 80, left: 340, right: 24 } : undefined}>
        {snap.root < 0 && (
          <div className="empty" style={{ pointerEvents: 'none' }}>
            <div style={{ textAlign: 'center' }}>
              <div className="label">tree.db · root = INVALID_PAGE</div>
              <h1 style={{ fontSize: 22 }}>
                Empty tree. Insert a key to allocate the first <em>leaf page</em>.
              </h1>
            </div>
          </div>
        )}
      </TreeCanvas>
      <div className="stage-chrome" style={{ right: 230 }}>
        <div className="hud">
          <div>
            <span className="label">Table</span>
            <span className="title">{tree.schema.name}</span>
          </div>
          <div>
            <span className="label">Rows</span>
            <span className="v">{nf.format(rows)}</span>
          </div>
          <div>
            <span className="label">Height</span>
            <span className="v">{snap.height}</span>
          </div>
          <div>
            <span className="label">Pages</span>
            <span className="v">
              {snap.nodes.length}
              <small>
                {snap.nodes.length - leaves.length}i · {leaves.length}l
              </small>
            </span>
          </div>
          <div title="Max keys per page: leaf / internal (derived from 4096-byte pages and key/value sizes)">
            <span className="label">Fan-out</span>
            <span className="v">
              {tree.layout.leaf.maxKeys}
              <small>/ {tree.layout.internal.maxKeys + 1}</small>
            </span>
          </div>
          <div>
            <span className="label">Leaf fill</span>
            <span className="v">{pct(fill)}</span>
          </div>
        </div>
      </div>
      {traceRun && <TraceBanner />}
      <QuickOps />
    </>
  );
}

function describe(st: TraceStep, i: number, kind: string, keys: string[] | undefined) {
  if (!st.isLeaf) {
    const sep = keys && keys[st.childIdx];
    return `${st.comparisons} cmp → child[${st.childIdx}]${sep !== undefined ? ` (< ${sep})` : ''}`;
  }
  if (kind === 'range' || kind === 'scan') {
    const n = st.slotHi >= st.slotLo && st.slotHi >= 0 ? st.slotHi - st.slotLo + 1 : 0;
    return i === 0 ? `scan ${n} rows` : `${n} rows`;
  }
  return st.slotHi >= 0 ? `hit · slot ${st.slotHi}` : `miss · would insert at ${st.slotLo}`;
}

function TraceBanner() {
  const traceRun = useStore((s) => s.traceRun)!;
  const tree = useStore((s) => s.tree);
  const clear = useStore((s) => s.clearTrace);
  const start = useStore((s) => s.startTrace);
  const speed = useStore((s) => s.speed);
  const setSpeed = useStore((s) => s.setSpeed);
  const follow = useStore((s) => s.follow);
  const setFollow = useStore((s) => s.setFollow);
  const selectPage = useStore((s) => s.selectPage);
  const byId = useMemo(() => new Map(tree?.snapshot.nodes.map((n) => [n.id, n]) ?? []), [tree]);
  const steps = traceRun.trace.steps;
  const totalCmp = steps.reduce((a, s) => a + s.comparisons, 0);
  const kindName: Record<string, string> = {
    point: 'Point lookup',
    range: 'Range scan',
    scan: 'Full scan',
    insert: 'Insert',
    delete: 'Delete',
  };
  const shown = steps.length > 40 ? [...steps.slice(0, 20).map((s, i) => [s, i] as const), null, ...steps.slice(-12).map((s, i) => [s, steps.length - 12 + i] as const)] : steps.map((s, i) => [s, i] as const);
  return (
    <div className="trace-banner" data-noclick>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span className="label" style={{ color: 'var(--accent)' }}>
          ● {kindName[traceRun.kind] ?? 'Access path'}
        </span>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
          <button className="btn ghost sm icon" title="Replay" onClick={() => start(traceRun.table, traceRun.trace, traceRun.kind, traceRun.label)}>
            <IPlay size={12} />
          </button>
          <button className="btn ghost sm icon" title="Dismiss" onClick={clear}>
            <IX size={12} />
          </button>
        </span>
      </div>
      <div className="tb-sql">{traceRun.label}</div>
      <div className="trace-steps">
        {shown.map((e, idx) =>
          e === null ? (
            <div key={'gap' + idx} className="trace-step" style={{ paddingLeft: 26 }}>
              ⋯ {steps.length - 32} more leaves
            </div>
          ) : (
            <button
              key={e[1]}
              className={`trace-step${e[1] <= traceRun.step ? ' lit' : ''}${e[1] === traceRun.step ? ' cur' : ''}`}
              onClick={() => selectPage(e[0].pageId, true)}
            >
              <span className="ts-i">{e[1] < traceRun.trace.descentLength ? '↓' : '→'}</span>
              <span>
                #{e[0].pageId} <span className="ts-c">{e[0].isLeaf ? 'LEAF' : 'INTERNAL'}</span>
              </span>
              <span className="ts-c">{describe(e[0], e[1] - traceRun.trace.descentLength + 1, traceRun.kind, byId.get(e[0].pageId)?.keys)}</span>
            </button>
          ),
        )}
      </div>
      <div className="trace-summary">
        <div>
          <div className="label">Pages</div>
          <div className="num" style={{ marginTop: 5 }}>{steps.length}</div>
        </div>
        <div>
          <div className="label">Key cmps</div>
          <div className="num" style={{ marginTop: 5 }}>{totalCmp}</div>
        </div>
        <div>
          <div className="label">Result</div>
          <div className="num" style={{ marginTop: 5, color: traceRun.trace.found ? 'var(--new)' : 'var(--danger)' }}>
            {traceRun.trace.found ? 'FOUND' : 'MISS'}
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
        <div className="seg">
          {[
            ['slow', 1100],
            ['1×', 520],
            ['fast', 180],
          ].map(([l, v]) => (
            <button key={l} aria-pressed={speed === v} onClick={() => setSpeed(v as number)}>
              {l}
            </button>
          ))}
        </div>
        <button className="btn sm" aria-pressed={follow} onClick={() => setFollow(!follow)} style={{ marginLeft: 'auto' }}>
          Follow
        </button>
      </div>
    </div>
  );
}

function QuickOps() {
  const tree = useStore((s) => s.tree)!;
  const exec = useStore((s) => s.exec);
  const running = useStore((s) => s.running);
  const residency = useStore((s) => s.residency);
  const setResidency = useStore((s) => s.setResidency);
  const setEditor = useStore((s) => s.setEditor);
  const [key, setKey] = useState('');
  const [lo, setLo] = useState('');
  const [hi, setHi] = useState('');
  const schema = tree.schema;
  const pk = pkName(schema);
  const t = tree.schema.name;

  const run = async (sql: string) => {
    setEditor(sql);
    await exec(sql);
  };
  const randomKey = () => {
    const existing = new Set(tree.snapshot.nodes.filter((n) => n.leaf).flatMap((n) => n.keys));
    const allKeys = [...existing];
    // Half the time pick an existing key so searches hit
    if (allKeys.length && Math.random() < 0.6) return allKeys[Math.floor(Math.random() * allKeys.length)];
    return seedKeys(schema, 1, 'random', existing)[0] ?? randomValue(pkType(schema), 1);
  };
  const k = key.trim();
  const numeric = isNumericType(pkType(schema));

  return (
    <div className="quickops" data-noclick>
      <span className="label qlabel">{pk}</span>
      <input
        className="input"
        value={key}
        placeholder={numeric ? 'key e.g. 42' : 'key'}
        onChange={(e) => setKey(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && k) run(`SELECT * FROM ${t} WHERE ${pk} = ${keyLiteral(schema, k)};`);
        }}
      />
      <button className="btn sm ghost" title="Pick a random key (mostly existing ones)" onClick={() => setKey(randomKey())}>
        rand
      </button>
      <button className="btn sm" disabled={!k || running} onClick={() => run(`SELECT * FROM ${t} WHERE ${pk} = ${keyLiteral(schema, k)};`)}>
        <ISearch size={12} /> Find
      </button>
      <button className="btn sm" disabled={!k || running} onClick={() => run(insertSql(schema, [k]))}>
        <IPlus size={12} /> Insert
      </button>
      <button className="btn sm danger" disabled={!k || running} onClick={() => run(`DELETE FROM ${t} WHERE ${pk} = ${keyLiteral(schema, k)};`)}>
        <ITrash size={12} /> Delete
      </button>
      <span className="toolcluster sep" style={{ width: 1, alignSelf: 'stretch', background: 'var(--line-2)', padding: 0, border: 0 }} />
      <input className="input" style={{ width: 70 }} value={lo} placeholder="from" onChange={(e) => setLo(e.target.value)} />
      <span className="range-sep">…</span>
      <input className="input" style={{ width: 70 }} value={hi} placeholder="to" onChange={(e) => setHi(e.target.value)} />
      <button
        className="btn sm"
        disabled={!lo.trim() || !hi.trim() || running}
        onClick={() => run(`SELECT * FROM ${t} WHERE ${pk} BETWEEN ${keyLiteral(schema, lo.trim())} AND ${keyLiteral(schema, hi.trim())};`)}
      >
        Range
      </button>
      <button className="btn sm" aria-pressed={residency} title="Badge pages currently held in the buffer pool" onClick={() => setResidency(!residency)}>
        <IChip size={12} /> RAM
      </button>
    </div>
  );
}
