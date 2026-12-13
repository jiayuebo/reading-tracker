// Lookup: classifying what was pasted, title case, and filling rows from
// catalogue records without overwriting what the reader typed.
//
// The network is faked. What is pinned is the logic around it: which service
// a query goes to, how two catalogues' records of one work are merged, that
// one service failing is survivable, and that a fill never replaces a field
// that already holds something.
//
//   node --test tests/

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyQuery, titleCase, lookup, authorsAgree, applyCandidate, rankCandidates,
  previewChanges, alreadyHave, validISBN,
} from '../js/lookup.js';

// ── classifying the query ───────────────────────────────────────────

test('finds a DOI anywhere in what was pasted, without trailing punctuation', () => {
  assert.deepEqual(classifyQuery('10.2307/2181906.'), { kind: 'doi', value: '10.2307/2181906' });
  assert.deepEqual(classifyQuery('https://doi.org/10.1093/mind/LIX.236.433'),
    { kind: 'doi', value: '10.1093/mind/LIX.236.433' });
  assert.deepEqual(classifyQuery('see (10.1111/nous.12345), p. 3').value, '10.1111/nous.12345');
});

test('turns a JSTOR link into its 10.2307 DOI', () => {
  const want = { kind: 'doi', value: '10.2307/2025310', via: 'JSTOR' };
  assert.deepEqual(classifyQuery('https://www.jstor.org/stable/2025310'), want);
  assert.deepEqual(classifyQuery('https://www.jstor.org/stable/pdf/2025310.pdf?refreqid=x'), want);
  assert.deepEqual(classifyQuery('stable/2025310'), want);
});

test('recognises ISBN-10 and ISBN-13 with or without hyphens', () => {
  assert.deepEqual(classifyQuery('978-0-19-824588-9'), { kind: 'isbn', value: '9780198245889' });
  assert.deepEqual(classifyQuery('0 19 824588 2'), { kind: 'isbn', value: '0198245882' });
  // X stands for 10 in the last place of an ISBN-10, in either case.
  assert.deepEqual(classifyQuery('0-8044-2957-x'), { kind: 'isbn', value: '080442957X' });
});

test('an ISBN with a wrong check digit is flagged, not sent anywhere', async () => {
  assert.deepEqual(classifyQuery('978-0-19-824588-0'), { kind: 'isbn', value: '9780198245880', invalid: true });
  assert.equal(classifyQuery('1234567890').invalid, true);
  assert.equal(classifyQuery('019824588X').invalid, true);
  const calls = fakeFetch({ 'openlibrary.org': () => ({}) });
  await assert.rejects(lookup('9780198245880'), /not a valid ISBN — its check digit/);
  assert.equal(calls.length, 0);
});

test('ISBN check digits', () => {
  for (const ok of ['9780198245889', '0198245882', '080442957X', '0262670011', '9790260000438']) {
    assert.equal(validISBN(ok), true, ok);
  }
  // A 13-digit number outside the 978/979 book ranges is a barcode, not an ISBN.
  for (const bad of ['9780198245880', '0198245883', '1234567890123', '5901234123457', 'X198245882']) {
    assert.equal(validISBN(bad), false, bad);
  }
});

test('anything else is a title; blank is empty', () => {
  assert.deepEqual(classifyQuery('  Two Dogmas  '), { kind: 'title', value: 'Two Dogmas' });
  assert.deepEqual(classifyQuery('1984'), { kind: 'title', value: '1984' });
  assert.deepEqual(classifyQuery('   '), { kind: 'empty' });
  assert.deepEqual(classifyQuery(null), { kind: 'empty' });
});

// ── title case ──────────────────────────────────────────────────────

test('title case fixes shouting and lowercase records', () => {
  assert.equal(titleCase('I.—COMPUTING MACHINERY AND INTELLIGENCE'), 'I.—Computing Machinery and Intelligence');
  assert.equal(titleCase('the myth of the essential indexical'), 'The Myth of the Essential Indexical');
  assert.equal(titleCase('two dogmas of empiricism'), 'Two Dogmas of Empiricism');
});

test('title case capitalises compounds, subtitles and the last word', () => {
  assert.equal(titleCase('anti-individualism and self-knowledge'), 'Anti-Individualism and Self-Knowledge');
  assert.equal(titleCase('mind in a physical world: an essay on the mind-body problem'),
    'Mind in a Physical World: An Essay on the Mind-Body Problem');
  assert.equal(titleCase('what the world is made of'), 'What the World Is Made Of');
});

test('title case leaves a title alone when it is already cased', () => {
  for (const t of ['Sinn und Bedeutung', 'What Is It Like to Be a Bat?', 'Learning to Die in the Anthropocene',
    'Mind & Language', 'McDowell on PhD Theses']) {
    assert.equal(titleCase(t), t);
  }
});

