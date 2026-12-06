import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const CLIENT_SOURCE = await fs.readFile(new URL('../client.js', import.meta.url), 'utf8');

/** Set by renderHooked(); null means "call the component as a plain function", as older tests do. */
let hookScope = null;

/** Minimal React surface: enough to call a component as a function and walk its tree. */
function reactStub() {
  return {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat() };
    },
    useState(initial) {
      const scope = hookScope;
      const first = typeof initial === 'function' ? initial() : initial;
      if (scope === null) return [first, () => {}];
      const slot = scope.index;
      scope.index += 1;
      if (!Object.hasOwn(scope.state, slot)) scope.state[slot] = first;
      return [scope.state[slot], (next) => {
        const value = typeof next === 'function' ? next(scope.state[slot]) : next;
        if (Object.is(value, scope.state[slot])) return;
        scope.state[slot] = value;
        scope.dirty = true;
      }];
    },
    useEffect(run, deps) {
      const scope = hookScope;
      if (scope === null) return;
      const slot = scope.index;
      scope.index += 1;
      const list = Array.isArray(deps) ? deps.slice() : null;
      const previous = scope.deps[slot];
      const changed = list === null || previous === undefined
        || previous.length !== list.length
        || list.some((value, index) => !Object.is(value, previous[index]));
      scope.deps[slot] = list;
      if (changed) scope.effects.push(run);
    },
    useMemo(factory) {
      return factory();
    },
    useCallback(fn) {
      return fn;
    },
    useRef(value) {
      return { current: value };
    },
  };
}

/**
 * One mini React pass loop: render, run the effects whose deps changed, let promises
 * settle, and re-render while a state setter marked the scope dirty.
 */
async function renderHooked(component, props, { passes = 6, settle = 5 } = {}) {
  const scope = { index: 0, state: {}, deps: {}, effects: [], dirty: false };
  const cleanups = [];
  let tree = null;
  for (let pass = 0; pass < passes; pass += 1) {
    scope.index = 0;
    scope.dirty = false;
    scope.effects = [];
    hookScope = scope;
    try {
      tree = component(props);
    } finally {
      hookScope = null;
    }
    for (const run of scope.effects) {
      const cleanup = run();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
    await wait(settle);
    if (!scope.dirty) break;
  }
  return { tree, unmount: () => { for (const cleanup of cleanups) cleanup(); } };
}

function requireStub(name) {
  if (name === 'react') return reactStub();
  throw new Error(`unexpected require: ${name}`);
}

const DEFAULT_FETCH = async () => ({ ok: true, json: async () => ({ ok: true, entries: [] }) });

function loadClientModule(fetchImpl = DEFAULT_FETCH) {
  let captured = null;
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    window: { __ModuleLoader__: { load(module) { captured = module; } } },
  };
  vm.runInNewContext(CLIENT_SOURCE, sandbox, { filename: 'client.js' });
  assert.ok(captured, 'client registers its module');
  return captured.factory(requireStub);
}

const client = loadClientModule();
const internals = client.__test__;

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') return (node.children ?? []).map(textOf).join('');
  return '';
}

const countOf = (haystack, needle) => haystack.split(needle).length - 1;

function nodesByClass(node, className) {
  const found = [];
  const walk = (current) => {
    if (current === null || current === undefined || typeof current !== 'object') return;
    if (Array.isArray(current)) {
      current.forEach(walk);
      return;
    }
    const classes = typeof current.props?.className === 'string' ? current.props.className : '';
    if (classes.split(/\s+/).includes(className)) found.push(current);
    (current.children ?? []).forEach(walk);
  };
  walk(node);
  return found;
}

const keyT = (key, params = {}) => (Object.keys(params).length === 0 ? key : `${key}${JSON.stringify(params)}`);

function tip(overrides = {}) {
  return {
    id: 'p-tip',
    kind: 'tip',
    title: '主题',
    subject: '主题',
    body: '正文',
    tags: [],
    replies: [],
    createdAt: 1,
    author: 'session-4bc87e6a-1abd-4e6b-91f0-317b251d5d7f',
    publisher: 'session-4bc87e6a-1abd-4e6b-91f0-317b251d5d7f',
    employeeId: 'A-AAAA',
    ...overrides,
  };
}

