import { useEffect, useState } from 'react';
import { useStore, type View } from './lib/store';
import { chunkedInsert, seedKeys, TEMPLATES } from './lib/sqlgen';
import { BrandMark, IMenu, IPanel } from './components/Icons';
import Sidebar from './components/Sidebar';
import EngineTree from './components/EngineTree';
import Inspector from './components/Inspector';
import Console from './components/Console';
import DiskView from './components/DiskView';
import PoolView from './components/PoolView';
import IntegrityView from './components/IntegrityView';
import LabView from './components/LabView';

const TABS: { id: View; label: string; key: string }[] = [
  { id: 'tree', label: 'Tree', key: '1' },
  { id: 'disk', label: 'Disk', key: '2' },
  { id: 'pool', label: 'Buffer pool', key: '3' },
  { id: 'integrity', label: 'Integrity', key: '4' },
  { id: 'lab', label: 'Lab', key: '5' },
];

export default function App() {
  const boot = useStore((s) => s.boot);
  const online = useStore((s) => s.online);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const tables = useStore((s) => s.tables);
  const selected = useStore((s) => s.selected);
  const running = useStore((s) => s.running);
  const tree = useStore((s) => s.tree);
  const validation = useStore((s) => s.validation);
  const stale = useStore((s) => s.validationStale);
  const toggleInspector = useStore((s) => s.toggleInspector);
  const inspectorOpen = useStore((s) => s.inspectorOpen);
  const cameraCmd = useStore((s) => s.cameraCmd);
  const [sideOpen, setSideOpen] = useState(false);

  useEffect(() => {
    boot();
  }, [boot]);

  // retry connection while offline
  useEffect(() => {
    if (online !== false) return;
    const t = setInterval(() => boot(), 2500);
    return () => clearInterval(t);
  }, [online, boot]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, .cm-editor')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = TABS.find((x) => x.key === e.key);
      if (t) setView(t.id);
      else if (e.key === 'f' && view === 'tree') cameraCmd({ type: 'fit' });
      else if (e.key === 'i') toggleInspector();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [setView, view, cameraCmd, toggleInspector]);

  const errs = validation?.issues.filter((i) => i.severity === 'error').length ?? 0;
  const hasTable = !!selected && !!tree;
  const needsTable = view !== 'lab';

  return (
    <div className="app">
      <header className="topbar">
        <button className="btn ghost icon mobile-only" style={{ alignSelf: 'center' }} onClick={() => setSideOpen((v) => !v)} aria-label="Tables">
          <IMenu />
        </button>
        <div className="brand">
          <BrandMark />
          <span className="brand-name">
            B<b>+</b>Tree Storage
          </span>
          <span className="brand-sub">engine visualiser</span>
        </div>
        <nav className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} className="tab" role="tab" aria-selected={view === t.id} onClick={() => setView(t.id)}>
              {t.label}
              {t.id === 'integrity' && validation && !stale && <span className={`badge${errs ? '' : ' ok'}`}>{errs ? errs : '✓'}</span>}
              <kbd>{t.key}</kbd>
            </button>
          ))}
        </nav>
        <div className="status">
          <div>
            <span className={`led ${running ? 'busy' : online ? 'on' : online === false ? 'off' : ''}`} />
            <span className="hide-sm">{online === false ? 'engine offline' : running ? 'executing' : 'engine online'}</span>
          </div>
          <div className="hide-sm">
            page <b>4096 B</b>
          </div>
          <div className="hide-md">
            pool <b>64</b> frames
          </div>
          <div className="hide-sm">
            tables <b>{tables.length}</b>
          </div>
          <div style={{ padding: '0 6px' }}>
            <button className="btn ghost sm icon" onClick={() => toggleInspector()} title="Toggle inspector (I)" aria-pressed={inspectorOpen}>
              <IPanel size={14} />
            </button>
          </div>
        </div>
      </header>

      <div className={`workspace${view === 'lab' ? ' lab-mode' : ''}`}>
        {view !== 'lab' && <Sidebar open={sideOpen} />}
        <main className="main" onClick={() => sideOpen && setSideOpen(false)}>
          <div className="stage">
            <span className="crop tl" />
            <span className="crop tr" />
            <span className="crop bl" />
            <span className="crop br" />
            {view === 'lab' ? (
              <LabView />
            ) : online === false ? (
              <Offline />
            ) : needsTable && !hasTable ? (
              tables.length === 0 && online ? (
                <Welcome />
              ) : (
                <div className="empty muted">Loading…</div>
              )
            ) : view === 'tree' ? (
              <EngineTree />
            ) : view === 'disk' ? (
              <DiskView />
            ) : view === 'pool' ? (
              <PoolView />
            ) : (
              <IntegrityView />
            )}
          </div>
          {view !== 'lab' && <Console />}
        </main>
        {view !== 'lab' && <Inspector />}
      </div>
    </div>
  );
}

function Welcome() {
  const exec = useStore((s) => s.exec);
  const running = useStore((s) => s.running);
  const setView = useStore((s) => s.setView);
  const start = async (tpl: (typeof TEMPLATES)[number]) => {
    const res = await exec(tpl.sql);
    if (!res[0]?.success) return;
    const t = useStore.getState().tree;
    if (!t) return;
    await exec(chunkedInsert(t.schema, seedKeys(t.schema, tpl.seed, 'random', new Set())));
    useStore.getState().cameraCmd({ type: 'fit' });
  };
  return (
    <div className="empty">
      <div className="empty-inner">
        <span className="label">data/ is empty</span>
        <h1>
          A real storage engine, <em>opened up</em>.
        </h1>
        <p className="lede">
          Every page you see here is read from <span className="mono">tree.db</span> by the C++ engine. Run a query and watch the descent, the leaf
          chain, the splits and the buffer pool react. Start with a table:
        </p>
        <div className="tpl-grid">
          {TEMPLATES.map((t) => (
            <button key={t.id} className="tpl" disabled={running} onClick={() => start(t)}>
              <span className="tpl-name">{t.title}</span>
              <span className="tpl-blurb">{t.blurb}</span>
              <span className="tpl-sql">+ {t.seed} random rows</span>
            </button>
          ))}
        </div>
        <p className="muted" style={{ marginTop: 22, fontSize: 12.5 }}>
          Or open the{' '}
          <button className="btn sm" onClick={() => setView('lab')}>
            Lab
          </button>{' '}
          to step through the algorithm at a tiny fan-out.
        </p>
      </div>
    </div>
  );
}

function Offline() {
  return (
    <div className="empty">
      <div className="empty-inner" style={{ maxWidth: 620 }}>
        <span className="label" style={{ color: 'var(--danger)' }}>
          ● engine offline · retrying
        </span>
        <h1>
          Start the <em>engine server</em>.
        </h1>
        <p className="lede">The UI talks to the C++ storage engine over a small HTTP API. Build and run it from the repository root:</p>
        <div className="codeblock">
          <span className="c"># build (CMake)</span>
          {'\n'}cmake -S . -B build && cmake --build build --target btree_server
          {'\n\n'}
          <span className="c"># or directly with clang++/g++</span>
          {'\n'}./server/build.sh
          {'\n\n'}
          <span className="c"># run (serves API on :8080; data lives in ./data)</span>
          {'\n'}
          <span className="k">./build/btree_server</span>
        </div>
        <p className="muted" style={{ marginTop: 14, fontSize: 12.5 }}>
          The Lab tab works offline. It runs an in-browser model of the same algorithm.
        </p>
      </div>
    </div>
  );
}