test('title case treats a slash as joining alternatives, not opening a phrase', () => {
  assert.equal(titleCase('truth and/or consequences'), 'Truth and/or Consequences');
  assert.equal(titleCase('the mind/brain identity theory'), 'The Mind/Brain Identity Theory');
  assert.equal(titleCase('belief/desire psychology: a defence'), 'Belief/Desire Psychology: A Defence');
});

test('title case keeps foreign function words down only with evidence', () => {
  assert.equal(titleCase('Über sinn und bedeutung'), 'Über Sinn und Bedeutung');
  assert.equal(titleCase(''), '');
});

// ── matching and filling ────────────────────────────────────────────

test('authors agree on any shared surname; unknown never contradicts', () => {
  assert.equal(authorsAgree({ authors: ['Tyler Burge'] }, { authors: ['T. Burge', 'Other'] }), true);
  assert.equal(authorsAgree({ authors: ['Tyler Burge'] }, { authors: ['Ruth Millikan'] }), false);
  assert.equal(authorsAgree({ authors: [] }, { authors: ['Anyone'] }), true);
  assert.equal(authorsAgree({}, {}), true);
});

test('a fill writes only empty fields, and reports what it changed', () => {
  const row = { title: 'My Title', authors: [], year: null, pages: 12, type: '' };
  const changed = applyCandidate(row, {
    title: 'Their Title', authors: ['A. Author'], year: 1990, pages: 30, type: 'article', doi: '10.1/x',
    journal: '', container: null,
  });
  assert.deepEqual(changed.sort(), ['authors', 'doi', 'type', 'year']);
  assert.equal(row.title, 'My Title');
  assert.equal(row.pages, 12);
  assert.equal('journal' in row, false, 'an empty value is never written');
});

test('overwrite replaces, but still skips what is identical', () => {
  const row = { title: 'Old', year: 1990 };
  assert.deepEqual(applyCandidate(row, { title: 'New', year: 1990 }, { overwrite: true }), ['title']);
});

test('the preview shows the fill without making it', () => {
  const row = { title: 'T', year: null, authors: ['X'] };
  assert.deepEqual(previewChanges(row, { year: 2001, authors: ['Y'] }), [{ field: 'year', from: null, to: 2001 }]);
  assert.equal(row.year, null);
});

test('ranking puts the exact title first, and a disagreeing author lower', () => {
  const row = { title: 'Beyond Concepts', authors: ['Ruth Millikan'] };
  const cands = [
    { title: 'Beyond Concepts: Chapter 4', authors: ['Ruth Millikan'] },
    { title: 'Beyond Concepts', authors: ['A Reviewer'] },
    { title: 'Something Else', authors: ['Ruth Millikan'] },
    { title: 'Beyond Concepts', authors: ['Ruth Garrett Millikan'] },
  ];
  assert.deepEqual(rankCandidates(cands, row).map(c => cands.indexOf(c)), [3, 1, 0, 2]);
  assert.equal(rankCandidates(cands, {}), cands, 'no title to rank by');
});

test('a chapter already under its book is recognised by DOI or title', () => {
  const kids = [{ title: 'Chapter One', doi: '10.1/ABC' }, { title: 'Chapter Two' }];
  assert.equal(alreadyHave(kids, { title: 'x', doi: '10.1/abc' }), kids[0]);
  assert.equal(alreadyHave(kids, { title: 'chapter two' }), kids[1]);
  assert.equal(alreadyHave(kids, { title: 'Chapter Three' }), null);
});

// ── the network, faked ──────────────────────────────────────────────

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Route requests by host to handlers returning a body, or an Error to fail. */
function fakeFetch(routes) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const host = new URL(url).host;
    const out = await routes[host]?.(new URL(url));
    if (out instanceof Error) throw out;
    if (out === undefined) return { ok: false, status: 404, json: async () => ({}) };
    if (typeof out === 'number') return { ok: false, status: out, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => out };
  };
  return calls;
}

const crossrefWork = {
  title: ['MIND IN A PHYSICAL WORLD'], subtitle: ['An Essay on the Mind-Body Problem and Mental Causation'],
  author: [{ given: 'Jaegwon', family: 'Kim' }], issued: { 'date-parts': [[1998]] },
  type: 'book', DOI: '10.7551/mitpress/4629.001.0001', ISBN: ['9780262277730'], publisher: 'The MIT Press',
};