function renderForum(posts, selectedId) {
  return internals.Forum({
    t: keyT,
    data: { posts, messages: [] },
    selectedId,
    setSelectedId() {},
    busy: false,
    onAction: async () => ({}),
    onError() {},
  });
}

const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tiny DOM: just enough for the team-panel legend decorator. */
function matchesSelector(element, selector) {
  if (selector.startsWith('[')) return Object.hasOwn(element.attributes, selector.slice(1, -1));
  if (selector.startsWith('.')) return String(element.className).split(/\s+/).includes(selector.slice(1));
  return element.tagName === selector.toUpperCase();
}

class FakeElement {
  constructor(document, tagName = 'div') {
    this.ownerDocument = document;
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.className = '';
    this.attributes = {};
    this.children = [];
    this.parentNode = null;
    this.style = {};
    this._text = '';
  }

  get textContent() {
    return this._text;
  }

  set textContent(value) {
    this._text = String(value);
  }

  appendChild(child) {
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove() {
    const parent = this.parentNode;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    if (index >= 0) parent.children.splice(index, 1);
    this.parentNode = null;
  }

  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeElement(this, 'body');
    this.documentElement = this.body;
  }

  createElement(tagName) {
    return new FakeElement(this, tagName);
  }

  querySelectorAll(selector) {
    return this.body.querySelectorAll(selector);
  }
}

class FakeObserver {
  static instances = [];

  constructor(callback) {
    this.callback = callback;
    this.disconnected = false;
    FakeObserver.instances.push(this);
  }

  observe() {}

  disconnect() {
    this.disconnected = true;
  }

  emit(records) {
    this.callback(records);
  }
}

function addTeamPanel(document) {
  const panel = document.createElement('div');
  panel.attributes['data-team-panel'] = '';
  document.body.appendChild(panel);
  return panel;
}

test('client declares panel slots and employee marks in session rows', async () => {
  assert.match(CLIENT_SOURCE, /id:\s*'dsh-dshtipsandemail'/);
  assert.match(CLIENT_SOURCE, /name:\s*'sidebar\.panellist'/);
  assert.match(CLIENT_SOURCE, /id:\s*'dshtipsandemail'/);
  assert.match(CLIENT_SOURCE, /name:\s*'main'/);
  assert.match(CLIENT_SOURCE, /key:\s*'dshtipsandemail'/);
  assert.match(CLIENT_SOURCE, /installTeamCodes/);
  assert.match(CLIENT_SOURCE, /sidebar\.session\.row\.leading/);
  assert.match(CLIENT_SOURCE, /sidebar\.session\.row\.hover/);
  assert.doesNotMatch(CLIENT_SOURCE, /dangerouslySetInnerHTML|new Function|eval\(/);
  assert.equal(CLIENT_SOURCE.match(/'mail\.attachments':/g)?.length, 2, 'both dictionaries carry the attachments label');
});

test('manifest declares a web bundle and compatibility', async () => {
  const manifest = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'dsh-dshtipsandemail');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(manifest.dsh.client.platform, 'web');
  assert.equal(manifest.dsh.compatibility.dshReleases['0.2.1-rc.3'], 'compatible');
  assert.ok(manifest.files.includes('client.js'));
  assert.ok(manifest.files.includes('README.md'));
});

test('employee IDs render for A, S, L and null without throwing', () => {
  assert.equal(internals.employeeIdText('A-KZ3K'), 'A-KZ3K');
  assert.equal(internals.employeeIdText('S-9XYZ'), 'S-9XYZ');
  assert.equal(internals.employeeIdText('L-ABCD'), 'L-ABCD');
  assert.equal(internals.employeeIdText(null), '-');
  assert.equal(internals.employeeIdText(undefined), '-');
  assert.equal(internals.employeeIdText('   '), '-');
  assert.equal(internals.employeeIdText(42), '42');
  assert.equal(internals.employeeIdText({ id: 'A-AAAA' }), '-');

  for (const [employeeId, expected] of [['A-KZ3K', 'A-KZ3K'], ['S-9XYZ', 'S-9XYZ'], ['L-ABCD', 'L-ABCD'], [null, '-']]) {
    const post = tip({ employeeId });
    const text = textOf(renderForum([post], post.id));
    assert.match(text, /forum\.employeeId/, `list meta carries the employee ID label for ${String(employeeId)}`);
    assert.ok(text.includes(expected), `visible text carries ${expected} for ${String(employeeId)}`);
  }
});

