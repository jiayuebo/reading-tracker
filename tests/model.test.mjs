// removeTexts: a delete must take every reference to the deleted ids with it.
// daysSinceISO: whole local calendar days, never off by the UTC offset.
// compactText / hydrateText: data.json leaves empty fields out; memory has them all.
//
//   node --test tests/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeTexts, daysSinceISO, todayISO, newText, compactText, hydrateText, compactDoc, hydrateDoc, byPriority } from '../js/model.js';

function doc() {
  return {
    texts: [
      { id: 'book', title: 'Book' },
      { id: 'ch1', title: 'Chapter 1', parent_id: 'book' },
      { id: 'ch2', title: 'Chapter 2', parent_id: 'book', prerequisite_ids: ['ch1', 'other'] },
      { id: 'other', title: 'Other', prerequisite_ids: ['book'] },
      { id: 'untouched', title: 'Untouched', prerequisite_ids: ['other'] },
    ],
    subjects: [{ id: 's', topics: [{ id: 't1', text_ids: ['book', 'other'] }, { id: 't2', text_ids: ['other'] }] }],
    projects: [{
      id: 'p', text_ids: ['ch1', 'other'],
      questions: [{ id: 'q1', text_ids: ['book'] }, { id: 'q2', text_ids: ['other'] }],
    }],
    courses: [{
      id: 'c',
      sessions: [
        { id: 's1', text_ids: ['book', 'ch1'], optional_ids: ['ch1'] },
        { id: 's2', text_ids: ['other'], optional_ids: [] },
      ],
    }],
    comparisons: [{ id: 'c1', winner_id: 'book', loser_id: 'other' }],
  };
}

test('deleting a parent promotes its children and clears every reference', () => {
  const d = doc();
  const r = removeTexts(d, ['book']);
  assert.deepEqual(r, { removed: 1, promoted: 2 });
  assert.deepEqual(d.texts.map(t => t.id), ['ch1', 'ch2', 'other', 'untouched']);
  assert.equal(d.texts.find(t => t.id === 'ch1').parent_id, null);
  assert.equal(d.texts.find(t => t.id === 'ch2').parent_id, null);
  assert.deepEqual(d.texts.find(t => t.id === 'other').prerequisite_ids, []);
  assert.deepEqual(d.subjects[0].topics[0].text_ids, ['other']);
  assert.deepEqual(d.projects[0].questions[0].text_ids, []);
  assert.deepEqual(d.courses[0].sessions[0].text_ids, ['ch1']);
});

test('course sessions lose the id from both text_ids and optional_ids', () => {
  const d = doc();
  removeTexts(d, ['ch1']);
  assert.deepEqual(d.courses[0].sessions[0], { id: 's1', text_ids: ['book'], optional_ids: [] });
  assert.deepEqual(d.projects[0].text_ids, ['other']);
  assert.deepEqual(d.texts.find(t => t.id === 'ch2').prerequisite_ids, ['other']);
});

test('several ids at once', () => {
  const d = doc();
  const r = removeTexts(d, new Set(['book', 'other']));
  assert.equal(r.removed, 2);
  assert.deepEqual(d.subjects[0].topics.map(t => t.text_ids), [[], []]);
  assert.deepEqual(d.projects[0].text_ids, ['ch1']);
  assert.deepEqual(d.courses[0].sessions[1].text_ids, []);
  assert.deepEqual(d.texts.find(t => t.id === 'untouched').prerequisite_ids, []);
});

test('comparisons are kept as a record', () => {
  const d = doc();
  removeTexts(d, ['book']);
  assert.equal(d.comparisons.length, 1);
});

test('arrays that held no deleted id are left as the same objects', () => {
  const d = doc();
  const t2 = d.subjects[0].topics[1].text_ids;
  const q2 = d.projects[0].questions[1].text_ids;
  const keep = d.texts.find(t => t.id === 'untouched').prerequisite_ids;
  removeTexts(d, ['book']);
  assert.equal(d.subjects[0].topics[1].text_ids, t2);
  assert.equal(d.projects[0].questions[1].text_ids, q2);
  assert.equal(d.texts.find(t => t.id === 'untouched').prerequisite_ids, keep);
});

test('a sparse document without the optional collections is fine', () => {
  const d = { texts: [{ id: 'a' }, { id: 'b', parent_id: 'a' }] };
  assert.deepEqual(removeTexts(d, ['a']), { removed: 1, promoted: 1 });
  assert.deepEqual(d, { texts: [{ id: 'b', parent_id: null }] });
});

