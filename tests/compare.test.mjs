// Compare: the Bradley-Terry fit, pair choice, and the audit statistics.
//
// The ranking is recomputed from stored answers every time and never saved,
// so a fitting bug would silently reorder everything the reader sees. These
// pin the properties the view relies on: a consistent set of answers gives
// that order, an unseen text sits in the middle, an unbeaten one stays finite,
// and only answers on this dimension and between these texts count.
//
//   node --test tests/

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { todayISO } from '../js/model.js';
import {
  fitBT, percentiles, nextPair, pairKey, newComparison, suggestedTotal,
  agreement, rankCorrelation, DIMENSION,
  NEXT, decayWeight, weightFor, NEXT_HALF_LIFE_DAYS, CUTOFF_HALF_LIVES,
  nextEligible, queueRelations, AFFINITY, contenders, bridgeShare, nextQueuedPair,
  nextRanking, byNextThenPriority, withoutEligibleAncestor,
} from '../js/compare.js';

const beat = (w, l, extra = {}) => ({ dimension: DIMENSION, winner_id: w, loser_id: l, ...extra });
const order = fit => fit.items.map(i => i.id);

/** A seeded generator, so pair choice is reproducible. */
function rng(seed = 1) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

test('a consistent chain of answers gives that order', () => {
  const fit = fitBT(['c', 'a', 'd', 'b'], [beat('a', 'b'), beat('b', 'c'), beat('c', 'd'), beat('a', 'c'), beat('b', 'd')]);
  assert.deepEqual(order(fit), ['a', 'b', 'c', 'd']);
  assert.equal(fit.used, 5);
  for (const it of fit.items) {
    assert.ok(Number.isFinite(it.ability));
    assert.ok(Number.isFinite(it.se) && it.se > 0);
  }
});

test('with no answers every text sits at the reference strength', () => {
  const fit = fitBT(['a', 'b', 'c'], []);
  assert.equal(fit.used, 0);
  for (const it of fit.items) {
    assert.ok(Math.abs(it.ability) < 1e-9);
    assert.equal(it.games, 0);
  }
});

test('an unbeaten text is ranked first with a finite strength', () => {
  const fit = fitBT(['a', 'b'], [beat('a', 'b'), beat('a', 'b'), beat('a', 'b')]);
  assert.deepEqual(order(fit), ['a', 'b']);
  assert.ok(Number.isFinite(fit.items[0].ability));
  assert.ok(fit.items[0].ability > 0 && fit.items[1].ability < 0);
  assert.equal(fit.items[0].wins, 3);
});

test('an unseen text sits between winners and losers', () => {
  const fit = fitBT(['top', 'new', 'bottom'], [beat('top', 'bottom'), beat('top', 'bottom')]);
  assert.deepEqual(order(fit), ['top', 'new', 'bottom']);
});

test('a tie is half a win each and pulls two texts together', () => {
  const tied = fitBT(['a', 'b'], [beat('a', 'b', { tie: true })]);
  assert.ok(Math.abs(tied.items[0].ability - tied.items[1].ability) < 1e-6);
  assert.equal(tied.items[0].wins, 0.5);
});

test('answers on another dimension, outside the set, or self-pairs are ignored', () => {
  const fit = fitBT(['a', 'b'], [
    { dimension: 'value_rel', winner_id: 'b', loser_id: 'a' },
    beat('b', 'outsider'),
    beat('a', 'a'),
    beat('a', 'b'),
  ]);
  assert.equal(fit.used, 1);
  assert.deepEqual(order(fit), ['a', 'b']);
});

test('more answers make a strength more certain', () => {
  const few = fitBT(['a', 'b'], [beat('a', 'b'), beat('b', 'a')]);
  const many = fitBT(['a', 'b'], Array.from({ length: 20 }, (_, i) => (i % 2 ? beat('a', 'b') : beat('b', 'a'))));
  assert.ok(many.items[0].se < few.items[0].se);
});

