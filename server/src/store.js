/*
 * In-memory entity store persisted to a JSON file. Stands in for the C3 platform's persistence layer: records are
 * plain objects keyed by type and id, references are stored as `{ id }`, and the small subset of C3 fetch specs
 * the UI uses (filter, include, order, limit, offset) is supported.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** Reference fields of each entity type: field -> referenced type. */
export const REFS = {
  Club: {},
  StudentProfile: {},
  'Club.Contact': { club: 'Club' },
  'Club.RecruitmentEvent': { club: 'Club' },
  'Club.Candidate': { club: 'Club', student: 'StudentProfile' },
  'Club.OutreachTemplate': { club: 'Club' },
  'Club.OutreachMessage': {
    club: 'Club',
    event: 'Club.RecruitmentEvent',
    template: 'Club.OutreachTemplate',
    senderContact: 'Club.Contact',
  },
  MaizyChat: { student: 'StudentProfile', club: 'Club' },
  'MaizyChat.Message': { chat: 'MaizyChat' },
  'StudentProfile.ClubApplication': { student: 'StudentProfile', club: 'Club' },
  'StudentProfile.EventAttendance': { student: 'StudentProfile', recruitmentEvent: 'Club.RecruitmentEvent' },
  'StudentProfile.Notification': {
    student: 'StudentProfile',
    club: 'Club',
    outreachMessage: 'Club.OutreachMessage',
    event: 'Club.RecruitmentEvent',
  },
};

export const ENTITY_TYPES = Object.keys(REFS);

/** Fields stored as datetimes; normalized to UTC ISO strings on write. */
const DATE_FIELDS = new Set([
  'startTime',
  'endTime',
  'applicationOpens',
  'applicationDeadline',
  'pushedAt',
  'clubUpdatedAt',
  'resumeUploadedAt',
  'readAt',
  'sentAt',
  'templatesCopiedAt',
  'tagReviewedAt',
]);

/** Fields computed on read, never stored. */
const COMPUTED = {
  'Club.RecruitmentEvent': {
    rsvpCount: (store, rec) =>
      store.all('StudentProfile.EventAttendance').filter((a) => a.recruitmentEvent?.id === rec.id).length,
  },
};

/** Fields that are never sent to the browser (C3 kept resume file locations server-side). */
const PRIVATE_FIELDS = { StudentProfile: new Set(['resumeUrl']) };

export class NotFoundError extends Error {}

