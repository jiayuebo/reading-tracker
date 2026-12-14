// Sync state machine tests: the real store.js against a fake GitHub.
//
// No dependencies and no build step, like the app. Run from the repo root:
//
//   node --test tests/
//
// Each test imports a fresh copy of store.js (a query string defeats the module
// cache), so module-level state never leaks from one test into the next.

import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── fake browser ────────────────────────────────────────────────────

const ls = new Map();
globalThis.localStorage = {
  getItem: k => (ls.has(k) ? ls.get(k) : null),
  setItem: (k, v) => ls.set(k, String(v)),
  removeItem: k => ls.delete(k),
};
globalThis.window = { addEventListener() {} };

// ── fake GitHub ─────────────────────────────────────────────────────

const gh = {
  text: '', sha: '', n: 0, putDelay: 0, puts: [], putUrls: [], down: false,
  reset(doc) {
    this.text = JSON.stringify(doc, null, 2);
    this.sha = 'sha0'; this.n = 0; this.putDelay = 0; this.puts = []; this.putUrls = []; this.down = false;
  },
  /** Someone else saves from another device. */
  externalEdit(fn) {
    const d = JSON.parse(this.text); fn(d);
    this.text = JSON.stringify(d, null, 2);
    this.sha = `ext${++this.n}`;
  },
  doc() { return JSON.parse(this.text); },
};

const reply = (status, body) => ({
  ok: status < 300, status, statusText: String(status),
  json: async () => body, headers: new Map(),
});

globalThis.fetch = async (url, init = {}) => {
  if (gh.down) throw new TypeError('Failed to fetch');
  if (init.method === 'PUT') {
    const body = JSON.parse(init.body);
    await sleep(gh.putDelay);
    gh.puts.push(body.sha);
    gh.putUrls.push(url);
    if (body.sha !== gh.sha) return reply(409, { message: 'is at x but expected y; does not match' });
    gh.text = Buffer.from(body.content, 'base64').toString('utf8');
    gh.sha = `sha${++gh.n}`;
    return reply(200, { content: { sha: gh.sha }, commit: { sha: 'c' } });
  }
  return reply(200, {
    encoding: 'base64', content: Buffer.from(gh.text).toString('base64'),
    sha: gh.sha, size: gh.text.length,
  });
};

// ── helpers ─────────────────────────────────────────────────────────

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const seed = () => ({ version: 1, texts: [{ id: 'a', title: 'A', status: 'queued' }] });
const cache = () => JSON.parse(ls.get('rt.cache'));

let copy = 0;
async function freshStore(t) {
  ls.clear();
  ls.set('rt.token', 'test-token');
  gh.reset(seed());
  const S = await import(`../js/store.js?copy=${++copy}`);
  // Autosave, retry and cache timers would otherwise outlive the test: keep
  // the runner alive, or write a stale cache into the next test's storage.
  t.after(() => { S.cancelAutosave(); S.flushCache(); });
  await S.load();
  return S;
}

const title = (S) => S.state.doc.texts[0].title;
const retitle = (S, v) => S.mutate(d => { d.texts[0].title = v; });

// ── 1. edits made while a save is in flight ─────────────────────────

test('an edit during an in-flight save stays dirty and unsaved', async (t) => {
  const S = await freshStore(t);
  retitle(S, 'first');
  gh.putDelay = 30;
  const first = S.save({ auto: true });
  await sleep(5);
  retitle(S, 'during save');
  assert.equal(S.state.status, 'saving', 'indicator still says saving');
  await first;

  assert.equal(gh.doc().texts[0].title, 'first', 'GitHub has what was sent');
  assert.equal(S.state.dirty, true, 'the later edit is not marked saved');
  assert.equal(S.state.status, 'dirty');
  assert.equal(cache().dirty, true, 'the cache knows the edit is unsaved');
  assert.equal(cache().doc.texts[0].title, 'during save');
});

test('a manual save pressed mid-flight is queued, not a self-conflict', async (t) => {
  const S = await freshStore(t);
  retitle(S, 'first');
  gh.putDelay = 30;
  const first = S.save();
  await sleep(5);
  retitle(S, 'second');
  assert.equal(await S.save(), false, 'refused while the first is in flight');
  await first;
  await sleep(40); // the queued save runs straight after

  assert.equal(S.state.status, 'saved');
  assert.equal(S.state.dirty, false);
  assert.equal(gh.doc().texts[0].title, 'second');
  assert.deepEqual(gh.puts, ['sha0', 'sha1'], 'the second PUT built on the first');
});

test('a conflict dump includes edits made during the failed save', async (t) => {
  const S = await freshStore(t);
  gh.externalEdit(d => { d.texts[0].title = 'other device'; });
  retitle(S, 'mine');
  gh.putDelay = 30;
  const p = S.save();
  await sleep(5);
  retitle(S, 'mine, later');
  await p;

  assert.equal(S.state.status, 'conflict');
  assert.equal(JSON.parse(S.state.conflict.localText).texts[0].title, 'mine, later');
});

// ── 2. the restore offer ────────────────────────────────────────────