test('percentiles are by rank and never below 1%', () => {
  const fit = fitBT(['a', 'b', 'c', 'd'], [beat('a', 'b'), beat('b', 'c'), beat('c', 'd')]);
  const p = percentiles(fit);
  assert.deepEqual(p.get('a'), { rank: 1, of: 4, top: 25 });
  assert.deepEqual(p.get('d'), { rank: 4, of: 4, top: 100 });
  assert.equal(percentiles(fitBT(['solo'], [])).get('solo').top, 100);
  const big = percentiles(fitBT(Array.from({ length: 300 }, (_, i) => `t${i}`), []));
  assert.ok([...big.values()].every(x => x.top >= 1));
});

test('a never-compared text is asked about first', () => {
  const fit = fitBT(['a', 'b', 'fresh'], [beat('a', 'b'), beat('b', 'a')]);
  for (let seed = 1; seed < 20; seed++) {
    const pair = nextPair(fit, { rng: rng(seed) });
    assert.ok(pair.includes('fresh'), `seed ${seed} asked ${pair}`);
  }
});

test('pair choice avoids recent pairs, and stops when nothing is left', () => {
  const ids = ['a', 'b', 'c'];
  const fit = fitBT(ids, [beat('a', 'b'), beat('b', 'c')]);
  const avoid = new Set([pairKey('a', 'b'), pairKey('b', 'c')]);
  const pair = nextPair(fit, { round: 1, avoid, rng: rng(3) });
  assert.deepEqual([...pair].sort(), ['a', 'c']);
  avoid.add(pairKey('a', 'c'));
  assert.equal(nextPair(fit, { avoid, rng: rng(3) }), null);
  assert.equal(nextPair(fitBT(['solo'], [])), null);
  assert.equal(pairKey('x', 'y'), pairKey('y', 'x'));
});

test('a new comparison gets the next id, and a tie flag only when tied', () => {
  const c1 = newComparison([], 'a', 'b');
  assert.equal(c1.id, 'c1');
  assert.equal(c1.dimension, DIMENSION);
  assert.equal('tie' in c1, false);
  const c2 = newComparison([c1], 'a', 'b', true);
  assert.equal(c2.id, 'c2');
  assert.equal(c2.tie, true);
});

test('the suggested total grows as n·log n', () => {
  assert.equal(suggestedTotal(0), 0);
  assert.equal(suggestedTotal(1), 0);
  assert.equal(suggestedTotal(2), 2);
  assert.equal(suggestedTotal(50), 197);
});

test('agreement counts only pairs both scored differently, and skips ties', () => {
  const byId = new Map([
    ['hi', { id: 'hi', predicted: { value_abs: 8 } }],
    ['lo', { id: 'lo', predicted: { value_abs: 3 } }],
    ['same', { id: 'same', predicted: { value_abs: 3 } }],
    ['none', { id: 'none' }],
  ]);
  const r = agreement([
    beat('hi', 'lo'), beat('lo', 'hi'), beat('lo', 'same'), beat('hi', 'none'),
    beat('hi', 'lo', { tie: true }), { dimension: 'value_rel', winner_id: 'hi', loser_id: 'lo' },
  ], byId);
  assert.equal(r.n, 2);
  assert.equal(r.agree, 1);
  assert.equal(r.disagreements[0].winner.id, 'lo');
});

test('rank correlation: +1 in agreement, −1 reversed, null below five', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const chain = ids.slice(1).map((id, i) => beat(ids[i], id));
  const fit = fitBT(ids, [...chain, ...chain]);
  const scored = vals => new Map(ids.map((id, i) => [id, { predicted: { value_abs: vals[i] } }]));
  const agree = rankCorrelation(fit, scored([9, 7, 5, 3, 1]));
  assert.equal(agree.n, 5);
  assert.ok(Math.abs(agree.rho - 1) < 1e-9);
  assert.ok(Math.abs(rankCorrelation(fit, scored([1, 3, 5, 7, 9])).rho + 1) < 1e-9);
  // All the same score says nothing about order.
  assert.equal(rankCorrelation(fit, scored([5, 5, 5, 5, 5])).rho, 0);
  assert.equal(rankCorrelation(fit, scored([9, 7, 5, 3, null])), null);
});