test('daysSinceISO counts calendar days, not elapsed hours', () => {
  assert.equal(daysSinceISO('2026-03-01', '2026-03-01'), 0);
  assert.equal(daysSinceISO('2026-02-28', '2026-03-01'), 1);
  // Across a daylight-saving change (8 March 2026 in North America).
  assert.equal(daysSinceISO('2026-03-07', '2026-03-09'), 2);
  assert.equal(daysSinceISO('2025-12-31', '2026-12-31'), 365);
  // A future date is today, not negative; junk is Infinity.
  assert.equal(daysSinceISO('2026-03-02', '2026-03-01'), 0);
  assert.equal(daysSinceISO('', '2026-03-01'), Infinity);
  assert.equal(daysSinceISO(undefined, '2026-03-01'), Infinity);
  // Defaults to the local today, so today is always 0 whatever the time zone.
  assert.equal(daysSinceISO(todayISO()), 0);
});

// ── compactText / hydrateText ───────────────────────────────────────

test('a new row is saved without its empty fields, and loads back whole', () => {
  const row = newText({ id: 'x', title: 'X', authors: ['A. Author'], date_added: '2026-01-02' });
  const saved = compactText(row);
  assert.deepEqual(saved, {
    id: 'x', title: 'X', authors: ['A. Author'], type: 'article', status: 'queued', source: 'queue',
    notes_written: false, carded: false, date_added: '2026-01-02',
    import: { raw_title: 'X', needs_container: false },
  });
  const back = hydrateText(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(back, row, 'every field back, with its empty value');
  assert.deepEqual(Object.keys(back), Object.keys(row), 'in the same order');
});

test('compaction keeps false, zero and array entries, and drops empty blocks', () => {
  const saved = compactText({
    id: 'x', carded: false, pages: 0, verdict: '', year: null,
    predicted: { value_abs: 6, value_rel: null, reason: '' },
    realized: { value_abs: null, date: null },
    reread_log: [{ date: null, kind: 'other' }],
  });
  assert.deepEqual(saved, {
    id: 'x', carded: false, pages: 0,
    predicted: { value_abs: 6 },
    reread_log: [{ date: null, kind: 'other' }],
  });
});

test('hydration fills only newText\'s fields, and keeps the others where they were', () => {
  const back = hydrateText({ id: 'x', title: 'X', doi: '10.1/x', predicted: { value_abs: 6, reason_abs: 'r' }, in_pool: true });
  assert.equal(back.doi, '10.1/x');
  assert.equal(back.in_pool, true);
  assert.equal('reread_log' in back, false, 'a field outside the shape stays absent');
  assert.equal('journal' in back, false);
  assert.deepEqual(back.predicted, { value_abs: 6, value_rel: null, cost: null, date: null, rubric_version: null, reason_abs: 'r' });
  assert.deepEqual(back.subject_ids, []);
  assert.notEqual(hydrateText({ id: 'y' }).subject_ids, back.subject_ids, 'rows never share an empty array');
  assert.equal(back.date_added, null, 'a missing date is not invented');
  const keys = Object.keys(back);
  assert.ok(keys.indexOf('title') < keys.indexOf('import') && keys.indexOf('import') < keys.indexOf('doi'));
});

test('a compacted document round-trips; only texts are compacted', () => {
  const doc = {
    version: 1, rubric: { note: '' },
    texts: [newText({ id: 'a', title: 'A', date_added: '2026-01-01' }), newText({ id: 'b', title: 'B', date_added: '2026-01-01' })],
    subjects: [{ id: 's', goal: '', topics: [] }],
  };
  const saved = JSON.parse(JSON.stringify(compactDoc(doc)));
  assert.deepEqual(saved.subjects, doc.subjects, 'subjects untouched');
  assert.deepEqual(saved.rubric, doc.rubric);
  assert.equal('subject_ids' in saved.texts[0], false);
  assert.deepEqual(hydrateDoc(saved), doc);
  assert.equal(doc.texts[0].subject_ids.length, 0, 'compacting does not touch the document in memory');
  assert.ok('subject_ids' in doc.texts[0]);
});

test('byPriority: scored first by priority, then newest added, undated last, then title', () => {
  const r = (id, extra = {}) => ({ id, title: id, predicted: {}, realized: {}, ...extra });
  const scored = (id, v, cost, extra) => r(id, { predicted: { value_abs: v, value_rel: v, cost }, ...extra });
  const rows = [
    r('b-old', { date_added: '2025-01-01' }),
    r('undated'),
    scored('low', 4, 2),
    r('new', { date_added: '2026-06-01' }),
    scored('high', 8, 2),
    r('a-old', { date_added: '2025-01-01' }),
    r('The c-old', { date_added: '2025-01-01' }),
  ];
  const out = rows.slice().sort(byPriority(0.7, 0.7)).map(t => t.id);
  assert.deepEqual(out, ['high', 'low', 'new', 'a-old', 'b-old', 'The c-old', 'undated']);
});
