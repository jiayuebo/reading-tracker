// Pairwise comparisons and the ranking derived from them (spec §3, §5.5).
//
// Modelled on Gwern's resorter. The premise is his: people cannot give
// consistent absolute ratings on a 0–10 scale, but "which of these was worth
// more?" is an easy question, and a ranking can be inferred from noisy answers
// to it. The comparisons are the stored record; the ranking is recomputed from
// them every time it is shown and is never written to the file.
//
// This brings back Bradley-Terry, which §4 retired — but only for texts already
// read. The objection there was to extrapolating a fitted model to texts nobody
// has read. Nothing here predicts anything.
//
// A second axis, NEXT, asks the same kind of question of queued texts (roadmap
// 6). It fits by the same code; only its answers fade with age.

import {
  todayISO, nextSubItemId, daysSinceISO, byIdIndex, groupKey, orderOf, fold, MAX_DEPTH, byPriority,
} from './model.js';

/**
 * One axis only. Absolute value is the one retrospective judgement gets better
 * at over time; relative value is tied to a project state you no longer occupy
 * by the time you compare, so old answers about it would be stale on arrival.
 */
export const DIMENSION = 'value_abs';

/**
 * The second axis (roadmap 6): "which would you rather read next?", asked of
 * queued texts. Unlike the first, its answers depend on where the work is, so
 * they lose weight with age (see decayWeight) instead of standing for good.
 */
export const NEXT = 'next';

/**
 * How fast a "next" answer fades: its weight halves every this many days,
 * about half a term. Past CUTOFF_HALF_LIVES of them it no longer counts at
 * all, since by then it says more about an old plan than the current one.
 */
export const NEXT_HALF_LIFE_DAYS = 60;
export const CUTOFF_HALF_LIVES = 4;

/**
 * Weight of an answer given on `date`: 1 today, ½ one half-life ago, and 0
 * past the cutoff or with no readable date. An undated answer cannot be aged,
 * and counting it at full weight forever is exactly what decay is meant to
 * prevent, so it is dropped rather than guessed at.
 */
export function decayWeight(date, { halfLife = NEXT_HALF_LIFE_DAYS, today = todayISO() } = {}) {
  const age = daysSinceISO(date, today);
  if (!Number.isFinite(age) || age > halfLife * CUTOFF_HALF_LIVES) return 0;
  return 0.5 ** (age / halfLife);
}

/** The weighting each dimension's answers get in the fit; null is "all count fully". */
export function weightFor(dimension, opts) {
  return dimension === NEXT ? (c => decayWeight(c.date, opts)) : null;
}

/** Resorter's default budget: noisy sorting needs about n·log n answers. */
export function suggestedTotal(n) {
  return n < 2 ? 0 : Math.round(n * Math.log(n) + 1);
}

export function newComparison(existing, winnerId, loserId, tie = false, dimension = DIMENSION) {
  const c = {
    id: nextSubItemId(existing || [], 'c'),
    dimension,
    winner_id: winnerId,
    loser_id: loserId,
    date: todayISO(),
  };
  // A tie keeps the winner/loser shape so every entry reads the same way; the
  // order of the two ids carries no meaning when it is set.
  if (tie) c.tie = true;
  return c;
}

/**
 * Fit Bradley-Terry strengths by minorisation-maximisation (Hunter 2004).
 *
 * Ties count as half a win to each side, as resorter and BradleyTerry2 do.
 *
 * Every text also plays one virtual game against a fixed reference of strength
 * 1 and splits it. Without that a text that has only ever won has no finite
 * estimate, and one never compared has none at all; with it, an unseen text
 * sits at the middle and a lopsided record moves it firmly but not to infinity.
 * The reference also fixes the scale, so no renormalisation is needed.
 *
 * An answer can carry a weight below one (an old "next" answer, say). It then
 * counts as that fraction of a game everywhere — in the wins, in the pair
 * counts, and so in the standard error — which the MM update takes as it is.
 * A text whose answers have faded therefore drifts back toward the middle and
 * becomes uncertain again, and nextPair asks about it again without being told.
 * An answer of weight zero is not used at all.
 *
 * @param {object} [opts]
 * @param {string} [opts.dimension] which answers to fit; DIMENSION by default
 * @param {(c: object) => number} [opts.weight] weight of each answer, 1 if absent
 * @returns {{ items: Array<{id, ability, se, games, wins}>, used: number }}
 *   items sorted strongest first; `ability` is log-strength, `se` its standard
 *   error from the observed information; `games` counts the answers used,
 *   whatever their weight; `wins` is weighted, as the fit sees it; `used` is
 *   the number of answers that counted.
 */
