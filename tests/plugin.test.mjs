import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { apply } from '../index.js';

const SESSION = 'session-11111111-1111-1111-1111-111111111111';

async function makeContext(root) {
  const tools = new Map();
  const routes = new Map();
  const created = [];
  const prompts = [];
  const sections = [];
  const unarchived = [];
  const archived = [];
  const wakeups = [];
  const resumed = [];
  const ctx = {
    systemPrompt: {
      section(section) {
        sections.push(section);
        return () => {};
      },
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return () => tools.delete(definition.name);
      },
    },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route);
          return async () => {};
        },
      },
    },
    sessionController: {
      async inspect() {
        return { meta: { cwd: root } };
      },
      async create(options) {
        created.push(options);
        return { sessionId: 'session-from-mail' };
      },
      async prompt(request) {
        prompts.push(request);
      },
    },
    workingDirectory: {
      defaultDirectory: root,
    },
    get(name) {
      if (name === 'agents') {
        return {
          list: () => [{ id: 'session-11111111-1111-1111-1111-111111111111' }, { id: '22222222-2222-2222-2222-222222222222' }],
          get: (id) => id === '22222222-2222-2222-2222-222222222222'
            ? { id, followup: (message) => { wakeups.push({ id, message }); } }
            : undefined,
          resume: async ({ resumeSessionId }) => {
            resumed.push(resumeSessionId);
            return { agent: { id: resumeSessionId, followup: (message) => { wakeups.push({ id: resumeSessionId, message }); } }, dispose: async () => {} };
          },
        };
      }
      if (name === 'workspaceRegistry') {
        return {
          resolveByPath: async () => ({ id: 'workspace-test' }),
          list: () => [{ id: 'workspace-test', title: 'leidian', path: 'E:\leidian' }],
          unarchiveSession: async (id) => { unarchived.push(id); },
          archiveSession: async (id) => { archived.push(id); },
        };
      }
      return undefined;
    },
    effect(fn) {
      fn();
    },
  };
  apply(ctx);
  return { tools, routes, created, prompts, sections, unarchived, archived, wakeups, resumed };
}

function request(body) {
  return new Request('http://127.0.0.1:50833/api/dshtipsandemail/action', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-dshtipsandemail': '1',
      origin: 'http://127.0.0.1:50833',
    },
    body: JSON.stringify(body),
  });
}

test('registers fifteen tools and four authenticated routes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, routes } = await makeContext(root);
  assert.deepEqual([...tools.keys()].sort(), [
    'dshtips_archive',
    'dshtips_attach',
    'dshtips_directory',
    'dshtips_download',
    'dshtips_list',
    'dshtips_mail_deliver',
    'dshtips_mail_list',
    'dshtips_mail_read',
    'dshtips_mail_reply',
    'dshtips_mail_send',
    'dshtips_post',
    'dshtips_reply',
    'dshtips_tag_sessions',
    'dshtips_tip',
    'dshtips_whoami',
  ]);
  assert.deepEqual([...routes.keys()].sort(), [
    '/api/dshtipsandemail/action',
    '/api/dshtipsandemail/agents',
    '/api/dshtipsandemail/attachment',
    '/api/dshtipsandemail/identities',
    '/api/dshtipsandemail/identity',
    '/api/dshtipsandemail/state',
  ]);
});

test('every Agent gets the proactive work-log policy in its system prompt', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { sections } = await makeContext(root);
  assert.equal(sections.length, 1);
  assert.match(sections[0].text, /dshtips_tip/);
  assert.match(sections[0].text, /exactly once/);
  assert.match(sections[0].text, /work log/i);
  assert.match(sections[0].text, /verification result/);
  assert.match(sections[0].text, /information density/);
  assert.match(sections[0].text, /200-400 characters/);
  assert.match(sections[0].text, /worklog/);
  assert.match(sections[0].text, /subject/);
  assert.match(sections[0].text, /Agent codenames/);
  assert.match(sections[0].text, /A-xxxx/);
  assert.match(sections[0].text, /publisher/);
  assert.match(sections[0].text, /工号/);
  assert.match(sections[0].text, /automatically/);
  assert.match(sections[0].text, /body/);
  assert.match(sections[0].text, /focus/);
});