// ── weights and the "next" axis (roadmap 6) ─────────────────────────

const next = (w, l, date, extra = {}) => ({ dimension: NEXT, winner_id: w, loser_id: l, date, ...extra });
const close = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('a weight of one everywhere gives the unweighted fit', () => {
  const answers = [beat('a', 'b'), beat('b', 'c'), beat('a', 'c', { tie: true }), beat('c', 'b')];
  const plain = fitBT(['a', 'b', 'c'], answers);
  const ones = fitBT(['a', 'b', 'c'], answers, { weight: () => 1 });
  assert.deepEqual(ones.items, plain.items);
  assert.equal(ones.used, plain.used);
});

test('an answer at weight ½ twice counts as one answer once', () => {
  const halves = fitBT(['a', 'b'], [beat('a', 'b'), beat('a', 'b')], { weight: () => 0.5 });
  const once = fitBT(['a', 'b'], [beat('a', 'b')]);
  for (let i = 0; i < 2; i++) {
    assert.equal(halves.items[i].id, once.items[i].id);
    assert.ok(close(halves.items[i].ability, once.items[i].ability));
    assert.ok(close(halves.items[i].se, once.items[i].se));
  }
  assert.equal(halves.items[0].games, 2);    // answers used, whatever their weight
  assert.equal(halves.items[0].wins, 1);     // weighted, as the fit sees it
});

test('a weight of zero leaves the answer out entirely', () => {
  const fit = fitBT(['a', 'b'], [beat('a', 'b', { old: true }), beat('b', 'a')],
    { weight: c => (c.old ? 0 : 1) });
  assert.equal(fit.used, 1);
  assert.deepEqual(order(fit), ['b', 'a']);
  assert.ok(fit.items.every(it => it.games === 1));
});

test('a lighter answer moves a text less and leaves it less certain', () => {
  const full = fitBT(['a', 'b'], [beat('a', 'b')]);
  const faint = fitBT(['a', 'b'], [beat('a', 'b')], { weight: () => 0.25 });
  assert.ok(faint.items[0].ability > 0 && faint.items[0].ability < full.items[0].ability);
  assert.ok(faint.items[0].se > full.items[0].se);
});

test('the dimension option picks which answers are fitted', () => {
  const answers = [beat('a', 'b'), next('b', 'a', '2026-12-01')];
  assert.deepEqual(order(fitBT(['a', 'b'], answers)), ['a', 'b']);
  const n = fitBT(['a', 'b'], answers, { dimension: NEXT });
  assert.equal(n.used, 1);
  assert.deepEqual(order(n), ['b', 'a']);
});

test('decay: whole today, half per half-life, nothing past the cutoff or undated', () => {
  const today = '2026-12-17';
  const H = NEXT_HALF_LIFE_DAYS;
  assert.equal(decayWeight('2026-12-17', { today }), 1);
  assert.ok(close(decayWeight('2026-10-18', { today }), 0.5));        // 60 days
  assert.ok(close(decayWeight('2026-08-19', { today }), 0.25));       // 120 days
  assert.ok(close(decayWeight('2026-12-07', { today, halfLife: 10 }), 0.5));
  const atCutoff = new Date(Date.UTC(2026, 11, 17 - H * CUTOFF_HALF_LIVES)).toISOString().slice(0, 10);
  const pastCutoff = new Date(Date.UTC(2026, 11, 16 - H * CUTOFF_HALF_LIVES)).toISOString().slice(0, 10);
  assert.ok(close(decayWeight(atCutoff, { today }), 0.5 ** CUTOFF_HALF_LIVES));
  assert.equal(decayWeight(pastCutoff, { today }), 0);
  assert.equal(decayWeight(undefined, { today }), 0);
  assert.equal(decayWeight('soon', { today }), 0);
  assert.equal(decayWeight('2027-01-01', { today }), 1);               // a clock ahead counts as today
});