export function fitBT(ids, comparisons, {
  dimension = DIMENSION, weight = null, iterations = 500, tol = 1e-8,
} = {}) {
  const n = ids.length;
  const index = new Map(ids.map((id, i) => [id, i]));
  const wins = new Float64Array(n).fill(0.5);
  const games = new Float64Array(n);
  const pairCounts = new Map();
  let used = 0;

  for (const c of comparisons || []) {
    if (c.dimension !== dimension) continue;
    const a = index.get(c.winner_id);
    const b = index.get(c.loser_id);
    if (a == null || b == null || a === b) continue;
    const wt = weight ? Number(weight(c)) : 1;
    if (!(wt > 0)) continue;
    if (c.tie) { wins[a] += wt / 2; wins[b] += wt / 2; } else { wins[a] += wt; }
    games[a] += 1; games[b] += 1;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    pairCounts.set(key, (pairCounts.get(key) || 0) + wt);
    used += 1;
  }
  const pairs = [...pairCounts].map(([k, count]) => {
    const [i, j] = k.split(',').map(Number);
    return [i, j, count];
  });

  let p = new Float64Array(n).fill(1);
  for (let it = 0; it < iterations; it++) {
    const denom = new Float64Array(n);
    for (let i = 0; i < n; i++) denom[i] = 1 / (p[i] + 1);
    for (const [i, j, count] of pairs) {
      const d = count / (p[i] + p[j]);
      denom[i] += d;
      denom[j] += d;
    }
    let delta = 0;
    const next = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      next[i] = wins[i] / denom[i];
      delta = Math.max(delta, Math.abs(Math.log(next[i]) - Math.log(p[i])));
    }
    p = next;
    if (delta < tol) break;
  }

  const info = new Float64Array(n);
  for (let i = 0; i < n; i++) info[i] = p[i] / ((p[i] + 1) ** 2);
  for (const [i, j, count] of pairs) {
    const v = count * p[i] * p[j] / ((p[i] + p[j]) ** 2);
    info[i] += v;
    info[j] += v;
  }

  const items = ids.map((id, i) => ({
    id,
    ability: Math.log(p[i]),
    se: 1 / Math.sqrt(info[i]),
    games: games[i],
    wins: wins[i] - 0.5,
  })).sort((x, y) => y.ability - x.ability);
  return { items, used };
}

/**
 * Where each text sits, as "top X%". Rank-based rather than scaled from the
 * ability, because the reader asked for positions, not a number that pretends
 * to be absolute.
 */
export function percentiles(fit) {
  const n = fit.items.length;
  const out = new Map();
  fit.items.forEach((it, rank) => {
    out.set(it.id, { rank: rank + 1, of: n, top: n > 1 ? Math.max(1, Math.round(((rank + 1) / n) * 100)) : 100 });
  });
  return out;
}

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Choose the next pair to ask about — resorter's heuristic, adapted.
 *
 * Texts never compared come first, since one answer about them is worth far
 * more than a tenth about anything else. After that, every third question
 * anchors on the least certain text and the rest on a random one, which is
 * resorter's guard against greedy selection settling into a loop. The anchor is
 * paired with whichever neighbour in the current order is less certain, so the
 * question lands where the ranking is actually undecided.
 *
 * @param {Set<string>} avoid pair keys asked recently, not to be repeated
 */