/** Leave unsaved edits in the cache, then "reload the page". */
async function reloadWithUnsavedEdits(t) {
  const S = await freshStore(t);
  retitle(S, 'unsaved local work');
  S.cancelAutosave();
  S.flushCache(); // what pagehide does on a real reload
  const S2 = await import(`../js/store.js?copy=${++copy}`);
  t.after(() => { S2.cancelAutosave(); S2.flushCache(); });
  await S2.load();
  return S2;
}

test('the cache keeps unsaved edits until the restore offer is answered', async (t) => {
  const S = await reloadWithUnsavedEdits(t);
  assert.ok(S.state.pendingRestore, 'offer shown');
  assert.equal(title(S), 'A', 'GitHub copy in memory');
  assert.equal(cache().dirty, true);
  assert.equal(cache().doc.texts[0].title, 'unsaved local work');

  // Reload again without answering: the offer must come back.
  const S2 = await import(`../js/store.js?copy=${++copy}`);
  t.after(() => { S2.cancelAutosave(); S2.flushCache(); });
  await S2.load();
  assert.ok(S2.state.pendingRestore, 'offer survives a second reload');
  assert.equal(S2.state.pendingRestore.doc.texts[0].title, 'unsaved local work');
});

test('keeping the local version restores it and caches it', async (t) => {
  const S = await reloadWithUnsavedEdits(t);
  S.resolveRestore(true);
  assert.equal(title(S), 'unsaved local work');
  assert.equal(S.state.dirty, true);
  assert.equal(cache().doc.texts[0].title, 'unsaved local work');
});

test('discarding takes the GitHub copy and caches that', async (t) => {
  const S = await reloadWithUnsavedEdits(t);
  S.resolveRestore(false);
  assert.equal(title(S), 'A');
  assert.equal(cache().dirty, false);
  assert.equal(cache().doc.texts[0].title, 'A');
});

test('a forced reload withdraws the offer and refreshes the cache', async (t) => {
  const S = await reloadWithUnsavedEdits(t);
  await S.load({ force: true });
  assert.equal(S.state.pendingRestore, null);
  assert.equal(cache().dirty, false);
});

// ── 3. reconnecting ─────────────────────────────────────────────────

test('coming back online saves edits made while offline', async (t) => {
  const S = await freshStore(t);
  gh.down = true;
  S.onOffline();
  retitle(S, 'offline edit');
  await S.save({ auto: true });
  assert.equal(S.state.status, 'offline');

  gh.down = false;
  S.onOnline();
  await sleep(10);
  assert.equal(S.state.status, 'saved');
  assert.equal(gh.doc().texts[0].title, 'offline edit');
});

test('a conflict survives going offline and back online', async (t) => {
  const S = await freshStore(t);
  gh.externalEdit(d => { d.texts[0].title = 'other device'; });
  retitle(S, 'mine');
  await S.save();
  assert.equal(S.state.status, 'conflict');

  S.onOffline();
  assert.equal(S.state.status, 'conflict', 'offline does not erase it');
  S.onOnline();
  await sleep(10);
  assert.equal(S.state.status, 'conflict', 'online does not erase it');
  assert.equal(gh.doc().texts[0].title, 'other device', 'nothing was overwritten');
  assert.equal(gh.puts.length, 1, 'no second save was attempted');
});

test('a clean copy loaded from cache while offline is refreshed on reconnect', async (t) => {
  const S = await freshStore(t);
  gh.down = true;
  await S.load();
  assert.equal(S.state.loadedFrom, 'cache');
  gh.externalEdit(d => { d.texts[0].title = 'changed elsewhere'; });

  gh.down = false;
  S.onOnline();
  await sleep(10);
  assert.equal(S.state.loadedFrom, 'github');
  assert.equal(title(S), 'changed elsewhere');
});

test('a failed save retries by itself when the browser still thinks it is online', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const S = await freshStore(t);
  gh.down = true;
  retitle(S, 'pending');
  await S.save({ auto: true });
  assert.equal(S.state.status, 'offline');

  gh.down = false;
  t.mock.timers.tick(30000);
  t.mock.timers.reset();
  await sleep(10);
  assert.equal(gh.doc().texts[0].title, 'pending');
  assert.equal(S.state.status, 'saved');
});

// ── 5. switching the data repo ──────────────────────────────────────

