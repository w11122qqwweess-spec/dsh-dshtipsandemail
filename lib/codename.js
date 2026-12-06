/** Stable human-facing employee ID for one Agent session. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function agentCodename(sessionId) {
  const id = String(sessionId);
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash = Math.imul(hash ^ id.charCodeAt(index), 16777619) >>> 0;
  }
  let code = '';
  for (let index = 0; index < 4; index += 1) {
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