test('a matching [code] title prefix is not printed twice next to the employee ID', () => {
  assert.equal(internals.withoutCodePrefix('[A-KZ3K] 工号与 Tips 合并', 'A-KZ3K'), '工号与 Tips 合并');
  assert.equal(internals.withoutCodePrefix('[A-KZ3K] 工号', 'S-BBBB'), '[A-KZ3K] 工号', 'a different code stays informative');
  assert.equal(internals.withoutCodePrefix('[A-KZ3K] 工号', ''), '[A-KZ3K] 工号', 'without an employee ID the prefix is the only code');
  assert.equal(internals.withoutCodePrefix('无前缀', 'A-KZ3K'), '无前缀');
  assert.equal(internals.withoutCodePrefix(null, 'A-KZ3K'), '');

  const post = tip({ employeeId: 'A-KZ3K', subject: '[A-KZ3K] 工号与 Tips 合并', title: '[A-KZ3K] 工号与 Tips 合并' });
  assert.equal(internals.tipHeading(post), '工号与 Tips 合并');

  const tree = renderForum([post], post.id);
  const titleText = textOf(nodesByClass(tree, 'dte-item-title')[0]);
  const rowText = textOf(nodesByClass(tree, 'dte-item-meta')[0]);
  assert.equal(countOf(titleText, 'A-KZ3K'), 0, 'the title prefix is dropped because the meta carries the code');
  assert.ok(titleText.includes('工号与 Tips 合并'));
  assert.equal(countOf(rowText, 'A-KZ3K'), 1, 'the list row shows the code once');
});

test('publisher is not repeated when it equals the employee ID', () => {
  assert.equal(internals.tipPublisher(tip({ employeeId: 'A-AAAA', publisher: 'A-AAAA' })), '');
  assert.equal(internals.tipPublisher(tip({ employeeId: 'A-AAAA', publisher: 'lead' })), 'lead');

  const same = tip({ id: 'p-same', employeeId: 'A-AAAA', publisher: 'A-AAAA', subject: '同码' });
  const sameTree = renderForum([same], same.id);
  const sameRow = textOf(nodesByClass(sameTree, 'dte-item-meta')[0]);
  assert.equal(countOf(sameRow, 'A-AAAA'), 1, 'list row: one identity, not two');
  assert.doesNotMatch(sameRow, /forum\.publisher/);

  const named = tip({ id: 'p-named', employeeId: 'S-BBBB', publisher: 'lead', subject: '外部发布者' });
  const namedRow = textOf(nodesByClass(renderForum([named], named.id), 'dte-item-meta')[0]);
  assert.equal(countOf(namedRow, 'S-BBBB'), 1);
  assert.match(namedRow, /forum\.publisher: lead/);
});

test('the tip detail shows the employee ID once, not in both meta and label block', () => {
  const post = tip({
    id: 'p-detail',
    employeeId: 'A-KZ3K',
    publisher: 'A-KZ3K',
    subject: '[A-KZ3K] 详情去重',
    title: '[A-KZ3K] 详情去重',
    task: '任务',
    focus: '重点',
    body: '正文',
  });
  const tree = renderForum([post], post.id);
  const detailText = [
    ...nodesByClass(tree, 'dte-detail-title'),
    ...nodesByClass(tree, 'dte-detail-meta'),
    ...nodesByClass(tree, 'dte-tip-value'),
  ].map(textOf).join(' | ');
  assert.equal(countOf(detailText, 'A-KZ3K'), 1, 'detail renders the code exactly once');
  assert.doesNotMatch(detailText, /forum\.publisher/, 'publisher row is dropped when it repeats the code');
  assert.ok(detailText.includes('任务'));
  assert.ok(detailText.includes('重点'));

  const named = tip({ id: 'p-detail-2', employeeId: 'A-KZ3K', publisher: 'lead', subject: '详情' });
  const namedText = nodesByClass(renderForum([named], named.id), 'dte-tip-value').map(textOf).join(' | ');
  assert.ok(namedText.includes('lead'));
});