export function nextPair(fit, { round = 0, avoid = new Set(), rng = Math.random } = {}) {
  const order = fit.items;
  const n = order.length;
  if (n < 2) return null;

  const pickNeighbour = (i) => {
    const cands = [i - 1, i + 1].filter(j => j >= 0 && j < n)
      .filter(j => !avoid.has(pairKey(order[i].id, order[j].id)))
      .sort((x, y) => order[y].se - order[x].se);
    return cands.length ? cands[0] : null;
  };

  const unseen = order.map((it, i) => (it.games === 0 ? i : -1)).filter(i => i >= 0);
  let anchors;
  if (unseen.length) {
    anchors = shuffle(unseen, rng);
  } else if (round % 3 === 0) {
    anchors = order.map((_, i) => i).sort((x, y) => order[y].se - order[x].se);
  } else {
    anchors = shuffle(order.map((_, i) => i), rng);
  }

  for (const i of anchors) {
    const j = pickNeighbour(i);
    if (j != null) return rng() < 0.5 ? [order[i].id, order[j].id] : [order[j].id, order[i].id];
  }
  // Every neighbouring pair was asked recently: fall back to any unasked pair.
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (!avoid.has(pairKey(order[i].id, order[j].id))) return [order[i].id, order[j].id];
    }
  }
  return null;
}

export { pairKey };

// ── the "next" axis: who takes part, and who is asked about together ─

/**
 * Can this text be asked about on the NEXT axis?
 *
 * Queued and reading texts only: "which would you rather read next?" has no
 * answer for a finished one, and a triage row is not yet a decision to read.
 *
 * A required course reading with an upcoming session is left out, because its
 * date already decides when it is read, and an answer about it would record a
 * preference the reader cannot act on. An optional one, or one whose session
 * has passed, is a free choice again and takes part.
 *
 * @param {Map<string, {past: boolean, optional: boolean}>} [due] from courses.js dueDates
 */
export function nextEligible(t, due = new Map()) {
  if (!t || (t.status !== 'queued' && t.status !== 'reading')) return false;
  const d = due.get(t.id);
  if (d && !d.past && !d.optional) return false;
  return true;
}

/**
 * Eligible texts less any whose container, at any depth, is eligible too.
 *
 * "Which would you rather read next?" is asked of a book, not of its chapter
 * 4: the queue already reads a book's chapters in their own order, and a book
 * with all its chapters queued would otherwise take a dozen of the places in
 * the ranking. So when a book is in play its chapters are not; when it is not
 * (read already, or known only as free text), they take part on their own.
 *
 * @param {object[]} eligible texts that pass nextEligible, in any order; kept in it
 * @param {object[]} texts every text, so containers outside `eligible` resolve
 */
export function withoutEligibleAncestor(eligible, texts) {
  const byId = byIdIndex(texts || []);
  const inPlay = new Set((eligible || []).map(t => t.id));
  return (eligible || []).filter(t => {
    const seen = new Set();
    let cur = t;
    for (let depth = 0; cur && cur.parent_id && depth <= MAX_DEPTH; depth++) {
      // A cycle in the data: stop, and never count the text as its own container.
      if (seen.has(cur.parent_id) || cur.parent_id === t.id) break;
      seen.add(cur.parent_id);
      if (inPlay.has(cur.parent_id)) return false;
      cur = byId.get(cur.parent_id);
    }
    return true;
  });
}

/** How closely two texts are related, highest first; 0 is "nothing in common". */
export const AFFINITY = { container: 4, project: 3, subject: 2, author: 1, none: 0 };

/**
 * What the pair picker needs to know about how texts relate, built once per
 * render from the whole document so that parents out of the queue still count.
 *
 * `blocked(a, b)` is true for pairs whose answer is already settled by the
 * data, so asking would waste a question or record something false:
 *   - one text contains the other, at any depth;
 *   - both sit in the same container and both have a place in its reading
 *     order (orderOf), which the queue already follows inside a group;
 *   - one is listed as a prerequisite of the other.
 *
 * `affinity(a, b)` is the strongest thing they share, by AFFINITY: the same
 * container, a project, a subject (from either direction of that link, as
 * textsForSubject reads it), or an author.
 */