test('weightFor ages "next" answers and leaves absolute value alone', () => {
  assert.equal(weightFor(DIMENSION), null);
  const w = weightFor(NEXT, { today: '2026-12-17' });
  assert.ok(close(w({ date: '2026-10-18' }), 0.5));
});

test('a newer "next" answer outweighs an older opposite one', () => {
  const today = '2026-12-17';
  const answers = [next('a', 'b', '2026-06-01'), next('a', 'b', '2026-07-01'), next('b', 'a', '2026-12-10')];
  const fit = fitBT(['a', 'b'], answers, { dimension: NEXT, weight: weightFor(NEXT, { today }) });
  assert.deepEqual(order(fit), ['b', 'a']);
  const unaged = fitBT(['a', 'b'], answers, { dimension: NEXT });
  assert.deepEqual(order(unaged), ['a', 'b']);
});

test('a new comparison can be filed on the "next" axis', () => {
  const c = newComparison([], 'a', 'b', false, NEXT);
  assert.equal(c.dimension, NEXT);
  assert.equal(newComparison([], 'a', 'b').dimension, DIMENSION);
});

// ── the "next" axis: who takes part, and who is asked about together ─

const row = (id, extra = {}) => ({ id, status: 'queued', authors: [], project_ids: [], subject_ids: [], ...extra });

test('only queued and reading texts take part, less required upcoming course readings', () => {
  const due = new Map([
    ['soon', { past: false, optional: false }],
    ['extra', { past: false, optional: true }],
    ['overdue', { past: true, optional: false }],
  ]);
  const ok = id => nextEligible(row(id), due);
  assert.equal(ok('free'), true);
  assert.equal(ok('soon'), false);
  assert.equal(ok('extra'), true);
  assert.equal(ok('overdue'), true);
  assert.equal(nextEligible(row('r', { status: 'reading' })), true);
  for (const status of ['read', 'abandoned', 'triage']) assert.equal(nextEligible(row('x', { status })), false);
  assert.equal(nextEligible(null), false);
});

test('pairs the data already settles are blocked', () => {
  const texts = [
    row('book', { type: 'book' }),
    row('ch1', { parent_id: 'book', chapter_no: 1 }),
    row('ch2', { parent_id: 'book', chapter_no: 2 }),
    row('sec', { parent_id: 'ch2' }),
    row('intro', { parent_id: 'book' }),                 // no place in the reading order
    row('basic'),
    row('advanced', { prerequisite_ids: ['basic'] }),
    row('loose-a', { container: 'Critique of Pure Reason', title: '2 Aesthetic' }),
    row('loose-b', { container: 'Critique of pure reason', title: '3 Analytic' }),
    row('other'),
  ];
  const { blocked } = queueRelations(texts);
  assert.equal(blocked('book', 'ch1'), true);              // contains it
  assert.equal(blocked('sec', 'book'), true);              // at any depth
  assert.equal(blocked('ch1', 'ch2'), true);               // reading order decides
  assert.equal(blocked('loose-a', 'loose-b'), true);       // also for a free-text container
  assert.equal(blocked('ch1', 'intro'), false);            // only one has a place
  assert.equal(blocked('advanced', 'basic'), true);        // prerequisite, either way round
  assert.equal(blocked('basic', 'advanced'), true);
  assert.equal(blocked('ch1', 'other'), false);
  assert.equal(blocked('other', 'other'), true);
  assert.equal(blocked('other', 'missing'), true);
});

test('a parent loop in the data does not hang the relations', () => {
  const { blocked } = queueRelations([row('a', { parent_id: 'b' }), row('b', { parent_id: 'a' }), row('c')]);
  assert.equal(blocked('a', 'b'), true);
  assert.equal(blocked('a', 'c'), false);
});

