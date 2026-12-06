/**
 * Session-scoped employee IDs.
 *
 * One Session owns exactly one monotonic `E-000042` employee ID. The counter
 * never rewinds, so the ID of a deleted Session is never reissued, and a
 * Session id is never hashed into an employee ID.
 *
 * The `A-xxxx` / `S-xxxx` / `L-xxxx` codenames in lib/codename.js stay Agent
 * audit codes: they are readable, deterministic and stable, but they are not
 * employee IDs and never become one.
 *
 * State lives in one profile-local JSON file:
 *
 *   { "version": 1, "next": 42, "sessions": { "session-xxxx": { "employeeId": "E-000042", "createdAt": 0 } } }
 *
 * `next` only moves forward. Deleting a Session removes its mapping and never
 * gives its number to another Session.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';

export const VERSION = 1;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const EMPLOYEE_ID_RE = /^E-(\d{6,})$/;
const SESSION_KEY_RE = new RegExp(`^(?:(?:session|subagent)-)?${UUID}$`, 'i');
const SUBAGENT_KEY_RE = new RegExp(`^subagent-(${UUID})$`, 'i');
const MAX_KEY_LENGTH = 200;

/** Default registry location: next to state.json, inside the DSH profile. */
export function identityFilePath() {
  const profileDir = path.resolve(process.env.DSH_PROFILE_DIR
    || path.join(os.homedir(), '.dsh', 'profiles', process.env.DSH_PROFILE || 'desktop'));
  return path.join(profileDir, 'dsh-dshtipsandemail', 'identity.json');
}

/** True for a generated `E-000042`-style employee ID. */
export function isEmployeeId(value) {
  return typeof value === 'string' && EMPLOYEE_ID_RE.test(value.trim());
}

/** Format one serial number as an employee ID; six digits, and it keeps growing past 999999. */
export function formatEmployeeId(serial) {
  const value = Number(serial);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('employee ID serial must be a positive integer');
  return `E-${String(value).padStart(6, '0')}`;
}

/** True for a `session-<uuid>`, `subagent-<uuid>` or bare `<uuid>` Session key. */
export function isSessionKey(value) {
  return typeof value === 'string' && SESSION_KEY_RE.test(value.trim());
}

/**
 * Canonical registry key for one Session.
 *
 * `subagent-<uuid>` is a mailbox address that embeds the Session id, and DSH
 * reports subagents by their bare uuid. Both spellings must land on one key,
 * otherwise a single subagent Session would own two employee IDs.
 */
export function canonicalSessionKey(value) {
  const raw = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  if (raw === '') return '';
  if (raw.length > MAX_KEY_LENGTH) return '';
  const subagent = SUBAGENT_KEY_RE.exec(raw);
  return subagent === null ? raw : subagent[1];
}

function serialOf(employeeId) {
  const match = EMPLOYEE_ID_RE.exec(String(employeeId ?? '').trim());
  return match === null ? 0 : Number(match[1]);
}

function empty() {
  return { version: VERSION, next: 1, sessions: {} };
}

function matchesScope(key, scope) {
  if (scope === undefined || scope === null) return true;
  if (typeof scope === 'function') return scope(key) === true;
  if (scope instanceof RegExp) return scope.test(key);
  return key.startsWith(String(scope));
}

/**
 * Validate and repair one parsed file.
 *
 * Nothing on disk is trusted: malformed records are dropped, duplicate
 * employee IDs are renumbered above the current counter (never reusing an
 * issued number), and `next` is lifted past every ID that already exists.
 */