test('a body that opens with the same code does not copy the detail identity', () => {
  const post = tip({ id: 'p-body', employeeId: 'A-KZ3K', publisher: 'lead', subject: '正文去重', body: '[A-KZ3K] 日志正文' });
  const tree = renderForum([post], post.id);
  const values = nodesByClass(tree, 'dte-tip-value').map(textOf).join(' | ');
  assert.equal(countOf(values, 'A-KZ3K'), 1, 'the body prefix is dropped, the 工号 value stays');
  assert.ok(values.includes('日志正文'));

  assert.equal(internals.tipBody(post), '日志正文');
  assert.equal(
    internals.tipBody(tip({ employeeId: 'A-KZ3K', body: '[S-BBBB] 引用别人的日志' })),
    '[S-BBBB] 引用别人的日志',
    'another agent code is content and stays',
  );
  assert.equal(internals.tipBody(tip({ employeeId: null, body: '[A-KZ3K] 无工号正文' })), '[A-KZ3K] 无工号正文');
});


test('legacy L and null employee IDs render one identity line without throwing', () => {
  const legacy = tip({ id: 'p-l', employeeId: 'L-ABCD', publisher: 'L-ABCD', subject: '[L-ABCD] 旧日志' });
  const legacyRow = textOf(nodesByClass(renderForum([legacy], legacy.id), 'dte-item-meta')[0]);
  assert.equal(countOf(legacyRow, 'L-ABCD'), 1);
  assert.doesNotMatch(legacyRow, /forum\.publisher/);

  const noCode = tip({ id: 'p-null', employeeId: null, publisher: null, subject: '[A-KZ3K] 无工号' });
  const noCodeTree = renderForum([noCode], noCode.id);
  const noCodeRow = textOf(nodesByClass(noCodeTree, 'dte-item-meta')[0]);
  const noCodeTitle = textOf(nodesByClass(noCodeTree, 'dte-item-title')[0]);
  assert.match(noCodeRow, /forum\.employeeId: -/);
  assert.equal(countOf(noCodeRow, 'A-KZ3K'), 0, 'the meta never invents a code');
  assert.ok(noCodeTitle.includes('[A-KZ3K] 无工号'), 'the prefix stays because it is the only code');
});
test('legacy tips without tags, replies or employeeId still render', () => {
  const legacy = { id: 'p-legacy', kind: 'tip', title: '旧 TIP', body: '旧正文', createdAt: 2 };
  const text = textOf(renderForum([legacy], legacy.id));
  assert.ok(text.includes('旧 TIP'));
  assert.ok(text.includes('旧正文'));
  assert.equal(internals.tipHeading(legacy), '旧 TIP');
  assert.equal(internals.safeList(undefined).length, 0);

  const plain = { id: 'p-post', kind: 'post', title: '普通贴', body: '正文', createdAt: 3 };
  assert.doesNotThrow(() => renderForum([plain], plain.id));
});

test('legendText drops blank and duplicate codes', () => {
  assert.equal(internals.legendText([]), '');
  assert.equal(internals.legendText(null), '');
  assert.equal(
    internals.legendText([{ code: 'A-AAAA' }, { code: 'A-AAAA' }, { code: 'S-BBBB' }, { code: '  ' }, null, { code: 7 }]),
    '代号 A-AAAA · S-BBBB',
  );
});