test('a tip derives its employee ID from the calling agent codename', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const tip = await tools.get('dshtips_tip').execute(
    { subject: 'Auto ID', task: 'Auto ID', body: 'Auto ID body', focus: 'Auto ID focus' },
    { agent: { id: 'session-11111111-1111-1111-1111-111111111111' } },
  );
  assert.match(tip.employeeId, /^[MS]-\d{6}$/);
});

test('a tip takes no employee ID input and demands a calling agent', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const tip = tools.get('dshtips_tip');
  assert.deepEqual(Object.keys(tip.parameters.properties).sort(), ['body', 'focus', 'publisher', 'subject', 'tags', 'task']);
  assert.equal(tip.parameters.properties.employeeId, undefined, 'employeeId must not be an input');
  const args = { subject: 'No agent', task: 'No agent', body: 'No agent body', focus: 'No agent focus' };
  await assert.rejects(() => tip.execute(args), /calling agent/);
  await assert.rejects(() => tip.execute(args, {}), /calling agent/);
  await assert.rejects(() => tip.execute(args, { agent: {} }), /calling agent/);
  const recorded = await tip.execute(args, { agent: { id: 'subagent-44444444-4444-4444-4444-444444444444' } });
  assert.match(recorded.employeeId, /^[MS]-\d{6}$/);
  assert.equal(recorded.publisher, recorded.employeeId, 'publisher defaults to the derived employee ID');
});

test('dshtips_list exposes the employee ID and searches by it', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const list = tools.get('dshtips_list');
  assert.equal(list.output.schema.properties.posts.items.properties.employeeId.type, 'string');
  const parentTip = await tools.get('dshtips_tip').execute(
    { subject: 'Parent log', publisher: 'lead', task: 'Parent log', body: 'Parent work', focus: 'Parent lesson' },
    { agent: { id: 'session-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' } },
  );
  const childTip = await tools.get('dshtips_tip').execute(
    { subject: 'Child log', publisher: 'tips-api', task: 'Child log', body: 'Child work', focus: 'Child lesson' },
    { agent: { id: 'subagent-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' } },
  );
  assert.match(parentTip.employeeId, /^[MS]-\d{6}$/);
  assert.match(childTip.employeeId, /^[MS]-\d{6}$/);
  assert.equal(parentTip.publisher, 'lead', 'the display name must not hide the employee ID search');

  const byId = await list.execute({ query: parentTip.employeeId });
  assert.equal(byId.posts.filter((post) => post.id === parentTip.id).length, 1);
  assert.ok(byId.posts.every((post) => post.employeeId === parentTip.employeeId));
  assert.equal(byId.posts[0].employeeId, parentTip.employeeId);

  const lower = await list.execute({ query: parentTip.employeeId.toLowerCase() });
  assert.ok(lower.posts.some((post) => post.id === parentTip.id));

  const byPublisher = await list.execute({ publisher: childTip.employeeId });
  assert.equal(byPublisher.posts.filter((post) => post.id === childTip.id).length, 1);
  assert.ok(byPublisher.posts.every((post) => post.employeeId === childTip.employeeId));

  const byName = await list.execute({ publisher: 'tips-api' });
  assert.equal(byName.posts.filter((post) => post.id === childTip.id).length, 1);

  const all = await list.execute({ kind: 'tip' });
  assert.equal(all.posts.length, 2);
  assert.ok(all.posts.every((post) => /^[MS]-\d{6}$/.test(post.employeeId)));
});

test('list and tip renders show the employee ID and fall back to a dash', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const text = (definition, value) => definition.output.render({}, value).map((part) => part.text).join('\n');

  const listText = text(tools.get('dshtips_list'), {
    posts: [
      { id: 't1', kind: 'tip', subject: 'With code', title: 'With code', employeeId: 'A-QK7P', publisher: 'p', publisherSessionId: 's', task: 'k', replies: 0 },
      { id: 't2', kind: 'tip', subject: 'No code', title: 'No code', replies: 0 },
    ],
  });
  assert.match(listText, /employee=A-QK7P/);
  assert.match(listText, /No code[\s\S]*employee=-/);

  const tipText = text(tools.get('dshtips_tip'), { subject: 'S', employeeId: 'S-9WXY', publisher: 'p', task: 'k', focus: 'f', createdAt: 0 });
  assert.match(tipText, /子代理 S-9WXY/);
  const legacyText = text(tools.get('dshtips_tip'), { subject: 'S', publisher: 'p', task: 'k', focus: 'f', createdAt: 0 });
  assert.match(legacyText, /\[-\]/);
});