function sanitize(raw) {
  const state = empty();
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { state, repaired: true };
  let repaired = raw.version !== VERSION;
  if (Number.isInteger(raw.next) && raw.next >= 1) state.next = raw.next;
  else repaired = true;
  const source = raw.sessions !== null && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions) ? raw.sessions : null;
  if (source === null) repaired = true;
  const assigned = new Set();
  let highest = 0;
  for (const [rawKey, value] of Object.entries(source ?? {})) {
    const key = canonicalSessionKey(rawKey);
    const employeeId = typeof value?.employeeId === 'string' ? value.employeeId.trim() : '';
    if (key === '' || !isEmployeeId(employeeId)) {
      repaired = true;
      continue;
    }
    // A key spelled `subagent-<uuid>` names the same Session as the bare uuid.
    if (key !== rawKey.trim()) repaired = true;
    if (state.sessions[key] !== undefined) {
      repaired = true;
      continue;
    }
    let finalId = employeeId;
    if (assigned.has(finalId)) {
      // Two Sessions cannot share one employee ID: renumber the later record.
      repaired = true;
      let serial = Math.max(state.next, highest + 1);
      while (assigned.has(formatEmployeeId(serial))) serial += 1;
      finalId = formatEmployeeId(serial);
    }
    const createdAt = Number.isFinite(value?.createdAt) ? value.createdAt : Date.now();
    if (!Number.isFinite(value?.createdAt)) repaired = true;
    assigned.add(finalId);
    highest = Math.max(highest, serialOf(finalId));
    state.sessions[key] = { employeeId: finalId, createdAt };
  }
  const next = Math.max(state.next, highest + 1);
  if (next !== state.next) {
    state.next = next;
    repaired = true;
  }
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
      try { fs.chmodSync(this.file, 0o600); } catch { /* best-effort on filesystems without POSIX modes */ }
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // Keep the damaged file for inspection. The counter restarts at one because
      // nothing on disk proves which numbers were already issued.
      try {
        if (fs.existsSync(this.file)) fs.renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch {
        // Keep the original file when the backup move fails; the empty state is still usable.
      }
      return empty();
    }
    const { state, repaired } = sanitize(parsed);
    if (repaired) {
      this.state = state;
      try {
        this.#persist();
      } catch {
        // Keep the repaired state in memory even when the repair write fails.
      }
    }
    return state;
  }

  #persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp-${process.pid}-${randomUUID()}`;
    fs.writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* best-effort on filesystems without POSIX modes */ }
  }

  #key(sessionId) {
    const key = canonicalSessionKey(sessionId);
    if (key === '') throw new Error('session id is required');
    return key;
  }

  /** The employee ID owned by this Session, or `null` when it was never allocated. */
  peek(sessionId) {
    const key = canonicalSessionKey(sessionId);
    if (key === '') return null;
    const record = this.state.sessions[key];
    return record === undefined ? null : { sessionId: key, employeeId: record.employeeId, createdAt: record.createdAt };
  }

  /**
   * Return the one employee ID owned by this Session, allocating on first use.
   *
   * A failed write rolls the allocation back and rethrows: an employee ID that
   * is not durable could be handed to a different Session after a restart.
   */
  get(sessionId) {
    const key = this.#key(sessionId);
    const existing = this.state.sessions[key];
    if (existing !== undefined) return { sessionId: key, employeeId: existing.employeeId, createdAt: existing.createdAt };
    const used = new Set(Object.values(this.state.sessions).map((record) => record.employeeId));
    let serial = this.state.next;
    while (used.has(formatEmployeeId(serial))) serial += 1;
    const record = { employeeId: formatEmployeeId(serial), createdAt: Date.now() };
    const previousNext = this.state.next;
    this.state.sessions[key] = record;
    this.state.next = serial + 1;
    try {
      this.#persist();
    } catch (error) {
      delete this.state.sessions[key];
      this.state.next = previousNext;
      throw error;
    }
    return { sessionId: key, employeeId: record.employeeId, createdAt: record.createdAt };
  }

  /** Allocate an ID for every listed Session that does not have one yet. */
  ensureAll(sessionIds) {
    const created = [];
    for (const value of sessionIds ?? []) {
      const key = canonicalSessionKey(value);
      if (key === '' || this.state.sessions[key] !== undefined) continue;
      created.push(this.get(key));
    }
    return created;
  }

  /** Remove the mapping when a Session is deleted. The counter is not reused. */
  remove(sessionId) {
    const key = canonicalSessionKey(sessionId);
    if (key === '' || this.state.sessions[key] === undefined) return false;
    delete this.state.sessions[key];
    this.#persist();
    return true;
  }

  /**
   * Drop mappings for Sessions that no longer exist.
   *
   * `knownSessionIds` must enumerate every Session that can still come back; an
   * empty set is treated as "no authority" and prunes nothing, because a bad
   * enumeration would otherwise renumber live Sessions. `scope` narrows the
   * pruning to ids this caller can actually enumerate (by default every id,
   * e.g. pass `'session-'` when subagent Sessions are not enumerable).
   */
  reconcile(knownSessionIds, { scope } = {}) {
    const known = new Set();
    for (const value of knownSessionIds ?? []) {
      const key = canonicalSessionKey(value);
      if (key !== '') known.add(key);
    }
    const kept = Object.keys(this.state.sessions).length;
    if (known.size === 0) return { removed: [], known: 0, kept };
    const removed = [];
    for (const key of Object.keys(this.state.sessions)) {
      if (!matchesScope(key, scope) || known.has(key)) continue;
      delete this.state.sessions[key];
      removed.push(key);
    }
    if (removed.length > 0) this.#persist();
    return { removed, known: known.size, kept: this.#count() };
  }

  #count() {
    return Object.keys(this.state.sessions).length;
  }

  /** One row per Session, oldest employee ID first. */
  list() {
    return Object.entries(this.state.sessions)
      .map(([sessionId, value]) => ({ sessionId, employeeId: value.employeeId, createdAt: value.createdAt }))
      .sort((left, right) => serialOf(left.employeeId) - serialOf(right.employeeId));
  }

  /** The next serial the registry will hand out; useful for diagnostics only. */
  get next() {
    return this.state.next;
  }

  get size() {
    return this.#count();
  }
}
