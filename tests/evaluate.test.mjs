// Evaluate paste-back: parse, diff and merge scores returned from a chat.
//
// A paste can rewrite the predicted block of sixty rows at once, so the rules
// that keep it honest are worth pinning: unknown ids are refused, absent and
// null mean different things, a relative-only pass cannot touch absolute
// scores, and a merge keeps whatever it was not given.
//
//   node --test tests/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseScores, scoreDiff, predictedBlock, restrictToRelative, extraAxes,
  buildExport, rubricVersion, promptOf, DEFAULT_PROMPT, TARGET_SCOPES,
} from '../js/evaluate.js';
import { todayISO } from '../js/model.js';

function doc() {
  return {
    texts: [
      {
        id: 'scored', title: 'Scored', status: 'queued',
        predicted: {
          value_abs: 5, value_rel: 3, cost: 4, reason_abs: 'old abs', reason_rel: 'old rel',
          abs_version: 1, rel_version: 1, rubric_version: 1,
        },
      },
      { id: 'fresh', title: 'Fresh', status: 'queued' },
      { id: 'reading', title: 'Reading', status: 'reading' },
      { id: 'done', title: 'Done', status: 'read', in_pool: true, authors: ['Burge, Tyler'], assessment: 'good' },
    ],
  };
}

const parse = (rows, d = doc()) => parseScores(JSON.stringify(rows), d);
const entry = (p, id) => p.rows.find(r => r.id === id);

// ── parsing ─────────────────────────────────────────────────────────

test('accepts a fenced block with chatter around it', () => {
  const text = 'Here are the scores:\n```json\n[{"id":"fresh","value_abs":7,"reason_abs":"x"}]\n```\nHope that helps.';
  const p = parseScores(text, doc());
  assert.deepEqual(p.errors, []);
  assert.equal(p.rows.length, 1);
  assert.equal(entry(p, 'fresh').scores.value_abs, 7);
});

test('accepts a bare array with prose before and after it', () => {
  const p = parseScores('Sure. [{"id":"fresh","cost":2}] Done.', doc());
  assert.deepEqual(p.errors, []);
  assert.equal(entry(p, 'fresh').scores.cost, 2);
});

test('says what is wrong with a paste that is not a JSON array', () => {
  assert.match(parseScores('', doc()).errors[0], /Nothing pasted/);
  assert.match(parseScores('no brackets here', doc()).errors[0], /No JSON array/);
  assert.match(parseScores('[{"id": "fresh",}]', doc()).errors[0], /not valid JSON/);
  assert.match(parseScores('[]', doc()).errors[0], /Nothing usable/);
});

test('refuses unknown ids, duplicates, and entries without an id', () => {
  const p = parse([
    { id: 'nope', value_abs: 5 },
    { id: 'fresh', value_abs: 5 },
    { id: 'fresh', value_abs: 6 },
    { value_abs: 5 },
    'a string',
  ]);
  assert.equal(p.rows.length, 1, 'only the first "fresh" is usable');
  assert.equal(p.errors.length, 4);
  assert.ok(p.errors.some(e => /no text with id "nope"/.test(e)));
  assert.ok(p.errors.some(e => /appears more than once/.test(e)));
  assert.ok(p.errors.some(e => /has no id/.test(e)));
  assert.ok(p.errors.some(e => /not an object/.test(e)));
});

test('refuses scores that are not numbers or are outside 0–10', () => {
  const p = parse([
    { id: 'fresh', value_abs: 'high' },
    { id: 'scored', value_abs: 11 },
    { id: 'reading', cost: -1 },
  ]);
  assert.equal(p.rows.length, 0);
  assert.equal(p.errors.length, 3);
  // Numeric strings and the bounds themselves are fine.
  const ok = parse([{ id: 'fresh', value_abs: '7.5', cost: 0 }, { id: 'scored', value_abs: 10 }]);
  assert.deepEqual(ok.errors, []);
  assert.equal(entry(ok, 'fresh').scores.value_abs, 7.5);
});

test('an absent axis is not given; an explicit null is', () => {
  const p = parse([{ id: 'scored', value_rel: null }]);
  const e = entry(p, 'scored');
  assert.deepEqual(e.given, { value_rel: true });
  assert.equal(e.scores.value_rel, null);
  assert.equal('value_abs' in e.scores, false);
});

test('an entry with no scores at all is skipped with a warning', () => {
  const p = parse([{ id: 'fresh', reason_abs: 'words only' }, { id: 'scored', cost: 3 }]);
  assert.equal(p.rows.length, 1);
  assert.ok(p.warnings.some(w => /"fresh" mentions no scores/.test(w)));
});

test('warns about scores that come back without a reason', () => {
  const p = parse([{ id: 'fresh', value_abs: 6, value_rel: 4 }]);
  assert.ok(p.warnings.some(w => /no reason for absolute value/.test(w)));
  assert.ok(p.warnings.some(w => /relative score but no reason/.test(w)));
  // A null relative score needs no reason: it says there is no project context.
  const q = parse([{ id: 'fresh', value_abs: 6, reason_abs: 'r', value_rel: null }]);
  assert.deepEqual(q.warnings, []);
});

test('the old single `reason` field still counts as the absolute reason', () => {
  const p = parse([{ id: 'fresh', value_abs: 6, reason: 'from the first prompt' }]);
  assert.deepEqual(p.warnings, []);
  assert.equal(entry(p, 'fresh').reasonAbs, 'from the first prompt');
});

// ── diff ────────────────────────────────────────────────────────────