test('tip and list renders print one employee code per line', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const text = (definition, value) => definition.output.render({}, value).map((part) => part.text).join('\n');
  const count = (haystack, needle) => haystack.split(needle).length - 1;

  const prefixed = text(tools.get('dshtips_tip'), {
    subject: '[S-9WXY] Prefixed log',
    employeeId: 'S-9WXY',
    publisher: 'S-9WXY',
    task: 'k',
    focus: 'f',
    createdAt: 0,
  });
  assert.equal(count(prefixed, 'S-9WXY'), 1, 'the code appears once when subject and publisher repeat it');
  assert.match(prefixed, /Prefixed log/);
  assert.doesNotMatch(prefixed, /— S-9WXY/);

  const named = text(tools.get('dshtips_tip'), {
    subject: '[S-9WXY] Prefixed log',
    employeeId: 'S-9WXY',
    publisher: 'lead',
    task: 'k',
    focus: 'f',
    createdAt: 0,
  });
  assert.match(named, /— lead/);

  const withoutTime = text(tools.get('dshtips_tip'), { subject: 'S', employeeId: 'A-AAAA', publisher: 'p', task: 'k', focus: 'f' });
  assert.match(withoutTime, /unknown time/, 'a missing createdAt must not throw');

  const listText = text(tools.get('dshtips_list'), {
    posts: [
      { id: 't1', kind: 'tip', subject: '[A-QK7P] First', title: '[A-QK7P] First', employeeId: 'A-QK7P', publisher: 'A-QK7P', publisherSessionId: 's', task: 'k', replies: 0 },
      { id: 't2', kind: 'tip', subject: '[A-QK7P] Other code', title: 'x', employeeId: 'S-BBBB', publisher: 'lead', task: 'k', replies: 0 },
      { id: 't3', kind: 'tip', subject: 'No code', title: 'No code', replies: 0 },
    ],
  });
  const [firstLine, secondLine, thirdLine] = listText.split('\n');
  assert.equal(count(firstLine, 'A-QK7P'), 1, 'the list line shows the code once');
  assert.doesNotMatch(firstLine, /publisher=/, 'publisher equal to the code is dropped');
  assert.equal(count(secondLine, 'A-QK7P'), 1, 'a prefix that names a different code stays');
  assert.match(secondLine, /employee=S-BBBB/);
  assert.match(secondLine, /publisher=lead/);
  assert.match(thirdLine, /employee=-/);
  assert.equal(count(thirdLine, 'A-'), 0);
});

test('an Agent can submit one timed tip with subject, publisher, task, post and focus', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const tip = await tools.get('dshtips_tip').execute(
    { subject: 'Threaded mail replies', publisher: 'session-abc', task: 'Threaded mail replies', body: 'A tip post that explains the thread model.', focus: 'Store replyTo and threadId so the UI can group replies.', tags: ['mail'] },
    { agent: { id: 'session-abc' } },
  );
  assert.equal(tip.ok, true);
  assert.equal(tip.subject, 'Threaded mail replies');
  assert.equal(tip.publisher, 'session-abc');
  assert.equal(tip.publisherSessionId, 'session-abc');
  assert.equal(tip.task, 'Threaded mail replies');
  assert.equal(tip.body, 'A tip post that explains the thread model.');
  assert.equal(tip.focus, 'Store replyTo and threadId so the UI can group replies.');
  assert.equal(tip.author, 'session-abc');
  assert.ok(Number.isFinite(tip.createdAt));
  await tools.get('dshtips_post').execute({ title: 'Plain post', body: 'Not a tip' });
  const list = await tools.get('dshtips_list').execute({ query: 'replyTo', kind: 'tip', publisher: 'session-abc' });
  assert.equal(list.posts.length, 1);
  assert.equal(list.posts[0].kind, 'tip');
  assert.equal(list.posts[0].subject, 'Threaded mail replies');
  assert.equal(list.posts[0].publisher, 'session-abc');
  assert.equal(list.posts[0].publisherSessionId, 'session-abc');
  assert.equal(list.posts[0].body, 'A tip post that explains the thread model.');
  assert.equal(list.posts[0].task, 'Threaded mail replies');
  assert.equal(list.posts[0].focus, 'Store replyTo and threadId so the UI can group replies.');
});

