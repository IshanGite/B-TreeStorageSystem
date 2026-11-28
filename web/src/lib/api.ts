// Typed client for server/btree_server.cpp

export const INVALID_PAGE = -1;

export interface NodeInfo {
  id: number;
  parent: number;
  leaf: boolean;
  level: number;
  capacity: number;
  prev: number;
  next: number;
  keys: string[];
  children: number[];
}

export interface Snapshot {
  root: number;
  height: number;
  nodes: NodeInfo[];
}

export interface PageLayout {
  pageSize: number;
  headerSize: number;
  keyType: string;
  valType: string;
  leaf: {
    prevOffset: number;
    nextOffset: number;
    keysOffset: number;
    valuesOffset: number;
    keySize: number;
    valSize: number;
    maxKeys: number;
  };
  internal: { keysOffset: number; childrenOffset: number; keySize: number; maxKeys: number };
}

export interface Column {
  name: string;
  type: string;
  primaryKey: boolean;
  notNull: boolean;
  offset: number;
  size: number;
}

export interface Schema {
  name: string;
  primaryKeyIndex: number;
  payloadSize: number;
  columns: Column[];
}

export interface IOStats {
  hits: number;
  misses: number;
  evictions: number;
  diskReads: number;
  diskWrites: number;
  allocations: number;
  deallocations: number;
}

export interface TraceStep {
  pageId: number;
  isLeaf: boolean;
  childIdx: number;
  slotLo: number;
  slotHi: number;
  comparisons: number;
}

export interface Trace {
  found: boolean;
  descentLength: number;
  steps: TraceStep[];
}

export type ExecKind = 'ddl' | 'point' | 'range' | 'scan' | 'insert' | 'delete' | 'meta';

export interface ExecResult {
  sql: string;
  success: boolean;
  message: string;
  elapsedMs: number;
  output: string;
  table: string;
  kind: ExecKind;
  access: string;
  mutates: boolean;
  headers: string[];
  rows: string[][];
  io?: IOStats;
  trace: Trace | null;
}

export interface TableInfo {
  name: string;
  rows: number;
  height: number;
  pages: number;
  leaves: number;
  schema: Schema;
  layout: PageLayout;
}

export interface TreeResponse {
  snapshot: Snapshot;
  layout: PageLayout;
  schema: Schema;
  stats: IOStats;
}

export interface PageResponse {
  id: number;
  hex: string;
  kind: 'header' | 'leaf' | 'internal' | 'free' | 'unknown';
  header: {
    pageId?: number;
    parentPageId?: number;
    pageType?: number;
    numKeys?: number;
    magic?: number;
    rootPageId?: number;
    freeListHead?: number;
    numPages?: number;
  };
  rows?: string[][];
}

export interface DiskPage {
  id: number;
  kind: 'header' | 'leaf' | 'internal' | 'free' | 'orphan';
  numKeys: number;
  nextFree: number;
}

export interface DiskResponse {
  numPages: number;
  root: number;
  freeListHead: number;
  fileBytes: number;
  pages: DiskPage[];
}

export interface FrameInfo {
  frame: number;
  pageId: number;
  pinCount: number;
  dirty: boolean;
  lruRank: number;
}

export interface PoolResponse {
  size: number;
  stats: IOStats;
  frames: FrameInfo[];
}

export interface CheckSummary {
  id: string;
  label: string;
  description: string;
  errors: number;
  warnings: number;
}

export interface CheckIssue {
  check: string;
  severity: 'error' | 'warning';
  pageId: number;
  detail: string;
}

export interface ValidationReport {
  ok: boolean;
  elapsedMs: number;
  pagesVisited: number;
  leaves: number;
  height: number;
  keys: number;
  numPages: number;
  checks: CheckSummary[];
  issues: CheckIssue[];
  truncated: boolean;
}

export type FaultKind = 'swap-keys' | 'break-link' | 'bad-parent' | 'leak-page';

async function get<T>(path: string): Promise<T> {
  const r = await fetch(path);
  const body = await r.json();
  if (!r.ok) throw new Error(body?.error ?? `HTTP ${r.status}`);
  return body as T;
}

const q = encodeURIComponent;

export const api = {
  health: () => get<{ ok: boolean; pageSize: number }>('/api/health'),
  tables: () => get<{ tables: TableInfo[] }>('/api/tables').then((r) => r.tables),
  tree: (table: string) => get<TreeResponse>(`/api/tree?table=${q(table)}`),
  page: (table: string, id: number) => get<PageResponse>(`/api/page?table=${q(table)}&id=${id}`),
  disk: (table: string) => get<DiskResponse>(`/api/disk?table=${q(table)}`),
  pool: (table: string) => get<PoolResponse>(`/api/pool?table=${q(table)}`),
  validate: (table: string) => get<ValidationReport>(`/api/validate?table=${q(table)}`),
  trace: (table: string, mode: 'point' | 'range' | 'scan', lo = '', hi = '') =>
    get<Trace>(`/api/trace?table=${q(table)}&mode=${mode}&lo=${q(lo)}&hi=${q(hi)}`),
  async fault(table: string, kind: FaultKind): Promise<{ pageId: number; description: string }> {
    const r = await fetch(`/api/fault?table=${q(table)}&kind=${kind}`, { method: 'POST' });
    const body = await r.json();
    if (!r.ok) throw new Error(body?.error ?? `HTTP ${r.status}`);
    return body;
  },
  async exec(sql: string): Promise<ExecResult[]> {
    const r = await fetch('/api/exec', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: sql,
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()).results as ExecResult[];
  },
};
