export const nf = new Intl.NumberFormat('en-US');

export function fmtMs(ms: number) {
  if (ms < 0.001) return '<1 µs';
  if (ms < 1) return `${(ms * 1000).toFixed(ms < 0.01 ? 1 : 0)} µs`;
  if (ms < 1000) return `${ms.toFixed(ms < 10 ? 2 : 1)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function fmtBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KiB`;
  return `${(b / 1024 / 1024).toFixed(2)} MiB`;
}

export const hex = (n: number, w = 2) => n.toString(16).padStart(w, '0');
export const pageLabel = (id: number) => (id < 0 ? '∅' : `#${id}`);
export const pageOffset = (id: number, pageSize = 4096) => `0x${hex(id * pageSize, 6)}`;
export const pct = (x: number) => `${Math.round(x * 100)}%`;