test('syncTeamLegends keeps one legend per panel and re-creates it after a re-render', () => {
  const document = new FakeDocument();
  const panel = addTeamPanel(document);
  const first = document.createElement('div');
  first.className = 'dte-team-codes';
  first.textContent = '代号 OLD';
  panel.appendChild(first);
  const duplicate = document.createElement('div');
  duplicate.className = 'dte-team-codes';
  duplicate.textContent = '代号 OLD';
  panel.appendChild(duplicate);

  internals.syncTeamLegends(document, '代号 A-AAAA · S-BBBB');
  let legends = panel.querySelectorAll('.dte-team-codes');
  assert.equal(legends.length, 1, 'duplicate legends are removed');
  assert.equal(legends[0].textContent, '代号 A-AAAA · S-BBBB');

  internals.syncTeamLegends(document, '');
  assert.equal(panel.querySelectorAll('.dte-team-codes').length, 1, 'empty text leaves the panel alone');

  while (document.body.children.length > 0) document.body.children[0].remove();
  const reopened = addTeamPanel(document);
  internals.syncTeamLegends(document, '代号 A-AAAA');
  legends = reopened.querySelectorAll('.dte-team-codes');
  assert.equal(legends.length, 1, 'a re-opened panel gets exactly one legend');
  assert.equal(document.body.querySelectorAll('.dte-team-codes').length, 1);
});

test('installTeamCodes debounces, ignores its own writes and stops on dispose', async () => {
  const document = new FakeDocument();
  const panel = addTeamPanel(document);
  let fetches = 0;
  const dispose = internals.installTeamCodes({
    document,
    createObserver: FakeObserver,
    fetchEntries: async () => {
      fetches += 1;
      return [{ code: 'A-AAAA' }, { code: 'A-AAAA' }, { code: 'S-BBBB' }];
    },
    schedule: (run) => setTimeout(run, 0),
    unschedule: (handle) => clearTimeout(handle),
  });
  const observer = FakeObserver.instances.at(-1);
  assert.ok(observer, 'observer installed');

  for (let index = 0; index < 5; index += 1) {
    observer.emit([{ target: panel, addedNodes: [document.createElement('span')], removedNodes: [] }]);
  }
  await wait();
  assert.equal(fetches, 1, 'rapid mutations collapse into one fetch');
  const legends = panel.querySelectorAll('.dte-team-codes');
  assert.equal(legends.length, 1);
  assert.equal(legends[0].textContent, '代号 A-AAAA · S-BBBB');

  observer.emit([{ target: legends[0], addedNodes: [], removedNodes: [] }]);
  await wait();
  assert.equal(fetches, 1, 'the legend write does not re-trigger the annotator');

  while (document.body.children.length > 0) document.body.children[0].remove();
  const reopened = addTeamPanel(document);
  observer.emit([{ target: document.body, addedNodes: [reopened], removedNodes: [] }]);
  await wait();
  assert.equal(fetches, 2, 'a re-opened panel triggers one refresh');
  const reopenedLegends = reopened.querySelectorAll('.dte-team-codes');
  assert.equal(reopenedLegends.length, 1);

  observer.emit([{ target: reopenedLegends[0], addedNodes: [], removedNodes: [] }]);
  await wait();
  assert.equal(fetches, 2, 'still one legend fetch per panel change');

  // A React re-render drops the legend; the decorator must add exactly one back.
  reopenedLegends[0].remove();
  observer.emit([{ target: reopened, addedNodes: [], removedNodes: [reopenedLegends[0]] }]);
  await wait();
  assert.equal(fetches, 3);
  assert.equal(reopened.querySelectorAll('.dte-team-codes').length, 1, 'removed legend comes back once');

  dispose();
  assert.equal(observer.disconnected, true);
  observer.emit([{ target: reopened, addedNodes: [document.createElement('span')], removedNodes: [] }]);
  await wait();
  assert.equal(fetches, 3, 'a disposed install stops fetching');
});

