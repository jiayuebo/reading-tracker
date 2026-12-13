// Courses: syllabus paste-back, applying it, and the date logic.
//
// applySyllabus writes new rows and links existing ones in one go, so the
// rules worth pinning are: bad ids and dates are caught before anything is
// written, a reading assigned twice is created once, re-applying the same
// syllabus adds nothing, and a course record the reader edited keeps their
// words.
//
//   node --test tests/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSyllabus, applySyllabus, dueDates, nextSession, sortSessions, courseTextIds,
  courseCandidates, applyCandidates, nameFromKey, nameFromShelf, buildSyllabusExport,
  fillFromCandidate, revertToAI,
} from '../js/courses.js';

function doc() {
  return {
    texts: [
      { id: 'quine-two-dogmas', title: 'Two Dogmas of Empiricism', authors: ['W. V. Quine'], status: 'read' },
      { id: 'clifford', title: 'The Ethics of Belief', authors: ['W. K. Clifford'], status: 'queued' },
      { id: 'kant-cpr', title: 'Critique of Pure Reason', authors: ['Immanuel Kant'], type: 'book', status: 'queued' },
      { id: 'stub', title: 'Ch. 3', status: 'triage' },
    ],
    courses: [],
  };
}

const syllabus = (over = {}) => JSON.stringify({
  course: { id: 'ethics-of-belief', name: 'Ethics of Belief', code: 'PHIL 246', term: 'Fall 2026' },
  sessions: [
    {
      date: '2026-09-08', label: 'Week 1',
      readings: [
        { id: 'clifford', optional: false },
        { new: { title: 'The Will to Believe', authors: ['William James'], year: 1896, type: 'article' } },
      ],
    },
    {
      date: '2026-09-15', label: 'Week 2',
      readings: [
        { new: { title: 'The Will to Believe', authors: ['William James'] }, optional: true },
        { new: { title: 'Transcendental Aesthetic', authors: ['Immanuel Kant'], type: 'chapter', parent_id: 'kant-cpr' } },
      ],
    },
  ],
  ...over,
});

// ── parsing ─────────────────────────────────────────────────────────

test('parses a fenced syllabus into sessions and distinct new readings', () => {
  const p = parseSyllabus('```json\n' + syllabus() + '\n```', doc());
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.warnings, []);
  assert.equal(p.course.id, 'ethics-of-belief');
  assert.equal(p.sessions.length, 2);
  assert.equal(p.fresh.length, 2, 'James appears in two sessions but is one reading');
  const james = p.fresh.find(f => f.title === 'The Will to Believe');
  assert.equal(james.sessions, 2);
  assert.equal(p.sessions[1].items[0].optional, true);
  assert.equal(p.fresh.find(f => f.type === 'chapter').parent_id, 'kant-cpr');
});

test('refuses an unknown existing id and a reading with neither id nor title', () => {
  const p = parseSyllabus(syllabus({
    sessions: [{ date: null, label: 'S', readings: [{ id: 'not-there' }, { new: { authors: ['X'] } }, {}] }],
  }), doc());
  assert.equal(p.errors.length, 3);
  assert.match(p.errors[0], /no text with id "not-there"/);
});

test('a bad date or type or parent is a warning, and the safe default is used', () => {
  const p = parseSyllabus(syllabus({
    sessions: [
      { date: '2026-02-30', label: 'Bad day', readings: [] },
      { date: 'Week 3', label: 'Not a date', readings: [] },
      { date: '2026-03-01', label: 'Fine', readings: [{ new: { title: 'Odd Thing', type: 'podcast', parent_id: 'ghost' } }] },
    ],
  }), doc());
  assert.deepEqual(p.errors, []);
  assert.equal(p.sessions[0].date, null);
  assert.equal(p.sessions[1].date, null);
  assert.equal(p.sessions[2].date, '2026-03-01');
  assert.equal(p.fresh[0].type, 'article');
  assert.equal(p.fresh[0].parent_id, null);
  assert.ok(p.warnings.some(w => /not YYYY-MM-DD \("2026-02-30"\)/.test(w)));
  assert.ok(p.warnings.some(w => /"podcast"/.test(w)));
  assert.ok(p.warnings.some(w => /parent "ghost"/.test(w)));
  assert.ok(p.warnings.some(w => /2 sessions have no date/.test(w)));
});

