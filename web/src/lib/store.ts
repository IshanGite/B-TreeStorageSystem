import { create } from 'zustand';
import {
  api,
  type ExecKind,
  type ExecResult,
  type TableInfo,
  type Trace,
  type TreeResponse,
  type ValidationReport,
} from './api';
import { diffSnapshots, type TreeDiff } from './layout';

export type View = 'tree' | 'disk' | 'pool' | 'integrity' | 'lab';

export interface ResultEntry extends ExecResult {
  id: number;
  at: number;
}

export interface TraceRun {
  id: number;
  table: string;
  trace: Trace;
  kind: ExecKind;
  label: string;
  step: number; // index into trace.steps currently "lit"
  done: boolean;
}

export type CameraCmd = { type: 'fit' } | { type: 'focus'; ids: number[] };

interface State {
  online: boolean | null;
  tables: TableInfo[];
  selected: string | null;
  tree: TreeResponse | null;
  diff: TreeDiff | null;
  selectedPage: number | null;
  view: View;
  results: ResultEntry[];
  running: boolean;
  traceRun: TraceRun | null;
  speed: number; // ms per trace step
  follow: boolean;
  residency: boolean;
  resident: Set<number>;
  validation: ValidationReport | null;
  validationStale: boolean;
  validating: boolean;
  camera: { cmd: CameraCmd; nonce: number } | null;
  editor: string;
  consoleOpen: boolean;
  inspectorOpen: boolean;
  error: string | null;

  boot(): Promise<void>;
  refreshTables(): Promise<void>;
  selectTable(name: string | null): Promise<void>;
  refreshTree(withDiff?: boolean): Promise<void>;
  exec(sql: string, opts?: { quiet?: boolean }): Promise<ResultEntry[]>;
  replay(r: ExecResult): void;
  startTrace(table: string, trace: Trace, kind: ExecKind, label: string): void;
  advanceTrace(): void;
  clearTrace(): void;
  selectPage(id: number | null, focus?: boolean): void;
  setView(v: View): void;
  setSpeed(ms: number): void;
  setFollow(f: boolean): void;
  setResidency(r: boolean): Promise<void>;
  refreshResidency(): Promise<void>;
  runValidation(): Promise<void>;
  cameraCmd(cmd: CameraCmd): void;
  setEditor(s: string): void;
  toggleConsole(open?: boolean): void;
  toggleInspector(open?: boolean): void;
  clearResults(): void;
}

let seq = 1;

