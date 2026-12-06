import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { IdentityStore } from '../lib/identity.js';

async function tempFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-identity-'));
  return path.join(dir, 'identity.json');
}

test('one Session gets exactly one monotonic employee ID', async () => {
  const file = await tempFile();
  const store = new IdentityStore(file);
  const a = store.get('session-a');
  const again = store.get('session-a');
  const b = store.get('session-b');
  const child = store.get('subagent-c');
  assert.match(a.employeeId, /^[MS]-\d{6}$/);
  assert.equal(a.employeeId, again.employeeId);
  assert.notEqual(a.employeeId, b.employeeId);
  assert.notEqual(b.employeeId, child.employeeId);
  assert.deepEqual(store.next, { main: 3, sub: 2 });
});

test('deleting a Session removes its mapping but never reuses its number', async () => {
  const file = await tempFile();
  const store = new IdentityStore(file);
  const first = store.get('session-a').employeeId;
  assert.equal(store.remove('session-a'), true);
  assert.equal(store.remove('session-a'), false);
  const next = store.get('session-b').employeeId;
  assert.notEqual(next, first);
  assert.ok(Number(next.slice(2)) > Number(first.slice(2)));
});

test('sanitize lifts the counter above existing IDs after a damaged file', async () => {
  const file = await tempFile();
  await fs.writeFile(file, JSON.stringify({ version: 2, nextMain: 1, nextSub: 1, sessions: {
    'session-old': { employeeId: 'M-000009', createdAt: 1 },
  } }));
  const store = new IdentityStore(file);
  const next = store.get('session-new');
  assert.equal(next.employeeId, 'M-000010');
});