test('affinity is the strongest thing two texts share', () => {
  const texts = [
    row('book', { type: 'book' }),
    row('c1', { parent_id: 'book', project_ids: ['p'] }),
    row('c2', { parent_id: 'book' }),
    row('p1', { project_ids: ['p'], subject_ids: ['s'] }),
    row('s1', { subject_ids: ['s'], authors: ['Tyler Burge'] }),
    row('t1'),                                            // in subject s through a topic
    row('a1', { authors: ['tyler burge'] }),
    row('none', { authors: ['Someone Else'] }),
  ];
  const subjects = [{ id: 's', topics: [{ id: 'x', text_ids: ['t1'] }] }];
  const { affinity } = queueRelations(texts, { subjects });
  assert.equal(affinity('c1', 'c2'), AFFINITY.container);
  assert.equal(affinity('c1', 'p1'), AFFINITY.project);
  assert.equal(affinity('p1', 's1'), AFFINITY.subject);
  assert.equal(affinity('t1', 's1'), AFFINITY.subject);
  assert.equal(affinity('s1', 'a1'), AFFINITY.author);
  assert.equal(affinity('a1', 'none'), AFFINITY.none);
  assert.equal(affinity('a1', 'missing'), AFFINITY.none);
});

test('contenders: compared texts stay, the rest of the places go by the order given', () => {
  const today = '2026-12-17';
  const ordered = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map(id => row(id));
  const weight = weightFor(NEXT, { today });
  const ids = list => list.map(t => t.id);

  assert.deepEqual(ids(contenders(ordered, [], { size: 3, weight })), ['p1', 'p2', 'p3']);

  // p5 and p6 have a live answer between them: both stay, one place is left.
  const answered = [next('p5', 'p6', '2026-12-01')];
  assert.deepEqual(ids(contenders(ordered, answered, { size: 3, weight })), ['p1', 'p5', 'p6']);

  // More held than there is room for: all of them stay, nothing new comes in.
  assert.deepEqual(ids(contenders(ordered, answered, { size: 1, weight })), ['p5', 'p6']);

  // Faded out, against a text that has left the queue, or on another axis: not held.
  const stale = [
    next('p5', 'p6', '2025-01-01'),
    next('p4', 'gone', '2026-12-01'),
    beat('p6', 'p5'),
  ];
  assert.deepEqual(ids(contenders(ordered, stale, { size: 2, weight })), ['p1', 'p2']);
  assert.deepEqual(ids(contenders([], answered, { weight })), []);
});

test('bridge questions grow from a quarter to three quarters as the ranking settles', () => {
  assert.equal(bridgeShare({ items: [] }), 0);
  assert.equal(bridgeShare({ items: [{ se: 2 }, { se: 2 }] }), 0.25);
  assert.equal(bridgeShare({ items: [{ se: 0.5 }, { se: 2 }] }), 0.5);
  assert.equal(bridgeShare({ items: [{ se: 0.5 }, { se: 1 }] }), 0.75);
});

/** A fit over these ids in this order, every text with the given games and se. */
const fakeFit = (ids, { games = 1, se = 1 } = {}) =>
  ({ items: ids.map(id => ({ id, ability: 0, se, games, wins: 0 })), used: 0 });

test('a never-compared text is placed among its own kind first', () => {
  const texts = [row('x', { project_ids: ['p'] }), row('near'), row('mid'), row('far', { project_ids: ['p'] })];
  const rel = queueRelations(texts);
  const fit = fakeFit(['x', 'near', 'mid', 'far'], { games: 0 });
  let seen = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const got = nextQueuedPair(fit, { rng: rng(seed), ...rel });
    // An unseen text with a relative is paired with it, however far apart in
    // the order; one with none falls back to the nearest text.
    if (got.bridge) continue;
    assert.deepEqual([...got.pair].sort(), ['far', 'x']);
    seen += 1;
  }
  assert.ok(seen > 0);
  // With 'x' as the only possible anchor, the question is always local.
  const only = nextQueuedPair(fit, {
    rng: rng(3), ...rel,
    avoid: new Set([pairKey('near', 'mid'), pairKey('near', 'far'), pairKey('mid', 'far'), pairKey('x', 'near'), pairKey('x', 'mid')]),
  });
  assert.deepEqual({ bridge: only.bridge, pair: [...only.pair].sort() }, { bridge: false, pair: ['far', 'x'] });
});

