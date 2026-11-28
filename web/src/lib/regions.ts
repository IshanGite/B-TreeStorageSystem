import type { PageLayout } from './api';

export type Region = 'header' | 'link' | 'key' | 'val' | 'child' | 'unused' | 'meta';

export const REGION_COLOR: Record<Region, string> = {
  header: '#ff5f1f',
  link: '#8ec5ff',
  key: '#f2b33d',
  val: '#d9d2bd',
  child: '#c3a2ff',
  meta: '#ff8a52',
  unused: '#2a2a25',
};

export const REGION_CLASS: Record<Region, string> = {
  header: 'r-header',
  link: 'r-link',
  key: 'r-key',
  val: 'r-val',
  child: 'r-child',
  meta: 'r-header',
  unused: 'r-free',
};

export interface ByteInfo {
  region: Region;
  label: string;
}

const HDR = ['pageId', 'pageId', 'pageId', 'pageId', 'parentPageId', 'parentPageId', 'parentPageId', 'parentPageId', 'pageType', 'numKeys', 'numKeys', '_pad'];

export function byteInfo(off: number, kind: string, numKeys: number, l: PageLayout): ByteInfo {
  if (kind === 'header') {
    const f = ['magic', 'rootPageId', 'freeListHead', 'numPages'][off >> 2];
    return off < 16 ? { region: 'meta', label: `HeaderPageData.${f}` } : { region: 'unused', label: '_reserved' };
  }
  if (kind === 'free') {
    if (off < 4) return { region: 'link', label: 'next free page id' };
    if (off === 4) return { region: 'meta', label: 'PageType::FREE marker' };
    return { region: 'unused', label: 'zeroed (free page)' };
  }
  if (off < l.headerSize) return { region: 'header', label: `PageHeader.${HDR[off]}` };
  if (kind === 'leaf') {
    const L = l.leaf;
    if (off < L.nextOffset) return { region: 'link', label: 'prev leaf page id' };
    if (off < L.keysOffset) return { region: 'link', label: 'next leaf page id' };
    if (off < L.valuesOffset) {
      const i = Math.floor((off - L.keysOffset) / L.keySize);
      if (i >= L.maxKeys) return { region: 'unused', label: 'padding' };
      return i < numKeys
        ? { region: 'key', label: `keys[${i}] · byte ${(off - L.keysOffset) % L.keySize}` }
        : { region: 'unused', label: `keys[${i}] (empty slot)` };
    }
    const vEnd = L.valuesOffset + L.maxKeys * L.valSize;
    if (off < vEnd) {
      const i = Math.floor((off - L.valuesOffset) / L.valSize);
      return i < numKeys
        ? { region: 'val', label: `values[${i}] · byte ${(off - L.valuesOffset) % L.valSize}` }
        : { region: 'unused', label: `values[${i}] (empty slot)` };
    }
    return { region: 'unused', label: 'tail (unused)' };
  }
  if (kind === 'internal') {
    const I = l.internal;
    if (off < I.childrenOffset) {
      const i = Math.floor((off - I.keysOffset) / I.keySize);
      return i < numKeys
        ? { region: 'key', label: `keys[${i}] · byte ${(off - I.keysOffset) % I.keySize}` }
        : { region: 'unused', label: `keys[${i}] (empty slot)` };
    }
    const i = Math.floor((off - I.childrenOffset) / 4);
    if (i > I.maxKeys) return { region: 'unused', label: 'tail (unused)' };
    return i <= numKeys ? { region: 'child', label: `children[${i}]` } : { region: 'unused', label: `children[${i}] (empty)` };
  }
  return { region: 'unused', label: '' };
}

export function regionMap(kind: string, numKeys: number, l: PageLayout): Region[] {
  const out: Region[] = new Array(l.pageSize);
  for (let i = 0; i < l.pageSize; i++) out[i] = byteInfo(i, kind, numKeys, l).region;
  return out;
}

export function hexToBytes(hex: string) {
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.substr(i * 2, 2), 16);
  return b;
}

export function regionBytes(map: Region[]) {
  const c: Record<Region, number> = { header: 0, link: 0, key: 0, val: 0, child: 0, unused: 0, meta: 0 };
  for (const r of map) c[r]++;
  return c;
}
