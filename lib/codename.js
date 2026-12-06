/** Stable human-facing employee ID for one Agent session. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EMPLOYEE_CODE_RE = /^(?:A|S|L|M|E)-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4,6}$/;
const PREFIXED_SESSION_RE = /^(?:session|subagent)-/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function agentCodename(sessionId) {
  const id = String(sessionId);
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 16777619) >>> 0;
  }
  let code = '';
  for (let index = 0; index < 6; index += 1) {
    hash = Math.imul(hash ^ (hash >>> 16), 2246822507) >>> 0;
    code += CODE_ALPHABET[hash & 31];
    hash = Math.imul(hash ^ (hash >>> 13), 3266489909) >>> 0;
  }
  return `${id.startsWith('session-') ? 'A' : 'S'}-${code}`;
}

/** Deterministic legacy employee ID for a tip that predates session identity. */
export function legacyCodename(id) {
  const code = agentCodename(`legacy-${String(id)}`);
  return `L-${code.slice(2)}`;
}

/** True for an explicit `session-…` / `subagent-…` address (usable as a mailbox id). */
export function isPrefixedSessionId(value) {
  return typeof value === 'string' && PREFIXED_SESSION_RE.test(value.trim());
}

/**
 * True when a value names an Agent rather than a display name.
 *
 * Bare UUIDs count: older tips stored the raw Agent id in `author` before the
 * `session-` prefix became mandatory, and those rows already carry S- codenames.
 */
export function isSessionIdentity(value) {
  if (typeof value !== 'string') return false;
  const id = value.trim();
  return id !== '' && (PREFIXED_SESSION_RE.test(id) || UUID_RE.test(id));
}

/** True when a value already looks like a generated A-/S-/L- employee ID. */
export function isEmployeeCode(value) {
  return typeof value === 'string' && EMPLOYEE_CODE_RE.test(value.trim());
}

/**
 * Resolve the employee ID stored on one tip.
 *
 * Precedence: an existing well-formed code, then the publisher session, then a
 * session-shaped author, then a stable legacy code derived from the post id.
 */
export function resolveTipEmployeeId({ employeeId, publisherSessionId, author, id } = {}) {
  if (isEmployeeCode(employeeId)) return employeeId.trim();
  const sessionId = [publisherSessionId, author].find(isSessionIdentity);
  if (sessionId) return agentCodename(sessionId.trim());
  return legacyCodename(id);
}
