// removeTexts: a delete must take every reference to the deleted ids with it.
// daysSinceISO: whole local calendar days, never off by the UTC offset.
//
//   node --test tests/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeTexts, daysSinceISO, todayISO } from '../js/model.js';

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
