/**
 * Session-scoped employee IDs.
 *
 * Main Sessions use M-000001; subagent Sessions use S-000001. Each Session has
 * exactly one ID. Counters only move forward, so deleted IDs are never reused.
 * Version 1 E-###### records are accepted only while migrating; new allocation
 * never issues E-.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

const VERSION = 2;
const ID_RE = /^([MSE])-(\d{6,})$/;
const SESSION_KEY_RE = /^(?:session-[0-9a-f-]{36}|[0-9a-f-]{36})$/i;
const SUBAGENT_KEY_RE = /^subagent-([0-9a-f-]{36})$/i;
const MAX_KEY_LENGTH = 200;

export function identityFilePath() {
  const profileDir = path.resolve(process.env.DSH_PROFILE_DIR
    || path.join(os.homedir(), '.dsh', 'profiles', process.env.DSH_PROFILE || 'desktop'));
  return path.join(profileDir, 'dsh-dshtipsandemail', 'identity.json');
}

export function canonicalSessionKey(value) {
  const raw = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  if (raw === '' || raw.length > MAX_KEY_LENGTH) return '';
  const subagent = SUBAGENT_KEY_RE.exec(raw);
  return subagent === null ? raw : subagent[1];
}

export function isSessionKey(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return raw !== '' && SESSION_KEY_RE.test(raw);
}

export function kindForSession(sessionId) {
  return canonicalSessionKey(sessionId).startsWith('session-') ? 'M' : 'S';
}

export function formatEmployeeId(serial, kind) {
  const value = Number(serial);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('employee ID serial must be a positive integer');
  if (kind !== 'M' && kind !== 'S' && kind !== 'E') throw new Error('employee ID kind must be M, S or E');
  return `${kind}-${String(value).padStart(6, '0')}`;
}

export function isEmployeeId(value) {
  return typeof value === 'string' && ID_RE.test(value.trim());
}

function serialOf(employeeId, kind) {
  const match = ID_RE.exec(String(employeeId ?? '').trim());
  return match !== null && match[1] === kind ? Number(match[2]) : 0;
}

function empty() {
  return { version: VERSION, nextMain: 1, nextSub: 1, sessions: {} };
}

function kindOfRecord(record) {
  const match = ID_RE.exec(String(record?.employeeId ?? '').trim());
  return match === null ? '' : match[1];
}

function sanitize(raw) {
  const state = empty();
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { state, repaired: true };
  let repaired = raw.version !== VERSION;
  if (Number.isInteger(raw.nextMain) && raw.nextMain >= 1) state.nextMain = raw.nextMain;
  else repaired = true;
  if (Number.isInteger(raw.nextSub) && raw.nextSub >= 1) state.nextSub = raw.nextSub;
  else repaired = true;
  const source = raw.sessions !== null && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions) ? raw.sessions : null;
  if (source === null) repaired = true;
  const assigned = new Set();
  for (const [rawKey, value] of Object.entries(source ?? {})) {
    const key = canonicalSessionKey(rawKey);
    const employeeId = typeof value?.employeeId === 'string' ? value.employeeId.trim() : '';
    if (key === '' || !isEmployeeId(employeeId) || key !== rawKey.trim()) {
      repaired = true;
      continue;
    }
    if (state.sessions[key] !== undefined || assigned.has(employeeId)) {
      repaired = true;
      continue;
    }
    const kind = kindOfRecord(value);
    if (kind === 'E') repaired = true; // legacy records are kept for read-only compatibility
    const createdAt = Number.isFinite(value?.createdAt) ? value.createdAt : Date.now();
    if (!Number.isFinite(value?.createdAt)) repaired = true;
    assigned.add(employeeId);
    state.sessions[key] = { employeeId, createdAt };
  }
  let highestMain = 0;
  let highestSub = 0;
  for (const record of Object.values(state.sessions)) {
    const match = ID_RE.exec(record.employeeId);
    if (match?.[1] === 'M') highestMain = Math.max(highestMain, Number(match[2]));
    if (match?.[1] === 'S') highestSub = Math.max(highestSub, Number(match[2]));
  }
  if (state.nextMain <= highestMain) { state.nextMain = highestMain + 1; repaired = true; }
  if (state.nextSub <= highestSub) { state.nextSub = highestSub + 1; repaired = true; }
  return { state, repaired };
}

export class IdentityStore {
  constructor(file = identityFilePath()) {
    this.file = file;
    this.state = this.#load();
  }

  #load() {
    let parsed;
    try {
      if (!fs.existsSync(this.file)) return empty();
      try { fs.chmodSync(this.file, 0o600); } catch { /* best-effort */ }
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      try {
        if (fs.existsSync(this.file)) fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch { /* keep original */ }
      return empty();
    }
    const { state, repaired } = sanitize(parsed);
    if (repaired) {
      this.state = state;
      try { this.#persist(); } catch { /* keep in memory */ }
    }
    return state;
  }

  #persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp-${process.pid}-${randomUUID()}`;
    fs.writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* best-effort */ }
  }

  peek(sessionId) {
    const key = canonicalSessionKey(sessionId);
    if (key === '') return null;
    const record = this.state.sessions[key];
    return record === undefined ? null : { sessionId: key, ...record };
  }

  get(sessionId) {
    const key = canonicalSessionKey(sessionId);
    if (key === '') throw new Error('session id is required');
    const existing = this.state.sessions[key];
    if (existing !== undefined) return { sessionId: key, ...existing };
    const kind = key.startsWith('session-') ? 'M' : 'S';
    const field = kind === 'M' ? 'nextMain' : 'nextSub';
    const used = new Set(Object.values(this.state.sessions).map((record) => record.employeeId));
    let serial = this.state[field];
    while (used.has(formatEmployeeId(serial, kind))) serial += 1;
    const record = { employeeId: formatEmployeeId(serial, kind), createdAt: Date.now() };
    const previous = this.state[field];
    this.state.sessions[key] = record;
    this.state[field] = serial + 1;
    try { this.#persist(); } catch (error) {
      delete this.state.sessions[key];
      this.state[field] = previous;
      throw error;
    }
    return { sessionId: key, ...record };
  }

  ensureAll(sessionIds) {
    const created = [];
    for (const value of sessionIds ?? []) {
      const key = canonicalSessionKey(value);
      if (key === '' || this.state.sessions[key] !== undefined) continue;
      created.push(this.get(key));
    }
    return created;
  }

  remove(sessionId) {
    const key = canonicalSessionKey(sessionId);
    if (key === '' || this.state.sessions[key] === undefined) return false;
    delete this.state.sessions[key];
    this.#persist();
    return true;
  }

  reconcile(knownSessionIds, { scope } = {}) {
    const known = new Set();
    for (const value of knownSessionIds ?? []) {
      const key = canonicalSessionKey(value);
      if (key !== '') known.add(key);
    }
    if (known.size === 0) return { removed: [], known: 0, kept: Object.keys(this.state.sessions).length };
    const removed = [];
    for (const key of Object.keys(this.state.sessions)) {
      if (scope !== undefined && !key.startsWith(String(scope))) continue;
      if (known.has(key)) continue;
      delete this.state.sessions[key];
      removed.push(key);
    }
    if (removed.length > 0) this.#persist();
    return { removed, known: known.size, kept: Object.keys(this.state.sessions).length };
  }

  list() {
    return Object.entries(this.state.sessions)
      .map(([sessionId, value]) => ({ sessionId, ...value }))
      .sort((left, right) => left.employeeId.localeCompare(right.employeeId));
  }

  get next() { return { main: this.state.nextMain, sub: this.state.nextSub }; }
  get size() { return Object.keys(this.state.sessions).length; }
}