test('a DOI goes to Crossref only, and the record is mapped', async () => {
  const calls = fakeFetch({ 'api.crossref.org': () => ({ message: crossrefWork }) });
  const [c] = await lookup('10.7551/mitpress/4629.001.0001');
  assert.equal(calls.length, 1);
  assert.match(calls[0], /api\.crossref\.org\/works\/10\.7551/);
  assert.equal(c.title, 'Mind in a Physical World: An Essay on the Mind-Body Problem and Mental Causation');
  assert.deepEqual(c.authors, ['Jaegwon Kim']);
  assert.equal(c.year, 1998);
  assert.equal(c.type, 'book');
  assert.equal(c.journal, null, 'a book has no journal');
});

test('a journal article maps its journal and page range', async () => {
  fakeFetch({
    'api.crossref.org': () => ({
      message: {
        title: ['Two Dogmas of Empiricism'], author: [{ given: 'W. V.', family: 'Quine' }],
        'container-title': ['The Philosophical Review'], page: '20-43', type: 'journal-article',
        issued: { 'date-parts': [[1951]] }, DOI: '10.2307/2181906',
      },
    }),
  });
  const [c] = await lookup('10.2307/2181906');
  assert.equal(c.type, 'article');
  assert.equal(c.journal, 'The Philosophical Review');
  assert.equal(c.container, null);
  assert.equal(c.pages, 24);
});

test('an ISBN goes to OpenLibrary', async () => {
  fakeFetch({
    'openlibrary.org': (u) => ({
      [u.searchParams.get('bibkeys')]: {
        title: 'Word and Object', authors: [{ name: 'Willard Van Orman Quine' }],
        publish_date: 'March 1960', number_of_pages: 294,
      },
    }),
  });
  const [c] = await lookup('978-0-262-67001-2');
  assert.equal(c.title, 'Word and Object');
  assert.equal(c.year, 1960);
  assert.equal(c.pages, 294);
  assert.equal(c.isbn, '9780262670012');
});

test('a title search merges both catalogues’ records of one work', async () => {
  const calls = fakeFetch({
    'api.crossref.org': () => ({ message: { items: [crossrefWork] } }),
    'openlibrary.org': () => ({
      docs: [{ title: 'Mind in a Physical World', author_name: ['Jaegwon Kim'], first_publish_year: 1998, number_of_pages_median: 156 }],
    }),
  });
  const out = await lookup('Mind in a Physical World: An Essay', { author: 'Kim' });
  assert.equal(out.length, 1);
  assert.equal(out[0].source, 'Crossref + OpenLibrary');
  assert.equal(out[0].pages, 156, 'the page count comes from OpenLibrary');
  assert.equal(out[0].doi, '10.7551/mitpress/4629.001.0001', 'the DOI from Crossref');
  assert.equal(out.failed, undefined);
  const ol = calls.find(u => u.includes('openlibrary.org/search.json'));
  assert.equal(new URL(ol).searchParams.get('title'), 'Mind in a Physical World', 'searched without the subtitle');
  assert.equal(new URL(ol).searchParams.get('author'), 'Kim');
});

test('a review by someone else is not merged into the work', async () => {
  fakeFetch({
    'api.crossref.org': () => ({
      message: { items: [{ title: ['Mind in a Physical World'], author: [{ given: 'A', family: 'Reviewer' }], type: 'journal-article' }] },
    }),
    'openlibrary.org': () => ({ docs: [{ title: 'Mind in a Physical World', author_name: ['Jaegwon Kim'] }] }),
  });
  const out = await lookup('Mind in a Physical World');
  assert.equal(out.length, 2);
});

test('one catalogue failing is survivable and reported; both failing is an error', async () => {
  fakeFetch({
    'api.crossref.org': () => new TypeError('Failed to fetch'),
    'openlibrary.org': () => ({ docs: [{ title: 'Word and Object', author_name: ['W. V. Quine'] }] }),
  });
  const out = await lookup('Word and Object');
  assert.equal(out.length, 1);
  assert.deepEqual(out.failed, ['Crossref']);

  fakeFetch({ 'api.crossref.org': () => 503, 'openlibrary.org': () => new TypeError('Failed to fetch') });
  await assert.rejects(lookup('Word and Object'), /HTTP 503/);
});

test('a DOI that is not found says so; a timeout says the service did not answer', async () => {
  fakeFetch({ 'api.crossref.org': () => undefined });
  await assert.rejects(lookup('10.1/missing'), /Not found/);
  fakeFetch({ 'api.crossref.org': () => Object.assign(new Error('t'), { name: 'TimeoutError' }) });
  await assert.rejects(lookup('10.1/slow'), /did not respond/);
});

test('an empty query asks nothing', async () => {
  const calls = fakeFetch({});
  assert.deepEqual(await lookup('  '), []);
  assert.equal(calls.length, 0);
});
