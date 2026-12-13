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
import {
  fitBT, percentiles, nextPair, pairKey, newComparison, suggestedTotal,
  agreement, rankCorrelation, DIMENSION,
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