test('agents can post, reply, send and read', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const post = await tools.get('dshtips_post').execute({ title: 'Hello', body: 'World', tags: ['test'] });
  assert.equal(post.title, 'Hello');
  const list = await tools.get('dshtips_list').execute({ query: 'hello' });
  assert.equal(list.posts.length, 1);
  await tools.get('dshtips_reply').execute({ postId: post.id, body: 'A reply' });
  const mail = await tools.get('dshtips_mail_send').execute({ subject: 'Task', body: 'Please handle this' });
  const reply = await tools.get('dshtips_mail_reply').execute({ messageId: mail.id, body: 'A threaded reply' });
  assert.equal(reply.replyTo, mail.id);
  assert.equal(reply.threadId, mail.id);
  const inbox = await tools.get('dshtips_mail_list').execute({});
  assert.equal(inbox.messages.length, 2);
  const read = await tools.get('dshtips_mail_read').execute({ messageId: mail.id });
  assert.equal(read.subject, 'Task');
  const after = await tools.get('dshtips_mail_list').execute({ unreadOnly: true });
  assert.equal(after.messages.length, 1);
});

test('archive only accepts a Session started by this mailbox', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, archived } = await makeContext(root);
  await assert.rejects(() => tools.get('dshtips_archive').execute({ sessionId: 'session-unknown' }), /was not started/);
  const mail = await tools.get('dshtips_mail_send').execute({ to: SESSION, subject: 'Archive me', body: 'x', deliver: true });
  const result = await tools.get('dshtips_archive').execute({ sessionId: mail.sessionId });
  assert.equal(result.ok, true);
  assert.deepEqual(archived, [mail.sessionId]);
});

test('attachment tools reject absolute paths and workspace escapes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const exec = { agent: { session: { header: { cwd: root } } } };
  await fs.writeFile(path.join(root, 'inside.txt'), 'inside', 'utf8');
  await assert.rejects(
    tools.get('dshtips_attach').execute({ file: path.join(root, 'inside.txt') }, exec),
    /absolute attachment paths/,
  );
  const attached = await tools.get('dshtips_attach').execute({ file: 'inside.txt' }, exec);
  await assert.rejects(
    tools.get('dshtips_download').execute({ attachmentId: attached.id, path: '../escape.txt' }, exec),
    /inside the agent workspace/,
  );
});

test('central attachment upload, mail metadata and download', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, routes } = await makeContext(root);
  const source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'attachment body', 'utf8');
  const exec = { agent: { session: { header: { cwd: root } } } };
  const attached = await tools.get('dshtips_attach').execute({ file: 'source.txt', name: 'report.txt' }, exec);
  assert.match(attached.id, /^att-/);
  assert.equal(attached.name, 'report.txt');

  const mail = await tools.get('dshtips_mail_send').execute({
    to: SESSION,
    subject: 'With file',
    body: 'See attachment',
    deliver: true,
    attachmentIds: [attached.id],
  }, { agent: { session: { header: { cwd: root } } } });
  assert.equal(mail.attachments.length, 1);
  assert.equal(mail.attachments[0].id, attached.id);

  const read = await tools.get('dshtips_mail_read').execute({ messageId: mail.id });
  assert.equal(read.attachments[0].name, 'report.txt');
  const downloaded = await tools.get('dshtips_download').execute({ attachmentId: attached.id, path: 'got.txt' }, exec);
  assert.equal(await fs.readFile(downloaded.path, 'utf8'), 'attachment body');

  const upload = await routes.get('/api/dshtipsandemail/attachment').fetch(new Request('http://127.0.0.1:50833/api/dshtipsandemail/attachment', {
    method: 'POST',
    headers: {
      'content-type': 'text/plain',
      'x-dshtipsandemail': '1',
      'x-file-name': encodeURIComponent('http.txt'),
      origin: 'http://127.0.0.1:50833',
    },
    body: Buffer.from('http attachment'),
  }));
  assert.equal(upload.status, 200);
  const uploaded = await upload.json();
  const download = await routes.get('/api/dshtipsandemail/attachment').fetch(new Request(`http://127.0.0.1:50833/api/dshtipsandemail/attachment?id=${encodeURIComponent(uploaded.attachment.id)}`));
  assert.equal(download.status, 200);
  assert.equal(await download.text(), 'http attachment');
});