test('the diff lists only what would change', () => {
  const p = parse([{ id: 'scored', value_abs: 5, value_rel: 6, reason_rel: 'new rel', cost: 4 }]);
  assert.deepEqual(scoreDiff(entry(p, 'scored')), [
    { field: 'value_rel', from: 3, to: 6 },
    { field: 'reason_rel', from: 'old rel', to: 'new rel' },
  ]);
});

test('clearing a score shows in the diff', () => {
  const p = parse([{ id: 'scored', value_rel: null }]);
  assert.deepEqual(scoreDiff(entry(p, 'scored')), [{ field: 'value_rel', from: 3, to: null }]);
});

// ── relative-only passes ────────────────────────────────────────────

test('a relative-only pass ignores absolute value and cost it was not asked for', () => {
  const p = parse([
    { id: 'scored', value_abs: 9, cost: 1, reason_abs: 'overreach', value_rel: 7, reason_rel: 'r' },
    { id: 'fresh', value_rel: 2, reason_rel: 'r' },
  ]);
  assert.deepEqual(extraAxes(p.rows).map(r => r.id), ['scored']);
  const narrowed = restrictToRelative(entry(p, 'scored'));
  assert.deepEqual(narrowed.given, { value_rel: true });
  assert.deepEqual(scoreDiff(narrowed).map(d => d.field), ['value_rel', 'reason_rel']);
  const block = predictedBlock(narrowed, 2);
  assert.equal(block.value_abs, 5);
  assert.equal(block.cost, 4);
  assert.equal(block.reason_abs, 'old abs');
  assert.equal(block.abs_version, 1, 'the absolute score keeps the version that produced it');
});

// ── merge ───────────────────────────────────────────────────────────

test('a merge keeps every axis it was not given, and versions each axis', () => {
  const p = parse([{ id: 'scored', value_rel: 6, reason_rel: 'new rel' }]);
  const block = predictedBlock(entry(p, 'scored'), 3);
  assert.equal(block.value_abs, 5);
  assert.equal(block.cost, 4);
  assert.equal(block.reason_abs, 'old abs');
  assert.equal(block.abs_version, 1);
  assert.equal(block.value_rel, 6);
  assert.equal(block.reason_rel, 'new rel');
  assert.equal(block.rel_version, 3);
  assert.equal(block.rel_date, todayISO());
  assert.equal(block.rubric_version, 3, 'the latest pass to touch the row');
});

test('a merge does not modify the row it read from', () => {
  const d = doc();
  const before = JSON.stringify(d.texts[0]);
  const p = parse([{ id: 'scored', value_abs: 1, reason_abs: 'x' }], d);
  predictedBlock(entry(p, 'scored'), 2);
  assert.equal(JSON.stringify(d.texts[0]), before);
});

test('clearing relative value removes its stale reason', () => {
  const p = parse([{ id: 'scored', value_rel: null }]);
  const block = predictedBlock(entry(p, 'scored'), 2);
  assert.equal(block.value_rel, null);
  assert.equal('reason_rel' in block, false);
});

test('a first full score writes every axis and its version', () => {
  const p = parse([{ id: 'fresh', value_abs: 7, value_rel: 4, cost: 2, reason_abs: 'a', reason_rel: 'b' }]);
  const block = predictedBlock(entry(p, 'fresh'), 1);
  assert.deepEqual(
    { ...block, abs_date: 'D', rel_date: 'D', date: 'D' },
    {
      value_abs: 7, value_rel: 4, cost: 2, reason_abs: 'a', reason_rel: 'b',
      abs_version: 1, abs_date: 'D', rel_version: 1, rel_date: 'D', cost_version: 1,
      date: 'D', rubric_version: 1,
    });
});

// ── export ──────────────────────────────────────────────────────────

test('scopes pick the right rows to score', () => {
  const d = doc();
  const ids = scope => d.texts.filter(TARGET_SCOPES[scope].test).map(t => t.id);
  assert.deepEqual(ids('unscored'), ['fresh', 'reading']);
  assert.deepEqual(ids('queue'), ['scored', 'fresh', 'reading']);
  assert.deepEqual(ids('relative'), ['scored']);
});

test('the export carries the prompt, the corpus, and the ids to score', () => {
  const text = buildExport(doc(), { corpusScope: 'pool', targetScope: 'unscored' });
  assert.ok(text.startsWith(DEFAULT_PROMPT.trim()));
  assert.match(text, /Already read — 1 texts/);
  assert.match(text, /### Burge, Tyler/);
  assert.match(text, /To score — 2 rows/);
  assert.match(text, /id: fresh/);
  assert.match(text, /id: reading/);
  assert.doesNotMatch(text, /id: scored/);
  assert.match(text, /No projects recorded/);
});

test('a relative-only export asks for relative value and nothing else', () => {
  const text = buildExport(doc(), { targetScope: 'relative' });
  assert.match(text, /Relative value only/);
  assert.match(text, /Return a JSON array of \{id, value_rel, reason_rel\}/);
});

test('the prompt and its version come from the file when it has one', () => {
  assert.equal(rubricVersion({}), 1);
  assert.equal(promptOf({}), DEFAULT_PROMPT);
  const d = { rubric: { version: 3, prose: 'Custom prompt.' } };
  assert.equal(rubricVersion(d), 3);
  assert.equal(promptOf(d), 'Custom prompt.');
  assert.equal(promptOf({ rubric: { prose: '   ' } }), DEFAULT_PROMPT);
});