test('a local question takes the nearest related text; a bridge one the nearest unrelated', () => {
  const texts = [
    row('a', { project_ids: ['p'] }),
    row('b'),
    row('c', { project_ids: ['p'] }),
    row('d', { container: 'Book', project_ids: ['p'] }),
    row('e', { container: 'Book' }),
  ];
  const rel = queueRelations(texts);
  const fit = fakeFit(['a', 'b', 'c', 'd', 'e']);
  // Only 'a' may anchor: every pair without it was asked recently.
  const others = ['b', 'c', 'd', 'e'];
  const avoid = new Set();
  for (const x of others) for (const y of others) if (x < y) avoid.add(pairKey(x, y));

  // round 0 anchors on the least certain text; make that 'a'.
  fit.items[0].se = 5;
  const local = nextQueuedPair(fit, { round: 0, avoid, rng: () => 0.99, ...rel });   // 0.99: no bridge
  assert.equal(local.bridge, false);
  assert.deepEqual([...local.pair].sort(), ['a', 'c']);       // nearest sharing the project, skipping b

  const bridge = nextQueuedPair(fit, { round: 0, avoid, rng: () => 0.01, ...rel });  // 0.01: bridge
  assert.equal(bridge.bridge, true);
  assert.deepEqual([...bridge.pair].sort(), ['a', 'b']);
});

test('among equally near related texts the more related one is chosen', () => {
  const texts = [
    row('l', { subject_ids: ['s'] }),
    row('mid', { container: 'Book', subject_ids: ['s'] }),
    row('r', { container: 'Book' }),
  ];
  const rel = queueRelations(texts);
  const fit = fakeFit(['l', 'mid', 'r']);
  fit.items[1].se = 5;                                       // anchor on 'mid'
  const got = nextQueuedPair(fit, { round: 0, rng: () => 0.99, ...rel });
  assert.deepEqual([...got.pair].sort(), ['mid', 'r']);      // container beats subject
});

test('with no related text a local question falls back to a bridge, and the reverse', () => {
  const lone = queueRelations([row('a'), row('b')]);
  const got = nextQueuedPair(fakeFit(['a', 'b']), { rng: () => 0.99, ...lone });
  assert.equal(got.bridge, true);
  const kin = queueRelations([row('a', { project_ids: ['p'] }), row('b', { project_ids: ['p'] })]);
  const back = nextQueuedPair(fakeFit(['a', 'b']), { rng: () => 0.01, ...kin });
  assert.equal(back.bridge, false);
});

test('blocked and recent pairs are never chosen, and nothing left gives null', () => {
  const texts = [row('book'), row('c1', { parent_id: 'book', chapter_no: 1 }), row('c2', { parent_id: 'book', chapter_no: 2 })];
  const rel = queueRelations(texts);
  const fit = fakeFit(['book', 'c1', 'c2']);
  for (let seed = 1; seed <= 10; seed++) assert.equal(nextQueuedPair(fit, { rng: rng(seed), ...rel }), null);

  const free = queueRelations([row('a'), row('b'), row('c')]);
  const all = fakeFit(['a', 'b', 'c']);
  const avoid = new Set([pairKey('a', 'b'), pairKey('b', 'c')]);
  for (let seed = 1; seed <= 10; seed++) {
    assert.deepEqual([...nextQueuedPair(all, { avoid, rng: rng(seed), ...free }).pair].sort(), ['a', 'c']);
  }
  assert.equal(nextQueuedPair(fakeFit(['solo']), free), null);
});

test('random anchors lean toward the top of the order', () => {
  const ids = Array.from({ length: 30 }, (_, i) => `t${i}`);
  const rel = queueRelations(ids.map(id => row(id)));
  const fit = fakeFit(ids);
  const r = rng(7);
  let top = 0, bottom = 0;
  for (let round = 1; round <= 3000; round++) {
    if (round % 3 === 0) continue;                           // those anchor on uncertainty
    const { pair } = nextQueuedPair(fit, { round, rng: r, ...rel });
    for (const id of pair) {
      const i = Number(id.slice(1));
      if (i < 10) top++; else if (i >= 20) bottom++;
    }
  }
  assert.ok(top > bottom * 1.5, `top ${top}, bottom ${bottom}`);
});