export function queueRelations(texts, { subjects = [] } = {}) {
  const byId = byIdIndex(texts || []);
  const subjectsOf = new Map();
  const addSubject = (id, sid) => {
    if (!subjectsOf.has(id)) subjectsOf.set(id, new Set());
    subjectsOf.get(id).add(sid);
  };
  for (const t of texts || []) for (const sid of t.subject_ids || []) addSubject(t.id, sid);
  for (const sub of subjects || []) {
    for (const topic of sub.topics || []) for (const id of topic.text_ids || []) addSubject(id, sub.id);
  }

  const ancestors = (t) => {
    const out = new Set();
    let cur = t;
    for (let depth = 0; cur && cur.parent_id && depth <= MAX_DEPTH; depth++) {
      if (out.has(cur.parent_id)) break;            // a cycle in the data
      out.add(cur.parent_id);
      cur = byId.get(cur.parent_id);
    }
    return out;
  };
  const shares = (x, y) => {
    for (const v of x) if (y.has(v)) return true;
    return false;
  };
  const authorsOf = t => new Set((t.authors || []).map(fold).filter(Boolean));

  function blocked(aId, bId) {
    const a = byId.get(aId), b = byId.get(bId);
    if (!a || !b || aId === bId) return true;
    if (ancestors(a).has(bId) || ancestors(b).has(aId)) return true;
    const ga = groupKey(a, byId);
    if (ga && ga === groupKey(b, byId) && orderOf(a) != null && orderOf(b) != null) return true;
    if ((a.prerequisite_ids || []).includes(bId) || (b.prerequisite_ids || []).includes(aId)) return true;
    return false;
  }

  function affinity(aId, bId) {
    const a = byId.get(aId), b = byId.get(bId);
    if (!a || !b) return AFFINITY.none;
    const ga = groupKey(a, byId);
    if (ga && ga === groupKey(b, byId)) return AFFINITY.container;
    if (shares(new Set(a.project_ids || []), new Set(b.project_ids || []))) return AFFINITY.project;
    if (shares(subjectsOf.get(aId) || new Set(), subjectsOf.get(bId) || new Set())) return AFFINITY.subject;
    if (shares(authorsOf(a), authorsOf(b))) return AFFINITY.author;
    return AFFINITY.none;
  }

  return { blocked, affinity };
}

/** How many texts are being ranked on the NEXT axis at once, unless told otherwise. */
export const CONTENDERS = 30;

/**
 * Which eligible texts are ranked on the NEXT axis.
 *
 * The queue is long on purpose, and settling all of it would take thousands
 * of answers, while "what next" only needs the top of it right. So every text
 * with an answer that still counts stays in, and the rest of the places, up to
 * `size`, go to never-compared texts in the order given — the queue's priority
 * order. When a contender is read or its answers fade out, the next one in
 * that order takes its place.
 *
 * The predictions only decide who is asked about. They never enter the fit,
 * so the ranking is made of the reader's answers and nothing else.
 *
 * @param {object[]} ordered eligible texts, best predicted priority first
 * @param {object[]} comparisons all comparisons; only live NEXT answers count
 * @returns {object[]} contenders, in the order given
 */
export function contenders(ordered, comparisons, {
  size = CONTENDERS, weight = weightFor(NEXT),
} = {}) {
  // An answer only places a text against one that is also here, so a text
  // whose only live answers are against texts gone from the queue (read,
  // say) has nothing holding it and counts as new.
  const here = new Set((ordered || []).map(t => t.id));
  const held = new Set();
  for (const c of comparisons || []) {
    if (c.dimension !== NEXT || c.winner_id === c.loser_id) continue;
    if (!here.has(c.winner_id) || !here.has(c.loser_id)) continue;
    if (weight && !(Number(weight(c)) > 0)) continue;
    held.add(c.winner_id); held.add(c.loser_id);
  }
  let room = Math.max(0, size - held.size);
  return (ordered || []).filter(t => {
    if (held.has(t.id)) return true;
    if (room > 0) { room -= 1; return true; }
    return false;
  });
}

