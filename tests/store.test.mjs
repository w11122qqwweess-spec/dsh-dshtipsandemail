import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { TipsAndEmailStore } from '../lib/store.js';
import {
  agentCodename,
  isEmployeeCode,
  isSessionIdentity,
  legacyCodename,
  resolveTipEmployeeId,
} from '../lib/codename.js';

const CODE_RE = /^(?:A|S|L|M|E)-[A-Z2-9]{4,6}$/;
const SESSION_A = 'session-11111111-1111-1111-1111-111111111111';
const SESSION_S = 'subagent-22222222-2222-2222-2222-222222222222';
const BARE_ID = 'a84814ab-8b5c-4146-8a0e-867f9a353bb9';

async function tempFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-store-'));
  return path.join(dir, 'state.json');
}

function tip(overrides = {}) {
  return {
    id: 'p-legacy',
    title: 'Legacy',
    body: 'body',
    tags: [],
    author: 'DSH',
    createdAt: 1,
    kind: 'tip',
    subject: 'Legacy',
    publisher: 'old',
    task: 't',
    focus: 'f',
    replies: [],
    ...overrides,
  };
}

async function writeState(file, posts, extra = {}) {
  const state = { version: 1, posts, messages: [], createdAt: 1, updatedAt: 1, ...extra };
  await fs.writeFile(file, JSON.stringify(state), 'utf8');
  return state;
}