// ── the ranking as the queue uses it ────────────────────────────────

const today = todayISO();
const scoredRow = (id, v, extra = {}) =>
  row(id, { title: id, predicted: { value_abs: v, value_rel: v, cost: 2 }, realized: {}, date_added: '2026-01-01', ...extra });

test('nextRanking fits only live answers between contenders on the next axis', () => {
  const doc = {
    texts: [scoredRow('a', 9), scoredRow('b', 8), scoredRow('c', 7), scoredRow('due', 6), scoredRow('done', 5, { status: 'read' })],
    comparisons: [
      next('c', 'a', today),
      next('a', 'done', today),            // the read text is not in play
      next('due', 'a', today),             // nor is the scheduled one
      beat('a', 'c'),                      // another axis
    ],
  };
  const due = new Map([['due', { past: false, optional: false }]]);
  const r = nextRanking(doc, { due, w: 0.7, alpha: 0.7, size: 10 });
  assert.deepEqual(r.eligible.map(t => t.id), ['a', 'b', 'c']);    // priority order
  assert.deepEqual(r.answers.map(c => `${c.winner_id}>${c.loser_id}`), ['c>a']);
  assert.equal(r.fit.used, 1);
  assert.equal(r.fit.items[0].id, 'c');
});

test('the queue order: ranked texts by your answers, then the rest by priority', () => {
  const texts = [scoredRow('top', 9), scoredRow('mid', 7), scoredRow('low', 3), scoredRow('lower', 2), row('none', { title: 'none', predicted: {}, realized: {} })];
  const doc = { texts, comparisons: [next('lower', 'low', today), next('low', 'mid', today)] };
  const { fit } = nextRanking(doc, { w: 0.7, alpha: 0.7 });
  const out = texts.slice().sort(byNextThenPriority(fit, 0.7, 0.7)).map(t => t.id);
  // 'top' is a contender with no answers yet: not ranked, so it waits in priority order.
  assert.deepEqual(out, ['lower', 'low', 'mid', 'top', 'none']);

  const nothing = nextRanking({ texts, comparisons: [] }, { w: 0.7, alpha: 0.7 });
  const plain = texts.slice().sort(byNextThenPriority(nothing.fit, 0.7, 0.7)).map(t => t.id);
  assert.deepEqual(plain, ['top', 'mid', 'low', 'lower', 'none']);
});

test('a book in play stands for its chapters; without it they take part on their own', () => {
  const texts = [
    row('book', { type: 'book' }),
    row('ch1', { parent_id: 'book' }),
    row('sec', { parent_id: 'ch1' }),
    row('done', { type: 'book', status: 'read' }),
    row('left', { parent_id: 'done' }),
    row('loose', { container: 'A book with no row' }),
    row('loop-a', { parent_id: 'loop-b' }),
    row('loop-b', { parent_id: 'loop-a', status: 'read' }),
  ];
  const eligible = texts.filter(t => nextEligible(t));
  assert.deepEqual(withoutEligibleAncestor(eligible, texts).map(t => t.id), ['book', 'left', 'loose', 'loop-a']);
  // With the book out of play (say, scheduled for a course), its chapter stands in for it.
  const noBook = eligible.filter(t => t.id !== 'book');
  assert.deepEqual(withoutEligibleAncestor(noBook, texts).map(t => t.id), ['ch1', 'left', 'loose', 'loop-a']);
});

test('nextRanking ranks the book, not its queued chapters', () => {
  const doc = { texts: [scoredRow('book', 5), scoredRow('ch1', 9, { parent_id: 'book' }), scoredRow('other', 7)], comparisons: [] };
  const r = nextRanking(doc, { w: 0.7, alpha: 0.7 });
  assert.deepEqual(r.eligible.map(t => t.id), ['other', 'book']);
});