test('apply registers the panel, the main view and the single header badge', () => {
  const registered = [];
  const effects = [];
  const ctx = {
    locale: { bind: () => (key) => key, register: () => () => {} },
    slots: {
      inject(_name, run) {
        return run();
      },
      register(meta, component) {
        registered.push({ ...meta, component });
        return meta;
      },
    },
    effect(factory) {
      const disposer = factory();
      if (typeof disposer === 'function') effects.push(disposer);
      return disposer;
    },
    get: () => undefined,
  };

  assert.deepEqual(Array.from(client.inject), ['slots', 'locale']);
  client.apply(ctx);
  assert.deepEqual(
    registered.map((entry) => entry.name),
    ['sidebar.panellist', 'main', 'conversation.session.header.utilities', 'sidebar.session.row.leading', 'sidebar.session.row.hover'],
  );
  assert.equal(typeof registered[1].component, 'function');

  const badgeEntries = registered.filter((entry) => entry.name === 'conversation.session.header.utilities');
  assert.equal(badgeEntries.length, 1, 'the 工号 badge is registered exactly once');
  assert.equal(badgeEntries[0].id, 'dshtips-employee');
  assert.equal(badgeEntries[0].component, internals.EmployeeBadge, 'the header utility is the employee badge');
  assert.equal(registered.filter((entry) => entry.name === 'sidebar.session.row.leading').length, 1);
  assert.equal(registered.filter((entry) => entry.name === 'sidebar.session.row.hover').length, 1);
  assert.equal(registered.filter((entry) => entry.name === 'main').length, 1);
  assert.match(CLIENT_SOURCE, /installCodePrefixTrim\(ctx\)/, 'the UI-only code-prefix trim stays installed');
  for (const dispose of effects) assert.doesNotThrow(() => dispose());
});

const SUCCESS_SESSION = 'session-4bc87e6a-1abd-4e6b-91f0-317b251d5d7f';

/** One module instance whose identity request answers with `body` and records every call. */
function identityModule(body, calls) {
  return loadClientModule(async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: true, json: async () => body };
  });
}

test('the header badge prints the registry 工号 once', async () => {
  const calls = [];
  const mod = identityModule({ ok: true, sessionId: SUCCESS_SESSION, employeeId: 'E-000001', code: 'A-ABCDEF' }, calls);
  const view = await renderHooked(mod.__test__.EmployeeBadge, { sessionId: SUCCESS_SESSION });

  const badges = nodesByClass(view.tree, 'dte-employee-badge');
  assert.equal(badges.length, 1, 'the header utilities hold exactly one badge');
  assert.equal(textOf(view.tree), '工号 E-000001');
  assert.equal(countOf(textOf(view.tree), 'E-000001'), 1, 'the employee ID is printed once');
  assert.equal(view.tree.props.title, '工号 E-000001');
  assert.equal(calls.length, 1, 'one identity request per Session');
  assert.equal(calls[0].url, `/api/dshtipsandemail/identity?sessionId=${SUCCESS_SESSION}`);
  view.unmount();
});

test('the badge degrades to 工号 … until the registry answers', async () => {
  const mod = loadClientModule(() => new Promise(() => {}));
  const view = await renderHooked(mod.__test__.EmployeeBadge, { sessionId: SUCCESS_SESSION });
  assert.equal(textOf(view.tree), '工号 …');
  assert.equal(countOf(textOf(view.tree), 'E-'), 0, 'no employee ID is invented while loading');
  view.unmount();
});

test('every identity failure degrades to 工号 …', async () => {
  const failures = {
    'network error': async () => { throw new Error('offline'); },
    'HTTP 500': async () => ({ ok: false, status: 500, json: async () => ({ ok: false, message: 'boom' }) }),
    'ok:false body': async () => ({ ok: true, json: async () => ({ ok: false, message: 'no id' }) }),
    'empty employeeId': async () => ({ ok: true, json: async () => ({ ok: true, employeeId: '' }) }),
    'blank employeeId': async () => ({ ok: true, json: async () => ({ ok: true, employeeId: '   ' }) }),
    'non-string employeeId': async () => ({ ok: true, json: async () => ({ ok: true, employeeId: 42 }) }),
    'unreadable body': async () => ({ ok: true, json: async () => { throw new Error('not json'); } }),
    'null body': async () => ({ ok: true, json: async () => null }),
  };
  for (const [label, fetchImpl] of Object.entries(failures)) {
    const mod = loadClientModule(fetchImpl);
    const view = await renderHooked(mod.__test__.EmployeeBadge, { sessionId: SUCCESS_SESSION });
    assert.equal(textOf(view.tree), '工号 …', `${label} degrades the badge`);
    assert.equal(view.tree.props.title, '工号 …', `${label} degrades the tooltip`);
    view.unmount();
  }
});