/**
 * Share of questions that bridge groups: a quarter at first, rising to three
 * quarters as the ranking settles. Early answers place texts among their own
 * kind, where the question is easiest; later ones are what tie the groups into
 * one order, which the fit cannot do without them (unlinked groups are held to
 * each other only by the virtual reference game).
 */
export function bridgeShare(fit) {
  const n = fit.items.length;
  if (!n) return 0;
  const placed = fit.items.filter(it => it.se < 1.3).length / n;
  return 0.25 + 0.5 * placed;
}

/**
 * Choose the next pair on the NEXT axis.
 *
 * The anchor is chosen as nextPair chooses it — never-compared texts first,
 * then every third question the least certain one — except that the random
 * pick leans toward the top of the current order, where a "next" ranking has
 * to be right and the bottom hardly matters.
 *
 * Its partner is the nearest text in the current order that shares something
 * with it (AFFINITY), most-related first among equally near ones; or, on a
 * bridge question, the nearest one that shares nothing. A never-compared text
 * is always placed among its own kind first. Either kind falls back to the
 * other when it has no candidate, and pairs that `blocked` rules out or that
 * were asked recently are never chosen.
 *
 * @returns {{pair: [string, string], bridge: boolean} | null}
 */
export function nextQueuedPair(fit, {
  round = 0, avoid = new Set(), rng = Math.random,
  blocked = () => false, affinity = () => AFFINITY.none,
} = {}) {
  const order = fit.items;
  const n = order.length;
  if (n < 2) return null;

  const allowed = (i, j) => i !== j
    && !avoid.has(pairKey(order[i].id, order[j].id))
    && !blocked(order[i].id, order[j].id);

  const partner = (i, wantBridge) => {
    let best = null;
    for (let j = 0; j < n; j++) {
      if (!allowed(i, j)) continue;
      const aff = affinity(order[i].id, order[j].id);
      if (wantBridge ? aff !== AFFINITY.none : aff === AFFINITY.none) continue;
      const cand = { j, dist: Math.abs(i - j), aff, se: order[j].se };
      if (!best
        || cand.dist < best.dist
        || (cand.dist === best.dist && (cand.aff > best.aff
          || (cand.aff === best.aff && cand.se > best.se)))) best = cand;
    }
    return best ? best.j : null;
  };

  const unseen = order.map((it, i) => (it.games === 0 ? i : -1)).filter(i => i >= 0);
  let anchors;
  if (unseen.length) {
    anchors = shuffle(unseen, rng);
  } else if (round % 3 === 0) {
    anchors = order.map((_, i) => i).sort((x, y) => order[y].se - order[x].se);
  } else {
    // Weighted shuffle (Efraimidis–Spirakis): the top text is about three
    // times as likely as the bottom one to be asked about next.
    anchors = order.map((_, i) => ({ i, key: rng() ** (1 + (2 * i) / n) }))
      .sort((a, b) => b.key - a.key).map(x => x.i);
  }

  const wantBridge = !unseen.length && rng() < bridgeShare(fit);
  for (const i of anchors) {
    let j = partner(i, wantBridge);
    let bridge = wantBridge;
    if (j == null) { j = partner(i, !wantBridge); bridge = !wantBridge; }
    if (j == null) continue;
    const pair = rng() < 0.5 ? [order[i].id, order[j].id] : [order[j].id, order[i].id];
    return { pair, bridge };
  }
  return null;
}

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * The audit (§4, step 5): how often the evaluator's standing scores agree with
 * the reader's answers. Only pairs where both texts carry a predicted absolute
 * value that differs can agree or disagree; ties are left out.
 */
export function agreement(comparisons, byId) {
  let agree = 0;
  const disagreements = [];
  for (const c of comparisons || []) {
    if (c.dimension !== DIMENSION || c.tie) continue;
    const w = byId.get(c.winner_id);
    const l = byId.get(c.loser_id);
    const pw = w && w.predicted && w.predicted.value_abs;
    const pl = l && l.predicted && l.predicted.value_abs;
    if (pw == null || pl == null || pw === pl) continue;
    if (pw > pl) agree += 1; else disagreements.push({ comparison: c, winner: w, loser: l });
  }
  return { n: agree + disagreements.length, agree, disagreements };
}