export const useStore = create<State>((set, get) => ({
  online: null,
  tables: [],
  selected: null,
  tree: null,
  diff: null,
  selectedPage: null,
  view: 'tree',
  results: [],
  running: false,
  traceRun: null,
  speed: 520,
  follow: true,
  residency: false,
  resident: new Set(),
  validation: null,
  validationStale: true,
  validating: false,
  camera: null,
  editor: 'SELECT * FROM users WHERE id = 42;',
  consoleOpen: true,
  inspectorOpen: typeof window === 'undefined' || window.innerWidth > 1180,
  error: null,

  async boot() {
    try {
      await api.health();
      set({ online: true });
      await get().refreshTables();
      const { tables } = get();
      if (tables.length) await get().selectTable(tables[0].name);
    } catch {
      set({ online: false });
    }
  },

  async refreshTables() {
    try {
      const tables = await api.tables();
      set({ tables, online: true });
      const sel = get().selected;
      if (sel && !tables.find((t) => t.name === sel)) {
        await get().selectTable(tables[0]?.name ?? null);
      }
    } catch {
      set({ online: false });
    }
  },

  async selectTable(name) {
    set({
      selected: name,
      tree: null,
      diff: null,
      selectedPage: null,
      traceRun: null,
      validation: null,
      validationStale: true,
      resident: new Set(),
    });
    if (!name) return;
    const tree = await api.tree(name);
    if (get().selected !== name) return;
    set({ tree });
    get().cameraCmd({ type: 'fit' });
    if (get().residency) get().refreshResidency();
    if (get().view === 'integrity') get().runValidation();
  },

  async refreshTree(withDiff = true) {
    const name = get().selected;
    if (!name) return;
    const prev = get().tree?.snapshot ?? null;
    const tree = await api.tree(name);
    if (get().selected !== name) return;
    const diff = withDiff ? diffSnapshots(prev, tree.snapshot) : null;
    const stillThere = tree.snapshot.nodes.some((n) => n.id === get().selectedPage);
    set({ tree, diff, selectedPage: stillThere ? get().selectedPage : null });
  },

  async exec(sql, opts) {
    set({ running: true, error: null });
    let raw: ExecResult[] = [];
    try {
      raw = await api.exec(sql);
    } catch (e) {
      set({ running: false, error: String(e), online: false });
      return [];
    }
    const now = Date.now();
    const entries = raw.map((r) => ({ ...r, id: seq++, at: now }));
    set((s) => ({
      running: false,
      results: opts?.quiet ? s.results : [...entries.slice(-60).reverse(), ...s.results].slice(0, 120),
    }));

    const mutated = entries.some((r) => r.mutates);
    const created = entries.filter((r) => r.kind === 'ddl' && r.success && /^\s*create/i.test(r.sql));
    if (mutated) {
      await get().refreshTables();
      set({ validationStale: true });
    }
    const target = created.length ? created[created.length - 1].table : null;
    if (target && target !== get().selected) {
      await get().selectTable(target);
    } else if (!get().selected && get().tables.length) {
      await get().selectTable(get().tables[0].name);
    } else if (mutated && entries.some((r) => r.mutates && r.table === get().selected)) {
      await get().refreshTree(true);
      if (get().view === 'integrity') get().runValidation();
    }

    // Animate the access path of the last traced statement on the visible table
    const traced = [...entries].reverse().find((r) => r.trace && r.table === get().selected && r.success);
    if (traced) get().replay(traced);
    if (get().residency) get().refreshResidency();
    return entries;
  },

  replay(r) {
    if (!r.trace || !r.trace.steps.length) return;
    if (r.table !== get().selected) return;
    const label = r.sql.length > 64 ? r.sql.slice(0, 61) + '…' : r.sql;
    get().startTrace(r.table, r.trace, r.kind, label);
  },

  startTrace(table, trace, kind, label) {
    set({ traceRun: { id: seq++, table, trace, kind, label, step: 0, done: trace.steps.length <= 1 }, view: get().view === 'lab' ? 'tree' : get().view });
  },

  advanceTrace() {
    const t = get().traceRun;
    if (!t || t.done) return;
    const step = t.step + 1;
    set({ traceRun: { ...t, step, done: step >= t.trace.steps.length - 1 } });
  },

  clearTrace() {
    set({ traceRun: null });
  },

  selectPage(id, focus = false) {
    set({ selectedPage: id, inspectorOpen: id !== null ? true : get().inspectorOpen });
    if (focus && id !== null) get().cameraCmd({ type: 'focus', ids: [id] });
  },

  setView(v) {
    set({ view: v });
    if (v === 'integrity' && (get().validationStale || !get().validation)) get().runValidation();
  },
  setSpeed(ms) {
    set({ speed: ms });
  },
  setFollow(f) {
    set({ follow: f });
  },
  async setResidency(r) {
    set({ residency: r });
    if (r) await get().refreshResidency();
  },
  async refreshResidency() {
    const name = get().selected;
    if (!name) return;
    try {
      const pool = await api.pool(name);
      set({ resident: new Set(pool.frames.filter((f) => f.pageId >= 0).map((f) => f.pageId)) });
    } catch {
      /* ignore */
    }
  },
  async runValidation() {
    const name = get().selected;
    if (!name) return;
    set({ validating: true });
    try {
      const v = await api.validate(name);
      if (get().selected === name) set({ validation: v, validationStale: false });
    } finally {
      set({ validating: false });
    }
  },
  cameraCmd(cmd) {
    set({ camera: { cmd, nonce: seq++ } });
  },
  setEditor(s) {
    set({ editor: s });
  },
  toggleConsole(open) {
    set({ consoleOpen: open ?? !get().consoleOpen });
  },
  toggleInspector(open) {
    set({ inspectorOpen: open ?? !get().inspectorOpen });
  },
  clearResults() {
    set({ results: [] });
  },
}));