test('every live agent and subagent has a mailbox address', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const directory = await tools.get('dshtips_directory').execute({});
  assert.deepEqual(directory.entries.map((entry) => entry.address), [
    'session-11111111-1111-1111-1111-111111111111',
    'subagent-22222222-2222-2222-2222-222222222222',
  ]);
  assert.deepEqual(directory.entries.map((entry) => entry.kind), ['main', 'subagent']);
  assert.match(directory.entries[0].code, /^A-[A-Z2-9]{4,6}$/);
  assert.match(directory.entries[1].code, /^S-[A-Z2-9]{4,6}$/);
  assert.match(directory.entries[0].employeeId, /^[MS]-\d{6}$/);
  assert.match(directory.entries[1].employeeId, /^[MS]-\d{6}$/);
});

test('whoami returns the stable A-/S- codename for the calling agent', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools } = await makeContext(root);
  const main = await tools.get('dshtips_whoami').execute({}, { agent: { id: 'session-11111111-1111-1111-1111-111111111111' } });
  const child = await tools.get('dshtips_whoami').execute({}, { agent: { id: '22222222-2222-2222-2222-222222222222' } });
  assert.match(main.code, /^A-[A-Z2-9]{4,6}$/);
  assert.match(child.code, /^S-[A-Z2-9]{4,6}$/);
  assert.equal(main.address, 'session-11111111-1111-1111-1111-111111111111');
  assert.match(main.employeeId, /^[MS]-\d{6}$/);
  assert.match(child.employeeId, /^[MS]-\d{6}$/);
  assert.notEqual(main.employeeId, main.code);
  assert.notEqual(child.employeeId, child.code);
  assert.ok(tools.get('dshtips_whoami').output.schema.required.includes('employeeId'));
});

test('mail can address a subagent mailbox without creating a Session', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, created, prompts, wakeups } = await makeContext(root);
  const mail = await tools.get('dshtips_mail_send').execute({
    to: 'subagent-22222222-2222-2222-2222-222222222222',
    subject: 'Subagent mail',
    body: 'Hello subagent',
    deliver: true,
  });
  assert.equal(mail.sessionId, '22222222-2222-2222-2222-222222222222');
  assert.equal(created.length, 0);
  assert.equal(prompts.length, 0);
  assert.equal(wakeups.length, 1);
  assert.match(wakeups[0].message.content[0].text, /NEW MAIL/);
  assert.match(wakeups[0].message.content[0].text, /未经用户确认/);
});

test('an inactive subagent is resumed and woken with the default model', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, prompts, wakeups, resumed } = await makeContext(root);
  const mail = await tools.get('dshtips_mail_send').execute({
    to: 'subagent-33333333-3333-3333-3333-333333333333',
    subject: 'Wake',
    body: 'Wake up',
    deliver: true,
  });
  assert.equal(mail.sessionId, '33333333-3333-3333-3333-333333333333');
  assert.deepEqual(resumed, ['33333333-3333-3333-3333-333333333333']);
  assert.equal(prompts.length, 0);
  assert.equal(wakeups.length, 1);
  assert.match(wakeups[0].message.content[0].text, /NEW MAIL/);
});

test('an existing mail addressed to a label can be delivered to an explicit session', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, prompts } = await makeContext(root);
  const mail = await tools.get('dshtips_mail_send').execute({ to: 'lead', subject: 'Handoff', body: 'Take this' });
  const delivered = await tools.get('dshtips_mail_deliver').execute({ messageId: mail.id, sessionId: SESSION });
  assert.equal(delivered.sessionId, SESSION);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].sessionId, SESSION);
  assert.match(prompts[0].content[0].text, /Handoff/);
});