/**
 * Spearman correlation between the fitted order and the predicted absolute
 * values, over texts that have both. Order against order, so neither side needs
 * to agree on what a 7 means. Null below five texts, where it says nothing.
 */
export function rankCorrelation(fit, byId) {
  const rows = fit.items
    .map(it => ({ ability: it.ability, pred: (byId.get(it.id)?.predicted || {}).value_abs }))
    .filter(r => r.pred != null);
  if (rows.length < 5) return null;
  const rank = (vals) => {
    const idx = vals.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const r = new Array(vals.length);
    for (let k = 0; k < idx.length;) {
      let m = k;
      while (m + 1 < idx.length && idx[m + 1][0] === idx[k][0]) m++;
      const avg = (k + m) / 2 + 1;
      for (let t = k; t <= m; t++) r[idx[t][1]] = avg;
      k = m + 1;
    }
    return r;
  };
  const ra = rank(rows.map(r => r.ability));
  const rp = rank(rows.map(r => r.pred));
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const ma = mean(ra), mp = mean(rp);
  let num = 0, da = 0, dp = 0;
  for (let i = 0; i < rows.length; i++) {
    num += (ra[i] - ma) * (rp[i] - mp);
    da += (ra[i] - ma) ** 2;
    dp += (rp[i] - mp) ** 2;
  }
  return { rho: da && dp ? num / Math.sqrt(da * dp) : 0, n: rows.length };
}

/**
 * The reader's "next" ranking of the queue, as both Compare and the queue's
 * "Your order" sort use it: eligible texts in priority order (a book standing
 * for its own chapters, see withoutEligibleAncestor), the contenders
 * drawn from them, the answers between contenders, and the fit over those.
 *
 * Course due dates are passed in rather than read here, so this file keeps to
 * model.js alone; callers have them from courses.js dueDates.
 *
 * @param {object} doc
 * @param {{ due?: Map, w: number, alpha: number, size?: number, weight?: Function }} opts
 */
export function nextRanking(doc, { due = new Map(), w, alpha, size = CONTENDERS, weight = weightFor(NEXT) }) {
  const texts = (doc && doc.texts) || [];
  const all = (doc && doc.comparisons) || [];
  const eligible = withoutEligibleAncestor(texts.filter(t => nextEligible(t, due)), texts)
    .sort(byPriority(w, alpha));
  const playing = contenders(eligible, all, { size, weight });
  const ids = playing.map(t => t.id);
  const idSet = new Set(ids);
  const answers = all.filter(c => c.dimension === NEXT && idSet.has(c.winner_id) && idSet.has(c.loser_id));
  const fit = fitBT(ids, answers, { dimension: NEXT, weight });
  return { eligible, playing, answers, fit };
}

/**
 * A comparator for the queue's "Your order, then priority" sort.
 *
 * Texts with an answer that still counts come first, strongest first, as the
 * ranking has them; ties there, and every other row, go by priority. A
 * contender with no answers yet is not ranked, only waiting to be asked about,
 * so it stays in the priority order with the rest. Because contenders are
 * drawn from the top of that order, the two halves meet where they should.
 *
 * @param {{ items: Array<{id, ability, games}> }} fit from nextRanking
 */
export function byNextThenPriority(fit, w, alpha) {
  const rank = new Map();
  fit.items.filter(it => it.games > 0).forEach((it, i) => rank.set(it.id, i));
  const fallback = byPriority(w, alpha);
  return (a, b) => {
    const ra = rank.get(a.id), rb = rank.get(b.id);
    if (ra != null && rb == null) return -1;
    if (ra == null && rb != null) return 1;
    if (ra != null && rb != null && ra !== rb) return ra - rb;
    return fallback(a, b);
  };
}