export function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function normalizeDate(v) {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date: ${v}`);
  return d.toISOString();
}

function normalizeValue(type, field, value) {
  if (DATE_FIELDS.has(field)) return normalizeDate(value);
  if (REFS[type]?.[field]) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return { id: value };
    return value.id ? { id: value.id } : null;
  }
  return value;
}

export class Store {
  constructor(file) {
    this.file = file;
    this.data = {};
    for (const t of ENTITY_TYPES) this.data[t] = new Map();
    this.saveTimer = null;
  }

  // ---------- Persistence ----------

  load() {
    const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    for (const t of ENTITY_TYPES) {
      this.data[t] = new Map((raw[t] || []).map((r) => [r.id, r]));
    }
  }

  saveSoon() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 200);
  }

  saveNow() {
    const out = {};
    for (const t of ENTITY_TYPES) out[t] = [...this.data[t].values()];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(out, null, 1));
    fs.renameSync(tmp, this.file);
  }

  /** Replaces all data with the C3 seed files in `seedDir` (one folder per type, each with <Type>.json). */
  seed(seedDir) {
    for (const t of ENTITY_TYPES) this.data[t] = new Map();
    for (const t of ENTITY_TYPES) {
      const f = path.join(seedDir, t, `${t}.json`);
      if (!fs.existsSync(f)) continue;
      for (const row of JSON.parse(fs.readFileSync(f, 'utf8'))) this.create(t, row, { quiet: true });
    }
    this.saveNow();
  }

  // ---------- Basic access ----------

  table(type) {
    const t = this.data[type];
    if (!t) throw new NotFoundError(`Unknown type ${type}`);
    return t;
  }

  all(type) {
    return [...this.table(type).values()];
  }

  /** The stored record (not a copy), or undefined. */
  raw(type, id) {
    return id ? this.table(type).get(id) : undefined;
  }

  /** A copy of the record with computed fields added, or null. */
  get(type, id) {
    const r = this.raw(type, id);
    return r ? this.withComputed(type, r) : null;
  }

  withComputed(type, r) {
    const out = { ...r };
    for (const [f, fn] of Object.entries(COMPUTED[type] || {})) out[f] = fn(this, r);
    return out;
  }

  where(type, pred) {
    return this.all(type).filter(pred);
  }

  // ---------- Writes ----------

  create(type, obj, { quiet = false } = {}) {
    const t = this.table(type);
    const id = obj.id || newId(type.replace(/\./g, '_').toLowerCase());
    if (t.has(id)) throw new Error(`${type} ${id} already exists.`);
    const now = new Date().toISOString();
    const rec = { id };
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'id' || k === 'meta' || k === 'version' || k === 'type' || COMPUTED[type]?.[k]) continue;
      const nv = normalizeValue(type, k, v);
      if (nv !== null && nv !== undefined) rec[k] = nv;
    }
    rec.version = 1;
    rec.meta = { created: now, updated: now };
    t.set(id, rec);
    if (!quiet) this.saveSoon();
    return rec;
  }

  /**
   * Updates (or creates) a record. With `fields`, exactly those fields are written, so null clears them (C3 merge
   * with an include spec); without it, every non-null field of `obj` is written.
   */
  merge(type, obj, fields = null) {
    if (!obj.id) throw new Error('merge needs an id.');
    const t = this.table(type);
    const existing = t.get(obj.id);
    if (!existing) {
      const toCreate = fields ? Object.fromEntries(Object.entries(obj).filter(([k]) => k === 'id' || fields.includes(k))) : obj;
      return this.create(type, toCreate);
    }
    const keys = fields || Object.keys(obj).filter((k) => obj[k] !== null && obj[k] !== undefined);
    for (const k of keys) {
      if (k === 'id' || k === 'meta' || k === 'version' || k === 'type' || COMPUTED[type]?.[k]) continue;
      const nv = normalizeValue(type, k, obj[k]);
      if (nv === null || nv === undefined) delete existing[k];
      else existing[k] = nv;
    }
    existing.version = (existing.version || 0) + 1;
    existing.meta = { ...(existing.meta || {}), updated: new Date().toISOString() };
    this.saveSoon();
    return existing;
  }

  remove(type, id) {
    const ok = this.table(type).delete(id);
    if (ok) this.saveSoon();
    return ok;
  }

  // ---------- C3-style fetch ----------

  /** Implements `Type.fetch(spec)`: returns `{ objs, count, hasMore }`. */
  fetch(type, spec = {}) {
    let rows = this.all(type);
    if (spec.filter) {
      const pred = compileFilter(spec.filter);
      rows = rows.filter((r) => pred((p) => this.path(type, r, p)));
    }
    if (spec.order) rows = sortRows(rows, spec.order, (r, p) => this.path(type, r, p));
    const count = rows.length;
    const offset = spec.offset || 0;
    const limit = spec.limit && spec.limit > 0 ? spec.limit : rows.length;
    const page = rows.slice(offset, offset + limit);
    return { type: `FetchResult<${type}>`, objs: page.map((r) => this.project(type, r, spec.include)), count, hasMore: offset + limit < count };
  }

  /** Value at a dotted path (`club.name`, `meta.created`, `recruitmentEvent.club.id`), following references. */
  path(type, rec, dotted) {
    let curType = type;
    let cur = rec;
    const parts = dotted.split('.');
    for (let i = 0; i < parts.length; i += 1) {
      if (cur === null || cur === undefined) return undefined;
      const p = parts[i];
      const refType = curType && REFS[curType]?.[p];
      let next;
      if (COMPUTED[curType]?.[p]) next = COMPUTED[curType][p](this, cur);
      else next = cur[p];
      if (refType && next && i < parts.length - 1 && parts[i + 1] !== 'id') {
        next = this.raw(refType, next.id);
        curType = refType;
      } else if (refType) {
        curType = refType;
      } else {
        curType = null;
      }
      cur = next;
    }
    return cur;
  }

  /** The record limited to the `include` paths (string or array); everything when no include is given. */
  project(type, rec, include) {
    const paths = parseInclude(include);
    if (!paths || paths.includes('this')) return this.publicCopy(type, this.withComputed(type, rec));
    const out = { id: rec.id };
    for (const p of paths) this.copyPath(type, rec, p.split('.'), out);
    return out;
  }

  publicCopy(type, rec) {
    const hidden = PRIVATE_FIELDS[type];
    if (!hidden) return rec;
    const out = { ...rec };
    for (const f of hidden) delete out[f];
    return out;
  }

  copyPath(type, rec, parts, out) {
    if (!rec) return;
    const [head, ...rest] = parts;
    if (PRIVATE_FIELDS[type]?.has(head)) return;
    const refType = type && REFS[type]?.[head];
    let value = COMPUTED[type]?.[head] ? COMPUTED[type][head](this, rec) : rec[head];
    if (value === undefined || value === null) return;
    if (rest.length === 0) {
      out[head] = value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : value;
      return;
    }
    if (refType) {
      const target = this.raw(refType, value.id);
      out[head] = out[head] || { id: value.id };
      if (target) this.copyPath(refType, target, rest, out[head]);
      return;
    }
    if (typeof value === 'object') {
      out[head] = out[head] || {};
      this.copyPath(null, value, rest, out[head]);
    }
  }
}

function parseInclude(include) {
  if (!include) return null;
  const list = Array.isArray(include) ? include : String(include).split(',');
  const paths = list.map((s) => s.trim()).filter(Boolean);
  return paths.length ? paths : null;
}

// ---------- Filters: the subset of C3 filter syntax the UI and this server use ----------

function splitTopLevel(text, sep) {
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') depth -= 1;
    else if (depth === 0 && text.startsWith(sep, i)) {
      out.push(text.slice(start, i));
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

function literal(text) {
  const t = text.trim();
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1);
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

/** Compiles a filter string into `(getPath) => boolean`. Supports ==, !=, >=, <=, >, <, &&, ||, intersects, exists. */
export function compileFilter(filter) {
  const ors = splitTopLevel(filter, '||');
  if (ors.length > 1) {
    const preds = ors.map(compileFilter);
    return (get) => preds.some((p) => p(get));
  }
  const ands = splitTopLevel(filter, '&&');
  if (ands.length > 1) {
    const preds = ands.map(compileFilter);
    return (get) => preds.every((p) => p(get));
  }
  let clause = ands[0] || '';
  while (clause.startsWith('(') && clause.endsWith(')')) clause = clause.slice(1, -1).trim();
  let m = clause.match(/^(!?)exists\(\s*([\w.]+)\s*\)$/);
  if (m) {
    const neg = m[1] === '!';
    const field = m[2];
    return (get) => {
      const v = get(field);
      const has = v !== undefined && v !== null && !(typeof v === 'object' && !Array.isArray(v) && !v.id && Object.keys(v).length === 0);
      return neg ? !has : has;
    };
  }
  m = clause.match(/^intersects\(\s*([\w.]+)\s*,\s*\[(.*)\]\s*\)$/s);
  if (m) {
    const field = m[1];
    const values = new Set(splitTopLevel(m[2], ',').map(literal));
    return (get) => {
      const v = get(field);
      return Array.isArray(v) ? v.some((x) => values.has(x)) : values.has(v);
    };
  }
  m = clause.match(/^([\w.]+)\s*(==|!=|>=|<=|>|<)\s*(.+)$/s);
  if (m) {
    const [, field, op, rawValue] = m;
    const value = literal(rawValue);
    return (get) => {
      let v = get(field);
      if (op === '==') return v === value || (v === undefined && value === null);
      if (op === '!=') return !(v === value || (v === undefined && value === null));
      if (v === undefined || v === null) return false;
      let w = value;
      if (typeof v === 'string' && typeof w === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) {
        v = Date.parse(v);
        w = Date.parse(w);
      }
      if (op === '>=') return v >= w;
      if (op === '<=') return v <= w;
      if (op === '>') return v > w;
      return v < w;
    };
  }
  throw new Error(`Unsupported filter: ${clause}`);
}

function sortRows(rows, order, get) {
  const keys = splitTopLevel(order, ',').map((o) => {
    const m = o.match(/^(ascending|descending)\(\s*([\w.]+)\s*\)$/);
    if (m) return { dir: m[1] === 'descending' ? -1 : 1, field: m[2] };
    const [field, dir] = o.split(/\s+/);
    return { dir: dir && dir.toLowerCase().startsWith('desc') ? -1 : 1, field };
  });
  return [...rows].sort((a, b) => {
    for (const { dir, field } of keys) {
      const va = get(a, field);
      const vb = get(b, field);
      if (va === vb) continue;
      if (va === undefined || va === null) return 1;
      if (vb === undefined || vb === null) return -1;
      const c = typeof va === 'string' ? va.localeCompare(vb) : va < vb ? -1 : 1;
      if (c !== 0) return c * dir;
    }
    return 0;
  });
}
