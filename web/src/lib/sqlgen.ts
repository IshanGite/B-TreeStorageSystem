import type { Schema } from './api';

const WORDS = [
  'ada', 'alan', 'barbara', 'claude', 'dijkstra', 'edsger', 'frances', 'grace', 'hopper', 'ivan',
  'jean', 'knuth', 'leslie', 'lovelace', 'margaret', 'niklaus', 'olga', 'perlis', 'radia', 'shafi',
  'tony', 'ullman', 'vint', 'wirth', 'xerox', 'yao', 'zuse', 'bayer', 'mccreight', 'codd',
  'gray', 'stonebraker', 'liskov', 'hamilton', 'ritchie', 'thompson', 'kernighan', 'tarjan',
];

export const isNumericType = (t: string) => /^(int|bigint|float|double)/i.test(t);
export const isIntType = (t: string) => /^(int|bigint)/i.test(t);
export const strLen = (t: string) => Number(/\((\d+)\)/.exec(t)?.[1] ?? 32);

export function literal(v: string, type: string) {
  if (isNumericType(type)) return v;
  return `'${v.replace(/'/g, "''")}'`;
}

function rand(n: number) {
  return Math.floor(Math.random() * n);
}

export function randomValue(type: string, i: number): string {
  if (isIntType(type)) return String(rand(1000));
  if (isNumericType(type)) return (Math.random() * 1000).toFixed(2);
  const max = Math.max(1, strLen(type) - 1);
  if (/^char/i.test(type) && max <= 1) return String.fromCharCode(65 + (i % 26));
  return `${WORDS[rand(WORDS.length)]}_${i}`.slice(0, max);
}

export function pkType(schema: Schema) {
  return schema.columns[schema.primaryKeyIndex]?.type ?? 'int';
}

export function pkName(schema: Schema) {
  return schema.columns[schema.primaryKeyIndex]?.name ?? 'id';
}

/** Key from a user-typed string → literal for the PK column */
export function keyLiteral(schema: Schema, key: string) {
  return literal(key, pkType(schema));
}

export function rowFor(schema: Schema, key: string, i = 0) {
  return schema.columns.map((c, idx) => (idx === schema.primaryKeyIndex ? literal(key, c.type) : literal(randomValue(c.type, i), c.type)));
}

export function insertSql(schema: Schema, keys: string[]) {
  if (!keys.length) return '';
  const tuples = keys.map((k, i) => `(${rowFor(schema, k, i).join(', ')})`);
  return `INSERT INTO ${schema.name} VALUES ${tuples.join(',\n  ')};`;
}

export type SeedMode = 'random' | 'sequential' | 'reverse';

export function seedKeys(schema: Schema, n: number, mode: SeedMode, existing: Set<string>): string[] {
  const type = pkType(schema);
  const out: string[] = [];
  const used = new Set(existing);
  if (isIntType(type)) {
    let start = 1;
    for (const k of existing) start = Math.max(start, Number(k) + 1);
    if (mode === 'sequential') for (let i = 0; i < n; i++) out.push(String(start + i));
    else if (mode === 'reverse') for (let i = n - 1; i >= 0; i--) out.push(String(start + i));
    else {
      const space = Math.max(n * 4, 100);
      let guard = 0;
      while (out.length < n && guard++ < n * 50) {
        const k = String(1 + rand(space + (start - 1)));
        if (!used.has(k)) {
          used.add(k);
          out.push(k);
        }
      }
    }
    return out;
  }
  if (isNumericType(type)) {
    let guard = 0;
    while (out.length < n && guard++ < n * 50) {
      const k = (Math.random() * n * 10).toFixed(2);
      if (!used.has(k)) {
        used.add(k);
        out.push(k);
      }
    }
    if (mode !== 'random') out.sort((a, b) => (mode === 'sequential' ? 1 : -1) * (Number(a) - Number(b)));
    return out;
  }
  const max = Math.max(1, strLen(type) - 1);
  let guard = 0;
  while (out.length < n && guard++ < n * 50) {
    const k = `${WORDS[rand(WORDS.length)]}${rand(10000)}`.slice(0, max);
    if (!used.has(k)) {
      used.add(k);
      out.push(k);
    }
  }
  if (mode !== 'random') out.sort((a, b) => (mode === 'sequential' ? 1 : -1) * (a < b ? -1 : a > b ? 1 : 0));
  return out;
}

export function chunkedInsert(schema: Schema, keys: string[], chunk = 500) {
  const parts: string[] = [];
  for (let i = 0; i < keys.length; i += chunk) parts.push(insertSql(schema, keys.slice(i, i + chunk)));
  return parts.join('\n');
}

export const TEMPLATES = [
  {
    id: 'users',
    title: 'users',
    blurb: 'INT primary key · name, age, score — the classic',
    sql: 'CREATE TABLE users (id INT PRIMARY KEY, name VARCHAR(32), age INT, score DOUBLE);',
    seed: 120,
  },
  {
    id: 'dictionary',
    title: 'dictionary',
    blurb: 'VARCHAR(32) primary key — string comparisons in every page',
    sql: 'CREATE TABLE dictionary (word VARCHAR(32) PRIMARY KEY, definition VARCHAR(96), freq INT);',
    seed: 80,
  },
  {
    id: 'sensors',
    title: 'sensors',
    blurb: 'DOUBLE primary key — floating-point keyed readings',
    sql: 'CREATE TABLE sensors (ts DOUBLE PRIMARY KEY, reading FLOAT, node INT);',
    seed: 100,
  },
  {
    id: 'keyset',
    title: 'keyset',
    blurb: 'Key-only INT set — 815 keys per leaf, huge fan-out',
    sql: 'CREATE TABLE keyset (k INT PRIMARY KEY);',
    seed: 1500,
  },
];
