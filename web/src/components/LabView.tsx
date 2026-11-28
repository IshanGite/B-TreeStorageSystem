import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { LabTree, PSEUDO, type Frame } from '../lib/labModel';
import { layoutTree } from '../lib/layout';
import TreeCanvas, { type CameraRequest } from './TreeCanvas';
import { IBack, IPause, IPlay, IStep } from './Icons';

interface LabState {
  M: number;
  tree: LabTree;
  frames: Frame[];
  at: number;
  playing: boolean;
  speed: number;
  cam: CameraRequest;
  run(fn: (t: LabTree) => void): void;
  reset(M?: number): void;
  seek(i: number): void;
  setPlaying(p: boolean): void;
  setSpeed(ms: number): void;
}

let camN = 1;
const useLab = create<LabState>((set, get) => ({
  M: 3,
  tree: new LabTree(3),
  frames: [],
  at: -1,
  playing: false,
  speed: 900,
  cam: null,
  run(fn) {
    const t = get().tree;
    const start = t.frames.length;
    fn(t);
    const frames = t.frames.slice(-400);
    const offset = t.frames.length - frames.length;
    set({ frames, at: Math.max(0, start - offset), playing: true });
  },
  reset(M) {
    const m = M ?? get().M;
    set({ M: m, tree: new LabTree(m), frames: [], at: -1, playing: false, cam: { cmd: { type: 'fit' }, nonce: camN++ } });
  },
  seek(i) {
    set({ at: Math.max(0, Math.min(get().frames.length - 1, i)), playing: false });
  },
  setPlaying(p) {
    const { at, frames } = get();
    if (p && at >= frames.length - 1) set({ at: Math.max(0, frames.length - 1) });
    set({ playing: p });
  },
  setSpeed(ms) {
    set({ speed: ms });
  },
}));

const DEMOS: Record<string, number[]> = {
  'Grow to height 3': [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120],
  'Random 16': [],
};