test('says what is missing from a paste that is not a syllabus', () => {
  assert.match(parseSyllabus('nothing', doc()).errors[0], /No JSON object/);
  assert.match(parseSyllabus('{ broken', doc()).errors[0], /No JSON object|not valid JSON/);
  const p = parseSyllabus('{"course": {}}', doc());
  assert.ok(p.errors.some(e => /no name/.test(e)));
  assert.ok(p.errors.some(e => /no "sessions" array/.test(e)));
});

test('a "new" reading already in the tracker is flagged as a probable match', () => {
  const p = parseSyllabus(syllabus({
    sessions: [{
      date: null, label: 'S',
      readings: [
        { new: { title: 'Two Dogmas of Empiricism', authors: ['Willard Van Orman Quine'] } },
        { new: { title: 'Two Dogmas of Empiricism', authors: ['Someone Else'] } },
      ],
    }],
  }), doc());
  const [same, other] = p.fresh;
  assert.equal(same.match.id, 'quine-two-dogmas');
  assert.equal(same.useExisting, true);
  assert.equal(other.match, null, 'same title, different author is not a match');
});

test('triage rows are never offered as matches', () => {
  const p = parseSyllabus(syllabus({
    sessions: [{ date: null, label: 'S', readings: [{ new: { title: 'Ch. 3' } }] }],
  }), doc());
  assert.equal(p.fresh[0].match, null);
});

// ── applying ────────────────────────────────────────────────────────

function apply(d, text = syllabus(), choose = () => 'create') {
  const p = parseSyllabus(text, d);
  assert.deepEqual(p.errors, []);
  return applySyllabus(d, p, new Map(p.fresh.map(f => [f.key, choose(f)])));
}

test('creates the course, queues new readings once, and links every session', () => {
  const d = doc();
  const r = apply(d);
  assert.deepEqual(r, { courseId: 'ethics-of-belief', isNew: true, created: 2, linked: 4 });
  const course = d.courses[0];
  assert.equal(course.name, 'Ethics of Belief');
  assert.deepEqual(course.sessions.map(s => s.date), ['2026-09-08', '2026-09-15']);
  assert.deepEqual(course.sessions[0].text_ids, ['clifford', 'the-will-to-believe']);
  assert.deepEqual(course.sessions[1].text_ids, ['the-will-to-believe', 'transcendental-aesthetic']);
  assert.deepEqual(course.sessions[1].optional_ids, ['the-will-to-believe']);

  const james = d.texts.find(t => t.id === 'the-will-to-believe');
  assert.equal(james.status, 'queued');
  assert.equal(james.source, 'coursework');
  assert.equal(james.year, 1896);
  assert.deepEqual(james.import.courses, ['ethics-of-belief']);
  const ch = d.texts.find(t => t.id === 'transcendental-aesthetic');
  assert.equal(ch.parent_id, 'kant-cpr');
  assert.equal(ch.container, null, 'a linked parent is never stored alongside a named one');
});

test('applying the same syllabus again adds nothing new to the sessions', () => {
  const d = doc();
  apply(d);
  const before = JSON.stringify(d.courses);
  // Second time the new readings exist; link them instead of creating copies.
  apply(d, syllabus(), f => d.texts.find(t => t.title === f.title).id);
  assert.equal(JSON.stringify(d.courses), before);
  assert.equal(d.texts.filter(t => t.title === 'The Will to Believe').length, 1);
});

test('linking to an existing text or skipping creates no row', () => {
  const d = doc();
  const n = d.texts.length;
  const r = apply(d, syllabus(), f => (f.title === 'The Will to Believe' ? 'clifford' : 'skip'));
  assert.equal(r.created, 0);
  assert.equal(d.texts.length, n);
  assert.deepEqual(d.courses[0].sessions[1].text_ids, ['clifford']);
  assert.deepEqual(d.courses[0].sessions[1].optional_ids, ['clifford']);
});

test('an existing course keeps the name the reader gave it', () => {
  const d = doc();
  d.courses.push({ id: 'ethics-of-belief', name: 'My name for it', code: null, term: null, sessions: [] });
  const r = apply(d);
  assert.equal(r.isNew, false);
  assert.equal(d.courses.length, 1);
  assert.equal(d.courses[0].name, 'My name for it');
  assert.equal(d.courses[0].code, 'PHIL 246', 'a blank field is filled');
});