test('switching repo drops the old document, sha and cache, and loads afresh', async (t) => {
  const S = await freshStore(t);
  retitle(S, 'edit meant for the old repo');
  S.cancelAutosave();
  gh.externalEdit(d => { d.texts[0].title = 'new repo content'; });

  await S.switchRepo({ repo: 'other-data' });
  assert.equal(S.settings.repo, 'other-data');
  assert.equal(title(S), 'new repo content');
  assert.equal(S.state.dirty, false);
  assert.equal(S.state.pendingRestore, null, 'the old repo\'s edits are not offered for restore');
  assert.equal(cache().doc.texts[0].title, 'new repo content');
  assert.equal(gh.puts.length, 0, 'nothing was written anywhere');

  retitle(S, 'edit to the new repo');
  await S.save();
  assert.match(gh.putUrls[0], /\/repos\/jiayuebo\/other-data\//);
});

test('a save still in flight when the repo changes does not touch the new document', async (t) => {
  const S = await freshStore(t);
  retitle(S, 'old');
  gh.putDelay = 30;
  const p = S.save();
  await sleep(5);
  gh.putDelay = 0;
  await S.switchRepo({ repo: 'other-data' });
  const shaAfterSwitch = S.state.sha;
  await p;
  assert.equal(S.state.sha, shaAfterSwitch, 'the late answer did not overwrite the sha');
  assert.equal(S.state.status, 'clean');
});

test('switching to the same repo is a no-op', async (t) => {
  const S = await freshStore(t);
  retitle(S, 'keep me');
  S.cancelAutosave();
  await S.switchRepo({ owner: S.settings.owner, repo: S.settings.repo });
  assert.equal(title(S), 'keep me');
  assert.equal(S.state.dirty, true);
});

// ── 6. forgetting the token ─────────────────────────────────────────

test('forgetting the token and the data leaves nothing private behind', async (t) => {
  const S = await freshStore(t);
  S.forgetToken({ clearData: true });
  assert.equal(ls.get('rt.token'), undefined);
  assert.equal(ls.get('rt.cache'), undefined);
  assert.equal(S.state.doc, null);
  assert.equal(S.state.status, 'notoken');
});

test('forgetting only the token keeps the cached copy, read-only', async (t) => {
  const S = await freshStore(t);
  S.forgetToken();
  await sleep(0);
  assert.equal(ls.get('rt.token'), undefined);
  assert.equal(cache().doc.texts[0].title, 'A');
  assert.equal(title(S), 'A');
  assert.equal(S.state.status, 'notoken');
});

// ── batched cache writes ────────────────────────────────────────────

test('a burst of edits is written to the cache once, shortly after', async (t) => {
  const S = await freshStore(t);
  let writes = 0;
  const real = localStorage.setItem;
  localStorage.setItem = (k, v) => { if (k === 'rt.cache') writes++; real(k, v); };
  t.after(() => { localStorage.setItem = real; });
  for (let i = 0; i < 10; i++) retitle(S, `edit ${i}`);
  S.cancelAutosave();
  assert.equal(writes, 0, 'nothing written synchronously');
  await sleep(450);
  assert.equal(writes, 1);
  assert.equal(cache().doc.texts[0].title, 'edit 9');
  assert.equal(cache().dirty, true);
});

test('a load right after an edit does not lose the batched edit', async (t) => {
  const S = await freshStore(t);
  retitle(S, 'just typed');
  S.cancelAutosave();
  gh.down = true;                  // offline: load falls back to the cache
  await S.load();
  assert.equal(title(S), 'just typed');
  assert.equal(S.state.dirty, true);
});

// ── view state across a replaced document ───────────────────────────

test('onDocReplaced fires for loads, imports and conflict resolution, not for edits', async (t) => {
  const S = await freshStore(t);
  let n = 0;
  S.onDocReplaced(() => { n++; });
  retitle(S, 'an edit');
  assert.equal(n, 0);
  S.importDoc({ version: 1, texts: [] });
  assert.equal(n, 1);
  await S.load({ force: true });
  assert.equal(n, 2);
  gh.externalEdit(d => { d.texts[0].title = 'elsewhere'; });
  retitle(S, 'mine');
  await S.save();
  S.resolveConflictTakeRemote();
  assert.equal(n, 3);
});

// ── preferences ─────────────────────────────────────────────────────

test('saved filters are merged over the defaults, not instead of them', async (t) => {
  ls.clear();
  ls.set('rt.prefs', JSON.stringify({ sort: 'title', filters: { q: 'kant' } }));
  const S = await import(`../js/store.js?copy=${++copy}`);
  assert.equal(S.state.prefs.sort, 'title');
  assert.equal(S.state.prefs.filters.q, 'kant');
  assert.equal(S.state.prefs.filters.familiarity, '', 'a default filter key is still present');
  assert.equal(S.state.prefs.filters.type, '');
});

// ── 7. compaction ───────────────────────────────────────────────────

test('a save writes rows without empty fields; a load fills them back', async (t) => {
  const S = await freshStore(t);
  const row = S.state.doc.texts[0];
  assert.deepEqual(row.subject_ids, [], 'filled out on load');
  assert.equal(row.date_finished, null);
  S.mutate(d => { d.texts[0].verdict = 'Good.'; d.texts[0].year = null; });
  await S.save();
  const onDisk = gh.doc().texts[0];
  assert.deepEqual(onDisk, { id: 'a', title: 'A', status: 'queued', verdict: 'Good.' });
  assert.deepEqual(cache().doc.texts[0], onDisk, 'the local mirror is compacted too');
  assert.equal(S.state.doc.texts[0].year, null, 'memory keeps the full shape');
  await S.load({ force: true });
  assert.deepEqual(S.state.doc.texts[0].project_ids, []);
  assert.equal(S.state.doc.texts[0].verdict, 'Good.');
});