async function readState(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

function byId(snapshot, postId) {
  const post = snapshot.posts.find((entry) => entry.id === postId);
  assert.ok(post, `post ${postId} is missing`);
  return post;
}

test('posts, replies, mails and persists across reload', async () => {
  const file = await tempFile();
  const store = new TipsAndEmailStore(file);
  const post = store.post({ title: 'Finding', body: 'A durable note.', tags: ['dsh', 'note'] });
  assert.equal(post.title, 'Finding');
  store.reply({ postId: post.id, body: 'Reply body' });
  const mail = store.send({ subject: 'Hello', body: 'Mail body', to: 'me' });
  const reply = store.replyMail({ messageId: mail.id, body: 'Threaded answer', from: 'me' });
  assert.equal(reply.replyTo, mail.id);
  assert.equal(reply.threadId, mail.id);
  assert.equal(reply.subject, 'Re: Hello');
  assert.equal(mail.read, false);

  const snapshot = store.snapshot();
  assert.equal(snapshot.stats.posts, 1);
  assert.equal(snapshot.stats.replies, 1);
  assert.equal(snapshot.stats.messages, 2);
  assert.equal(snapshot.stats.unread, 2);

  const reloaded = new TipsAndEmailStore(file);
  const again = reloaded.snapshot();
  assert.equal(again.posts[0].title, 'Finding');
  assert.equal(again.posts[0].replies[0].body, 'Reply body');
  assert.equal(again.messages[0].subject, 'Re: Hello');
  assert.equal(again.stats.unread, 2);
});

test('marks mail read and started idempotently at the storage layer', async () => {
  const file = await tempFile();
  const store = new TipsAndEmailStore(file);
  const mail = store.send({ subject: 'Task', body: 'Do it' });
  const read = store.markRead(mail.id, true);
  assert.equal(read.read, true);
  const started = store.markStarted(mail.id, 'session-123');
  assert.equal(started.startedSessionId, 'session-123');
  const snapshot = store.snapshot();
  assert.equal(snapshot.stats.unread, 0);
  assert.equal(snapshot.messages[0].startedSessionId, 'session-123');
});

test('every legacy tip leaves the store with a shaped, non-empty employee ID', async () => {
  const file = await tempFile();
  await writeState(file, [
    tip({ id: 'p-session', author: SESSION_A, publisherSessionId: SESSION_A }),
    tip({ id: 'p-author', author: SESSION_A }),
    tip({ id: 'p-subagent', author: SESSION_S }),
    tip({ id: 'p-bare', author: BARE_ID }),
    tip({ id: 'p-legacy' }),
    tip({ id: 'p-blank', employeeId: '   ' }),
    tip({ id: 'p-junk', employeeId: 'employee-1' }),
    { id: 'p-post', title: 'Plain', body: 'body', tags: [], createdAt: 1 },
  ]);
  const snapshot = new TipsAndEmailStore(file).snapshot();

  for (const post of snapshot.posts.filter((entry) => entry.kind === 'tip')) {
    assert.equal(typeof post.employeeId, 'string', `${post.id} keeps a string employeeId`);
    assert.match(post.employeeId, CODE_RE, `${post.id} keeps a shaped employeeId`);
  }
  assert.equal(byId(snapshot, 'p-post').employeeId, null, 'a plain post never gets an employee ID');

  const stored = await readState(file);
  for (const post of stored.posts.filter((entry) => entry.kind === 'tip')) {
    assert.match(post.employeeId, CODE_RE, `${post.id} was written back to disk`);
  }
});

test('backfills from publisherSessionId, author and post id in that order', async () => {
  const file = await tempFile();
  await writeState(file, [
    tip({ id: 'p-from-session', author: SESSION_A, publisherSessionId: SESSION_A }),
    tip({ id: 'p-from-author', author: SESSION_A }),
    tip({ id: 'p-from-bare-author', author: BARE_ID }),
    tip({ id: 'p-from-id' }),
  ]);
  const snapshot = new TipsAndEmailStore(file).snapshot();

  assert.equal(byId(snapshot, 'p-from-session').employeeId, agentCodename(SESSION_A));
  assert.match(byId(snapshot, 'p-from-session').employeeId, /^A-/);
  assert.equal(byId(snapshot, 'p-from-author').employeeId, agentCodename(SESSION_A));
  assert.equal(byId(snapshot, 'p-from-author').publisherSessionId, SESSION_A, 'author backfills the session id');
  assert.equal(byId(snapshot, 'p-from-bare-author').employeeId, agentCodename(BARE_ID));
  assert.equal(byId(snapshot, 'p-from-bare-author').publisherSessionId, null, 'a bare id is never stored as a mailbox address');
  assert.equal(byId(snapshot, 'p-from-id').employeeId, legacyCodename('p-from-id'));
  assert.match(byId(snapshot, 'p-from-id').employeeId, /^L-/);
});

test('a display-name author is not mistaken for an Agent session', async () => {
  const file = await tempFile();
  await writeState(file, [tip({ id: 'p-named', author: 'paint', publisher: 'paint' })]);
  const employeeId = byId(new TipsAndEmailStore(file).snapshot(), 'p-named').employeeId;
  assert.equal(employeeId, legacyCodename('p-named'));
  assert.doesNotMatch(employeeId, /^S-/, 'a display name must not mint an S- code');
});

test('keeps a well-formed existing code and replaces a malformed one', async () => {
  const file = await tempFile();
  await writeState(file, [
    tip({ id: 'p-keep-a', author: 'DSH', employeeId: 'A-ABCD' }),
    tip({ id: 'p-keep-l', author: 'DSH', employeeId: 'L-YQUW' }),
    tip({ id: 'p-empty', author: 'DSH', employeeId: '' }),
    tip({ id: 'p-number', author: SESSION_A, employeeId: 42 }),
    tip({ id: 'p-lower', author: SESSION_A, employeeId: 'a-abcd' }),
  ]);
  const snapshot = new TipsAndEmailStore(file).snapshot();

  assert.equal(byId(snapshot, 'p-keep-a').employeeId, 'A-ABCD');
  assert.equal(byId(snapshot, 'p-keep-l').employeeId, 'L-YQUW');
  assert.equal(byId(snapshot, 'p-empty').employeeId, legacyCodename('p-empty'));
  assert.equal(byId(snapshot, 'p-number').employeeId, agentCodename(SESSION_A));
  assert.equal(byId(snapshot, 'p-lower').employeeId, agentCodename(SESSION_A));
});

test('repairs a blank tip subject and publisher instead of keeping empty fields', async () => {
  const file = await tempFile();
  await writeState(file, [tip({
    id: 'p-blank-meta',
    author: SESSION_A,
    publisherSessionId: SESSION_A,
    subject: '   ',
    publisher: '',
    task: 'Task text',
  })]);
  const post = byId(new TipsAndEmailStore(file).snapshot(), 'p-blank-meta');
  assert.equal(post.subject, 'Task text');
  assert.equal(post.publisher, SESSION_A);
  assert.equal(post.employeeId, agentCodename(SESSION_A));
});

test('legacy codes stay stable across reloads and do not rewrite the file again', async () => {
  const file = await tempFile();
  await writeState(file, [tip({ id: 'p-stable', author: 'DSH' })]);

  const first = new TipsAndEmailStore(file).snapshot();
  const firstCode = byId(first, 'p-stable').employeeId;
  assert.equal(firstCode, legacyCodename('p-stable'));

  // Prove the second construction is a read: a rewrite would stamp updatedAt with now.
  const migrated = await readState(file);
  migrated.updatedAt = 1;
  await fs.writeFile(file, `${JSON.stringify(migrated, null, 2)}\n`, 'utf8');

  const second = new TipsAndEmailStore(file).snapshot();
  assert.equal(byId(second, 'p-stable').employeeId, firstCode);
  assert.equal((await readState(file)).updatedAt, 1, 'an already migrated state is not rewritten');
});

test('drops employee IDs that an earlier backfill wrote onto plain posts', async () => {
  const file = await tempFile();
  await writeState(file, [
    { id: 'p-polluted', title: 'Plain', body: 'body', tags: [], createdAt: 1, kind: 'post', author: 'DSH', employeeId: 'L-YQUW' },
    { id: 'p-clean', title: 'Other', body: 'body', tags: [], createdAt: 1, kind: 'post', author: 'DSH' },
  ]);
  const snapshot = new TipsAndEmailStore(file).snapshot();
  assert.equal(byId(snapshot, 'p-polluted').employeeId, null);
  assert.equal(byId(snapshot, 'p-clean').employeeId, null);
  const stored = await readState(file);
  assert.equal(stored.posts.find((post) => post.id === 'p-polluted').employeeId, null);
});

test('keeps the migrated state in memory when the write-back fails', async () => {
  const file = await tempFile();
  const state = await writeState(file, [tip({ id: 'p-readonly', author: SESSION_A, publisherSessionId: SESSION_A })]);
  const budget = Buffer.byteLength(JSON.stringify(state), 'utf8');
  const before = await fs.readFile(file, 'utf8');

  const store = new TipsAndEmailStore(file, { maxFileBytes: budget });
  assert.equal(store.error, '');
  assert.equal(byId(store.snapshot(), 'p-readonly').employeeId, agentCodename(SESSION_A));
  assert.equal(await fs.readFile(file, 'utf8'), before, 'the unreadable write leaves the file untouched');
  // Saving a new entry also fails, and the store stays usable but honest about it.
  assert.throws(() => store.post({ title: 'later', body: 'x'.repeat(400) }), /too large/);
  assert.equal(byId(store.snapshot(), 'p-readonly').employeeId, agentCodename(SESSION_A));
});

test('writes an employee ID on a new tip and none on a new post', async () => {
  const file = await tempFile();
  const store = new TipsAndEmailStore(file);
  const tipWithSession = store.post({ title: 'T', body: 'b', kind: 'tip', author: SESSION_A, publisherSessionId: SESSION_A, subject: 'T' });
  const tipWithoutSession = store.post({ title: 'T2', body: 'b', kind: 'tip', author: 'DSH', subject: 'T2' });
  const plain = store.post({ title: 'P', body: 'b' });

  assert.equal(tipWithSession.employeeId, agentCodename(SESSION_A));
  assert.equal(tipWithoutSession.employeeId, legacyCodename(tipWithoutSession.id));
  assert.equal(plain.employeeId, null);
  const reloaded = new TipsAndEmailStore(file).snapshot();
  assert.equal(byId(reloaded, tipWithSession.id).employeeId, tipWithSession.employeeId);
  assert.equal(byId(reloaded, tipWithoutSession.id).employeeId, tipWithoutSession.employeeId);
  assert.equal(byId(reloaded, plain.id).employeeId, null);
});

test('resolves and validates employee codes as pure helpers', () => {
  assert.equal(isEmployeeCode('A-ABCD'), true);
  assert.equal(isEmployeeCode('L-YQUW'), true);
  assert.equal(isEmployeeCode('S-2345'), true);
  assert.equal(isEmployeeCode('A-ABC'), false);
  assert.equal(isEmployeeCode('X-ABCD'), false);
  assert.equal(isEmployeeCode('a-abcd'), false);
  assert.equal(isEmployeeCode(''), false);
  assert.equal(isEmployeeCode(42), false);

  assert.equal(isSessionIdentity('session-x'), true);
  assert.equal(isSessionIdentity('subagent-x'), true);
  assert.equal(isSessionIdentity(BARE_ID), true);
  assert.equal(isSessionIdentity('DSH'), false);
  assert.equal(isSessionIdentity('paint'), false);
  assert.equal(isSessionIdentity(''), false);
  assert.equal(isSessionIdentity(null), false);

  assert.equal(resolveTipEmployeeId({ employeeId: 'S-ABCD', author: 'DSH', id: 'p-1' }), 'S-ABCD');
  assert.equal(
    resolveTipEmployeeId({ publisherSessionId: SESSION_A, author: BARE_ID, id: 'p-1' }),
    agentCodename(SESSION_A),
  );
  assert.equal(resolveTipEmployeeId({ author: BARE_ID, id: 'p-1' }), agentCodename(BARE_ID));
  assert.equal(resolveTipEmployeeId({ author: 'DSH', id: 'p-1' }), legacyCodename('p-1'));
});

test('rejects empty, oversized and malformed input', async () => {
  const file = await tempFile();
  const store = new TipsAndEmailStore(file);
  assert.throws(() => store.post({ title: '', body: 'x' }), /title/);
  assert.throws(() => store.post({ title: 'x', body: '' }), /body/);
  assert.throws(() => store.post({ title: 'x', body: 'x'.repeat(20001) }), /body/);
  assert.throws(() => store.reply({ postId: 'missing', body: 'x' }), /post not found/);
  assert.throws(() => store.markRead('missing'), /message not found/);
});

test('rejects a write that exceeds the state budget without losing the old file', async () => {
  const file = await tempFile();
  const store = new TipsAndEmailStore(file, { maxFileBytes: 300 });
  assert.throws(
    () => store.post({ title: 'too big', body: 'x'.repeat(1000) }),
    /too large/,
  );
  assert.equal(store.snapshot().posts.length, 0);
  assert.equal((await fs.stat(file).catch(() => null)), null);
});

test('normalizes a damaged entry instead of making the snapshot throw', async () => {
  const file = await tempFile();
  await fs.writeFile(file, JSON.stringify({
    version: 1,
    posts: [{ id: 'p-1', title: 'ok', body: 'body', tags: null, createdAt: 1 }],
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  }), 'utf8');
  const store = new TipsAndEmailStore(file);
  const snapshot = store.snapshot();
  assert.equal(snapshot.posts.length, 1);
  assert.deepEqual(snapshot.posts[0].replies, []);
  assert.equal(snapshot.posts[0].employeeId, null);
});

test('recovers from a corrupt state file without losing the bad copy', async () => {
  const file = await tempFile();
  await fs.writeFile(file, '{not json', 'utf8');
  const store = new TipsAndEmailStore(file);
  assert.ok(store.error);
  assert.equal(store.snapshot().stats.posts, 0);
  const entries = await fs.readdir(path.dirname(file));
  assert.ok(entries.some((name) => name.includes('.corrupt-')));
});


test('skips an oversized attachment record instead of isolating the whole state', async () => {
  const file = await tempFile();
  await writeState(file, [], {
    messages: [{
      id: 'm-1', subject: 'Mail', body: 'Body', from: 'DSH', to: 'me', createdAt: 1,
      attachments: [{ id: 'att-00000000-0000-4000-8000-000000000000', name: 'huge', size: 30000000, type: 'application/octet-stream' }],
    }],
  });
  const store = new TipsAndEmailStore(file);
  assert.equal(store.snapshot().messages.length, 1);
  assert.deepEqual(store.snapshot().messages[0].attachments, []);
});

test('prunes the oldest entry instead of locking a near-limit state', async () => {
  const file = await tempFile();
  const store = new TipsAndEmailStore(file, { maxFileBytes: 1800 });
  store.post({ title: 'first', body: 'a'.repeat(500) });
  store.post({ title: 'second', body: 'b'.repeat(500) });
  const posts = store.snapshot().posts;
  assert.ok(posts.length >= 1);
  assert.equal(posts[0].title, 'second');
});