test('mail_send rejects a workspace label but accepts an explicit session mailbox', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, created, prompts } = await makeContext(root);
  await assert.rejects(
    () => tools.get('dshtips_mail_send').execute({ to: 'leidian', subject: 'No', body: 'No', deliver: true }),
    /mailbox address/,
  );
  const mail = await tools.get('dshtips_mail_send').execute({
    to: SESSION,
    subject: '请回信',
    body: '这是给明确 Session 的测试邮件。',
    deliver: true,
  });
  assert.equal(mail.sessionId, SESSION);
  assert.equal(created.length, 0);
  assert.match(prompts[0].content[0].text, /\[NEW MAIL\]/);
  assert.match(prompts[0].content[0].text, /未经用户确认/);
});

test('targetSessionId reuses an existing agent instead of creating a Session', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, created, prompts, unarchived } = await makeContext(root);
  const mail = await tools.get('dshtips_mail_send').execute({
    to: 'leidian',
    subject: 'Follow-up',
    body: 'Continue the consultation.',
    deliver: true,
    targetSessionId: 'session-existing',
  });
  assert.equal(mail.sessionId, 'session-existing');
  assert.equal(created.length, 0);
  assert.equal(prompts[0].sessionId, 'session-existing');
  assert.deepEqual(unarchived, ['session-existing']);
});

test('a UI send uses the explicit session mailbox and never creates', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { routes, created, prompts } = await makeContext(root);
  const response = await routes.get('/api/dshtipsandemail/action').fetch(request({
    action: 'send',
    to: SESSION,
    subject: 'Handoff',
    body: 'Please take this over.',
    deliver: true,
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.sessionId, SESSION);
  assert.equal(created.length, 0);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].content[0].text, /\[NEW MAIL\]/);
  assert.match(prompts[0].content[0].text, /由用户确认投递/);
  assert.equal(body.value.messages[0].startedSessionId, SESSION);
});

test('the UI action creates a threaded mail reply', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, routes } = await makeContext(root);
  const mail = await tools.get('dshtips_mail_send').execute({ subject: 'Thread me', body: 'Original' });
  const response = await routes.get('/api/dshtipsandemail/action').fetch(request({ action: 'replyMail', messageId: mail.id, body: 'Reply body' }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.value.messages.length, 2);
  const reply = body.value.messages.find((message) => message.replyTo === mail.id);
  assert.equal(reply.threadId, mail.id);
  assert.equal(reply.subject, 'Re: Thread me');
});

test('the UI action starts a Session from a mail and records the id', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { tools, routes, created, prompts } = await makeContext(root);
  const mail = await tools.get('dshtips_mail_send').execute({ to: SESSION, subject: 'Start me', body: 'Run the task' });
  const response = await routes.get('/api/dshtipsandemail/action').fetch(request({ action: 'start', messageId: mail.id }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.sessionId, SESSION);
  assert.equal(body.value.messages[0].startedSessionId, SESSION);
  assert.equal(created.length, 0);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0].content[0].text, /Start me/);
  assert.match(prompts[0].content[0].text, /Run the task/);
  assert.match(prompts[0].content[0].text, /```text/);

  const again = await routes.get('/api/dshtipsandemail/action').fetch(request({ action: 'start', messageId: mail.id }));
  assert.equal(again.status, 200);
  assert.equal((await again.json()).sessionId, SESSION);
  assert.equal(created.length, 0, 'a repeated start must reuse the recorded Session');
  assert.equal(prompts.length, 1, 'a repeated start must not queue a second prompt');
});

test('state route is GET-only and action requires the custom header', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dte-plugin-'));
  process.env.DSH_PROFILE_DIR = root;
  const { routes } = await makeContext(root);
  const state = await routes.get('/api/dshtipsandemail/state').fetch(new Request('http://127.0.0.1:50833/api/dshtipsandemail/state'));
  assert.equal(state.status, 200);
  const wrong = await routes.get('/api/dshtipsandemail/action').fetch(new Request('http://127.0.0.1:50833/api/dshtipsandemail/action', { method: 'POST', body: '{}' }));
  assert.equal(wrong.status, 403);
});