export default function LabView() {
  const s = useLab();
  const [key, setKey] = useState('');
  const [lo, setLo] = useState('');
  const [hi, setHi] = useState('');
  const frame = s.at >= 0 ? s.frames[s.at] : null;

  useEffect(() => {
    if (!s.playing) return;
    if (s.at >= s.frames.length - 1) {
      useLab.setState({ playing: false });
      return;
    }
    const t = setTimeout(() => useLab.setState({ at: s.at + 1 }), s.speed);
    return () => clearTimeout(t);
  }, [s.playing, s.at, s.frames.length, s.speed]);

  // keyboard: ← → space
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, .cm-editor')) return;
      if (e.key === 'ArrowRight') s.seek(s.at + 1);
      else if (e.key === 'ArrowLeft') s.seek(s.at - 1);
      else if (e.key === ' ') {
        e.preventDefault();
        s.setPlaying(!s.playing);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [s]);

  const snap = frame?.snap ?? s.tree.snapshot();
  const layout = useMemo(() => layoutTree(snap), [snap]);
  const num = (v: string) => (v.trim() === '' || isNaN(Number(v)) ? null : Math.round(Number(v)));
  const k = num(key);
  const pseudo = PSEUDO[frame?.op ?? 'insert'];
  const keysNow = s.tree.keys();

  const randomBatch = (n: number) =>
    s.run((t) => {
      const have = new Set(t.keys());
      let added = 0;
      let guard = 0;
      while (added < n && guard++ < 500) {
        const x = 1 + Math.floor(Math.random() * 99);
        if (!have.has(x)) {
          have.add(x);
          t.insert(x);
          added++;
        }
      }
    });

  return (
    <div className="lab">
      <div className="lab-stage">
        <TreeCanvas
          layout={layout}
          marks={frame?.marks ?? {}}
          selected={null}
          camera={s.cam}
          follow={frame?.focus.length ? frame.focus : null}
          idLabel={(id) => `N${id}`}
          minimap={false}
          insets={{ top: 80, bottom: 90, left: 40, right: 40 }}
        >
          {snap.root < 0 && (
            <div className="empty" style={{ pointerEvents: 'none' }}>
              <div style={{ textAlign: 'center', maxWidth: 520 }}>
                <div className="label">Algorithm lab · M = {s.M} keys per page</div>
                <h1 style={{ fontSize: 24 }}>
                  Watch every <em>split</em>, <em>borrow</em> and <em>merge</em>, one step at a time.
                </h1>
                <p className="lede" style={{ margin: '0 auto' }}>
                  Same algorithm as the C++ engine, shrunk to a handful of keys per page so rebalancing happens constantly. Insert a few keys, or
                  load a demo.
                </p>
              </div>
            </div>
          )}
        </TreeCanvas>
        <div className="stage-chrome" style={{ right: 200 }}>
          <div className="hud">
            <div>
              <span className="label">Lab</span>
              <span className="title">in-browser model</span>
            </div>
            <div>
              <span className="label">Order M</span>
              <div className="seg" style={{ marginTop: 1 }}>
                {[3, 4, 5, 6].map((m) => (
                  <button key={m} aria-pressed={s.M === m} onClick={() => s.reset(m)}>
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="label">Keys</span>
              <span className="v">{keysNow.length}</span>
            </div>
            <div>
              <span className="label">Height</span>
              <span className="v">{s.tree.snapshot().height}</span>
            </div>
            <div>
              <span className="label">Min leaf / int</span>
              <span className="v">
                {s.tree.minLeaf}
                <small>/ {s.tree.minInternal}</small>
              </span>
            </div>
          </div>
        </div>
        <div className="quickops" data-noclick>
          <input
            className="input"
            style={{ width: 80 }}
            value={key}
            placeholder="key"
            inputMode="numeric"
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && k !== null) {
                s.run((t) => t.insert(k));
                setKey('');
              }
            }}
          />
          <button className="btn sm primary" disabled={k === null} onClick={() => (s.run((t) => t.insert(k!)), setKey(''))}>
            Insert
          </button>
          <button className="btn sm danger" disabled={k === null} onClick={() => s.run((t) => t.delete(k!))}>
            Delete
          </button>
          <button className="btn sm" disabled={k === null} onClick={() => s.run((t) => t.search(k!))}>
            Search
          </button>
          <span style={{ width: 1, alignSelf: 'stretch', background: 'var(--line-2)' }} />
          <input className="input" style={{ width: 54 }} value={lo} placeholder="lo" onChange={(e) => setLo(e.target.value)} />
          <input className="input" style={{ width: 54 }} value={hi} placeholder="hi" onChange={(e) => setHi(e.target.value)} />
          <button className="btn sm" disabled={num(lo) === null || num(hi) === null} onClick={() => s.run((t) => t.range(num(lo)!, num(hi)!))}>
            Range
          </button>
          <span style={{ width: 1, alignSelf: 'stretch', background: 'var(--line-2)' }} />
          <button className="btn sm" onClick={() => randomBatch(1)} title="Insert one random key">
            +1 rand
          </button>
          <button
            className="btn sm"
            disabled={!keysNow.length}
            onClick={() => s.run((t) => t.delete(keysNow[Math.floor(Math.random() * keysNow.length)]))}
            title="Delete a random existing key"
          >
            −1 rand
          </button>
          <button
            className="btn sm"
            onClick={() => {
              s.reset();
              setTimeout(() => {
                const keys = DEMOS['Grow to height 3'];
                useLab.getState().run((t) => keys.forEach((x) => t.insert(x)));
              });
            }}
          >
            Demo
          </button>
          <button className="btn sm ghost" onClick={() => s.reset()}>
            Reset
          </button>
        </div>
      </div>

      <aside className="lab-side">
        <div className="lab-narr">
          <div className="step-no">
            {frame ? `STEP ${s.at + 1} / ${s.frames.length} · ${frame.op.toUpperCase()}` : 'READY'}
          </div>
          <p dangerouslySetInnerHTML={{ __html: frame?.text ?? 'Pick an operation. Each step explains what the algorithm does and why.' }} />
        </div>
        <div className="pseudo">
          {pseudo.map((l, i) => (
            <div key={i} className={frame && frame.line === i ? 'on' : i === 0 ? 'fn' : ''}>
              {l}
            </div>
          ))}
          <div style={{ marginTop: 14, color: 'var(--fg-4)', whiteSpace: 'normal', lineHeight: 1.6 }}>
            M = {s.M} · leaf min ⌊(M+1)/2⌋ = {s.tree.minLeaf} · internal min ⌊M/2⌋ = {s.tree.minInternal}. The engine uses M ={' '}
            {'{'}15 leaf, 510 internal{'}'} for INT keys with a 256 B row.
          </div>
        </div>
        <div className="timeline">
          <button className="btn sm icon" onClick={() => s.seek(s.at - 1)} disabled={s.at <= 0} title="Previous step (←)">
            <IBack size={11} />
          </button>
          <button className="btn sm icon primary" onClick={() => s.setPlaying(!s.playing)} disabled={!s.frames.length} title="Play / pause (space)">
            {s.playing ? <IPause size={11} /> : <IPlay size={11} />}
          </button>
          <button className="btn sm icon" onClick={() => s.seek(s.at + 1)} disabled={s.at >= s.frames.length - 1} title="Next step (→)">
            <IStep size={11} />
          </button>
          <input type="range" min={0} max={Math.max(0, s.frames.length - 1)} value={Math.max(0, s.at)} onChange={(e) => s.seek(Number(e.target.value))} />
          <div className="seg">
            {[
              ['½×', 1600],
              ['1×', 900],
              ['3×', 300],
            ].map(([l, v]) => (
              <button key={l} aria-pressed={s.speed === v} onClick={() => s.setSpeed(v as number)}>
                {l}
              </button>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}
