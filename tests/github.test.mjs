// GitHub transport and encoding.
//
// Everything the tracker holds passes through these two files on its way to
// and from the repository, so a fault here corrupts data rather than showing
// a wrong number. Pinned: non-ASCII text round-trips exactly, malformed bytes
// are refused rather than written back as U+FFFD, a file too big to come back
// inline is fetched through the Blobs API, and each failure is told apart
// (above all a conflict, which must never be retried as if it were transient).
//
//   node --test tests/

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { utf8ToBase64, base64ToUtf8 } from '../js/codec.js';
import { getFile, putFile, checkRepo } from '../js/github.js';

// ── encoding ────────────────────────────────────────────────────────

test('non-ASCII text round-trips exactly', () => {
  const s = 'Stojnić — Salmón, Møller, Noûs, Über Sinn und Bedeutung, “quoted”, §3, 漢字, 🙂';
  assert.equal(base64ToUtf8(utf8ToBase64(s)), s);
  // Latin-1 range is the case btoa() gets silently wrong.
  assert.equal(utf8ToBase64('ó'), Buffer.from('ó', 'utf8').toString('base64'));
});

test('a large document round-trips across the chunk boundary', () => {
  const s = 'Møller — '.repeat(50_000);
  assert.ok(new TextEncoder().encode(s).length > 0x8000 * 4);
  assert.equal(base64ToUtf8(utf8ToBase64(s)), s);
});

test('GitHub’s line-wrapped base64 decodes', () => {
  const b64 = utf8ToBase64('x'.repeat(200) + 'ü');
  const wrapped = b64.match(/.{1,60}/g).join('\n') + '\n';
  assert.equal(base64ToUtf8(wrapped), 'x'.repeat(200) + 'ü');
});

test('malformed UTF-8 is refused, not turned into replacement characters', () => {
  const bad = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]).toString('base64');
  assert.throws(() => base64ToUtf8(bad));
});

// ── transport, faked ────────────────────────────────────────────────

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const target = { owner: 'o', repo: 'r', path: 'data.json', token: 't' };

function reply(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300, status, statusText: '',
    headers: { get: k => headers[k.toLowerCase()] ?? null },
    json: async () => body,
  };
}

/** Answer by path; record each request. */
function fakeGitHub(routes) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, method: init.method || 'GET', init });
    const handler = routes[`${init.method || 'GET'} ${u.pathname}`];
    if (!handler) return reply(404, { message: 'Not Found' });
    const out = await handler(init);
    return out instanceof Error ? Promise.reject(out) : out;
  };
  return calls;
}

const text = '{\n  "texts": [{ "title": "Noûs" }]\n}\n';

test('reads a file inline, with its sha', async () => {
  fakeGitHub({
    'GET /repos/o/r/contents/data.json': () => reply(200, {
      type: 'file', encoding: 'base64', content: utf8ToBase64(text), sha: 'abc', size: 40,
    }),
  });
  assert.deepEqual(await getFile(target), { text, sha: 'abc', size: 40, via: 'contents' });
});

test('a file over 1 MB comes back empty inline and is read through the Blobs API', async () => {
  const calls = fakeGitHub({
    'GET /repos/o/r/contents/data.json': () => reply(200, {
      type: 'file', encoding: 'none', content: '', sha: 'big', size: 1_500_000,
    }),
    'GET /repos/o/r/git/blobs/big': () => reply(200, { encoding: 'base64', content: utf8ToBase64(text) }),
  });
  const r = await getFile(target);
  assert.equal(r.text, text);
  assert.equal(r.via, 'blob');
  assert.equal(calls.length, 2);
});

test('an empty file is read inline, not mistaken for an oversized one', async () => {
  fakeGitHub({
    'GET /repos/o/r/contents/data.json': () => reply(200, {
      type: 'file', encoding: 'base64', content: '', sha: 'e', size: 0,
    }),
  });
  const r = await getFile(target);
  assert.equal(r.text, '');
  assert.equal(r.via, 'contents');
});

test('a missing file and an unreachable repo are told apart', async () => {
  fakeGitHub({ 'GET /repos/o/r': () => reply(200, { private: true }) });
  await assert.rejects(getFile(target), e => e.kind === 'missing' && /does not exist in o\/r/.test(e.message));
  fakeGitHub({});
  await assert.rejects(getFile(target), e => e.kind === 'access' && /not scoped to this repository/.test(e.message));
});

test('a directory at the path is refused', async () => {
  fakeGitHub({ 'GET /repos/o/r/contents/data.json': () => reply(200, { entries: [] }) });
  await assert.rejects(getFile(target), /is a directory/);
});

test('content that is not UTF-8 is refused on read', async () => {
  fakeGitHub({
    'GET /repos/o/r/contents/data.json': () => reply(200, {
      type: 'file', encoding: 'base64', content: Buffer.from([0xff]).toString('base64'), sha: 'x', size: 1,
    }),
  });
  await assert.rejects(getFile(target), /not valid UTF-8/);
});

test('a write sends UTF-8 base64 with the sha it is replacing', async () => {
  const calls = fakeGitHub({
    'PUT /repos/o/r/contents/data.json': () => reply(200, { content: { sha: 'new' }, commit: { sha: 'c1' } }),
  });
  const r = await putFile({ ...target, text, sha: 'old', message: 'm' });
  assert.deepEqual(r, { sha: 'new', commit: 'c1' });
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.sha, 'old');
  assert.equal(base64ToUtf8(body.content), text);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer t');
});

test('creating the file sends no sha', async () => {
  const calls = fakeGitHub({
    'PUT /repos/o/r/contents/data.json': () => reply(201, { content: { sha: 'new' } }),
  });
  await putFile({ ...target, text, sha: null });
  assert.equal('sha' in JSON.parse(calls[0].init.body), false);
});

test('each failure is classified', async () => {
  const put = status => fakeGitHub({
    'PUT /repos/o/r/contents/data.json': () => (typeof status === 'function' ? status() : reply(...status)),
  });
  const kindOf = async () => {
    try { await putFile({ ...target, text, sha: 'old' }); } catch (e) { return e.kind; }
    return 'no error';
  };
  put([409, { message: 'data.json does not match abc' }]);
  assert.equal(await kindOf(), 'conflict');
  put([422, { message: 'sha wasn\'t supplied' }]);
  assert.equal(await kindOf(), 'conflict');
  put([422, { message: 'Invalid request' }]);
  assert.equal(await kindOf(), 'unknown', 'not every 422 is a conflict');
  put([401, { message: 'Bad credentials' }]);
  assert.equal(await kindOf(), 'auth');
  put([403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '0' }]);
  assert.equal(await kindOf(), 'ratelimit');
  put([403, { message: 'Resource not accessible by personal access token' }]);
  assert.equal(await kindOf(), 'access');
  put([413, { message: 'too big' }]);
  assert.equal(await kindOf(), 'toolarge');
  put([502, null]);
  assert.equal(await kindOf(), 'server');
  put(() => new TypeError('Failed to fetch'));
  assert.equal(await kindOf(), 'network');
});

test('checkRepo reports a repository the token cannot see', async () => {
  fakeGitHub({ 'GET /repos/o/r': () => reply(404, { message: 'Not Found' }) });
  await assert.rejects(checkRepo(target), e => e.kind === 'access');
});