test('a missing Session id renders the placeholder and sends no request', async () => {
  const calls = [];
  const mod = identityModule({ ok: true, employeeId: 'E-000001' }, calls);
  for (const sessionId of [undefined, null, '', '   ', 42, {}]) {
    const view = await renderHooked(mod.__test__.EmployeeBadge, { sessionId });
    assert.equal(textOf(view.tree), '工号 …', `sessionId ${JSON.stringify(sessionId)} has no request`);
    view.unmount();
  }
  const bare = await renderHooked(mod.__test__.EmployeeBadge, undefined);
  assert.equal(textOf(bare.tree), '工号 …');
  bare.unmount();
  assert.equal(calls.length, 0);
});

test('the badge value never derives from the Session id or an Agent code', async () => {
  assert.doesNotMatch(CLIENT_SOURCE, /sessionCode|BADGE_ALPHABET|agentCodename/);
  assert.match(CLIENT_SOURCE, /\/api\/dshtipsandemail\/identity/);
  assert.ok(CLIENT_SOURCE.includes('工号 …'), 'the placeholder is part of the source');

  const calls = [];
  const mod = identityModule({ ok: true, employeeId: 'E-000042', code: 'A-ZZZZZZ' }, calls);
  const subagent = 'subagent-9a1c2f30-4f0a-4c1e-9d3f-8a7b6c5d4e3f';
  const view = await renderHooked(mod.__test__.EmployeeBadge, { sessionId: subagent });
  const text = textOf(view.tree);
  assert.equal(text, '工号 E-000042');
  assert.equal(countOf(text, 'A-ZZZZZZ'), 0, 'the Agent audit code is not an employee ID');
  assert.equal(countOf(text, 'A-'), 0, 'no A-/S- code is hashed out of the Session id');
  assert.equal(calls[0].url, `/api/dshtipsandemail/identity?sessionId=${subagent}`);
  view.unmount();
});

test('employeeBadgeText and fetchEmployeeId never invent a 工号', async () => {
  assert.equal(internals.employeeBadgeText('E-000001'), '工号 E-000001');
  assert.equal(internals.employeeBadgeText('  E-000001  '), '工号 E-000001');
  assert.equal(internals.employeeBadgeText(''), '工号 …');
  assert.equal(internals.employeeBadgeText('   '), '工号 …');
  assert.equal(internals.employeeBadgeText(null), '工号 …');
  assert.equal(internals.employeeBadgeText(undefined), '工号 …');
  assert.equal(internals.employeeBadgeText(7), '工号 …');

  assert.equal(internals.readEmployeeId({ ok: true, employeeId: 'E-000001' }), 'E-000001');
  assert.equal(internals.readEmployeeId({ ok: false, employeeId: 'E-000001' }), '');
  assert.equal(internals.readEmployeeId({ ok: true, employeeId: 42 }), '');
  assert.equal(internals.readEmployeeId(null), '');

  const calls = [];
  const fetcher = async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ ok: true, employeeId: ' E-000009 ' }) };
  };
  assert.equal(await internals.fetchEmployeeId(SUCCESS_SESSION, fetcher), 'E-000009');
  assert.deepEqual(calls, [`/api/dshtipsandemail/identity?sessionId=${SUCCESS_SESSION}`]);
  for (const bad of ['', '   ', null, undefined, 42]) {
    assert.equal(await internals.fetchEmployeeId(bad, fetcher), '');
  }
  assert.equal(calls.length, 1, 'no request without a Session id');
  assert.equal(await internals.fetchEmployeeId(SUCCESS_SESSION, async () => { throw new Error('offline'); }), '');
  // No explicit fetch: the module sandbox answers the unrelated /agents payload, which has no employeeId.
  assert.equal(await internals.fetchEmployeeId(SUCCESS_SESSION, null), '');
});