test('new ids never collide with rows already there', () => {
  const d = doc();
  d.texts.push({ id: 'the-will-to-believe', title: 'Something else entirely', status: 'read' });
  apply(d);
  assert.ok(d.texts.some(t => t.id === 'the-will-to-believe-2' && t.title === 'The Will to Believe'));
});

// ── dates ───────────────────────────────────────────────────────────

test('due dates: the next session that assigns it, else the last one past', () => {
  const d = doc();
  d.texts.push({ id: 'done', title: 'Done', status: 'read' });
  d.courses.push({
    id: 'c', name: 'C', sessions: [
      { id: 's1', date: '2026-01-10', text_ids: ['clifford', 'kant-cpr'] },
      { id: 's2', date: '2026-01-20', text_ids: ['clifford', 'done'], optional_ids: ['clifford'] },
      { id: 's3', date: '2026-01-05', text_ids: ['kant-cpr'] },
      { id: 's4', date: null, text_ids: ['clifford'] },
    ],
  });
  const due = dueDates(d, '2026-01-15');
  assert.deepEqual(due.get('clifford'), { date: '2026-01-20', past: false, course: 'C', optional: true });
  assert.deepEqual(due.get('kant-cpr'), { date: '2026-01-10', past: true, course: 'C', optional: false });
  assert.equal(due.has('done'), false, 'a finished text is not due');
  assert.equal(nextSession(d.courses[0], '2026-01-15').id, 's2');
  assert.equal(nextSession(d.courses[0], '2026-02-01'), null);
  assert.deepEqual(courseTextIds(d.courses[0]), ['clifford', 'kant-cpr', 'done']);
});

test('sessions sort by date, undated last in their given order', () => {
  const out = sortSessions([
    { id: 'a', date: null }, { id: 'b', date: '2026-03-01' }, { id: 'c', date: null }, { id: 'd', date: '2026-01-01' },
  ]);
  assert.deepEqual(out.map(s => s.id), ['d', 'b', 'a', 'c']);
});

// ── courses implied by older data ───────────────────────────────────

test('older tags and shelves become candidate courses, and a shelf is retired', () => {
  const d = doc();
  d.texts[0].import = { courses: ['ethics-of-belief-246'] };
  d.texts[1].import = { courses: ['ethics-of-belief-246'] };
  d.texts[1].shelves = ['Readings for Tyler’s seminar', 'keep me'];
  d.texts[2].shelves = ['Readings for Tyler’s seminar'];
  const cands = courseCandidates(d, ['keep-me']);
  assert.deepEqual(cands.map(c => [c.name, c.source, c.text_ids.length]), [
    ['Ethics of belief 246', 'tag', 2],
    ['Tyler’s seminar', 'shelf', 2],
  ], 'a dismissed key is not offered');
  applyCandidates(d, cands);
  assert.equal(d.courses.length, 2);
  assert.deepEqual(d.texts[1].shelves, ['keep me'], 'only the retired shelf comes off');
  assert.equal('shelves' in d.texts[2], false, 'an emptied list goes, per the sparse rule');
  assert.deepEqual(courseCandidates(d, ['keep-me']), [], 'nothing is offered twice');
});

test('names made from keys and shelves', () => {
  assert.equal(nameFromKey('ethics-of-belief-246'), 'Ethics of belief 246');
  assert.equal(nameFromShelf('readings from the Kant seminar'), 'The Kant seminar');
});

// ── export and catalogue fill ───────────────────────────────────────

test('the export lists texts with ids, but not triage rows', () => {
  const text = buildSyllabusExport(doc());
  assert.match(text, /Texts already in the tracker \(3\)/);
  assert.match(text, /clifford — W\. K\. Clifford, The Ethics of Belief/);
  assert.doesNotMatch(text, /stub —/);
});

test('a catalogue fill can be reverted to what the chat gave', () => {
  const p = parseSyllabus(syllabus(), doc());
  const f = p.fresh[0];
  const chat = { title: f.title, authors: [...f.authors], year: f.year, type: f.type };
  fillFromCandidate(f, { title: 'The Will to Believe, and Other Essays', authors: ['William James'], year: 1897, type: 'book', doi: '10.1/x', pages: 332 });
  assert.equal(f.type, 'book');
  assert.equal(f.doi, '10.1/x');
  revertToAI(f);
  assert.deepEqual({ title: f.title, authors: f.authors, year: f.year, type: f.type }, chat);
  assert.equal(f.doi, null);
});
