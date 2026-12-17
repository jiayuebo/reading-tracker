// Compare (spec §5.5). One question, two texts, a keypress.
//
// Two questions, one per mode, each its own axis in `comparisons`:
//
//   next    (#/compare)         "Which would you rather read next?", asked of
//                               queued texts (roadmap 6). The default, because
//                               it is the decision the tracker exists for.
//                               Answers fade with age (compare.js decayWeight).
//   regret  (#/compare/regret)  "Which would you more regret never having
//                               read?", asked of read texts: §4's operational
//                               definition of absolute value. Kept as the
//                               check on the predicted scores.
//
// Both ask about two texts at a time, because that is answerable where a
// number out of ten is not. Answers are appended to `comparisons`; the ranking
// in the results is recomputed from them on every render and never written to
// the file (see compare.js).
//
// What the cards leave out matters as much as what they show. The evaluator's
// predicted scores never appear while you are answering: seeing them would
// pull your answer toward them, and these answers are what those scores get
// checked against. In regret mode they appear only in the results, behind
// their own disclosure; in next mode not at all.

import { h, mount } from '../dom.js';
import { state, mutate, onDocReplaced } from '../store.js';
import {
  authorLine, poolEligible, inPool, byIdIndex, daysSinceISO,
} from '../model.js';
import {
  DIMENSION, NEXT, fitBT, nextPair, nextQueuedPair, pairKey, percentiles, suggestedTotal,
  newComparison, agreement, rankCorrelation, nextRanking,
  queueRelations, AFFINITY, NEXT_HALF_LIFE_DAYS, CUTOFF_HALF_LIVES,
} from '../compare.js';
import { dueDates, formatDay } from '../courses.js';

/** §9: comparing is pleasanter than reading, so sessions are short and end cleanly. */
const SESSION_LENGTH = 20;
const RECENT = 8;

const REGRET_SCOPES = {
  // Exactly the Pool view's own set. `in_pool` alone is not enough: a text can
  // keep the flag after it stops being eligible — returned to the queue, say —
  // and the two screens then disagreed about how many texts the pool holds.
  pool: { label: 'Comparison pool', test: t => poolEligible(t) && inPool(t) },
  read: { label: 'Everything read', test: t => poolEligible(t) },
};

const MODES = {
  next: { dimension: NEXT, label: 'What next', href: '#/compare' },
  regret: { dimension: DIMENSION, label: 'Regret, of read texts', href: '#/compare/regret' },
};

/** What a pair has in common, said on the screen so a cross-group pair is not a surprise. */
const KINSHIP = {
  [AFFINITY.container]: 'From the same book',
  [AFFINITY.project]: 'Both linked to a project',
  [AFFINITY.subject]: 'Both in a subject',
  [AFFINITY.author]: 'By the same author',
  [AFFINITY.none]: 'From different corners of the queue',
};

let mode = 'next';
let regretScope = 'pool';
let resultsOpen = false;

/**
 * One sitting per mode. Switching modes keeps each one's place, its undo list
 * and its count towards the twenty, so a look at the other mode does not
 * spend or lose anything.
 */
const freshSession = () => ({
  round: 0,
  current: null,          // [leftId, rightId]
  made: [],               // [{ id, pair }] written this sitting, newest last
  sessionStart: 0,
  recent: [],
});
let sessions = { next: freshSession(), regret: freshSession() };
const S = () => sessions[mode];

// The undo list names comparisons by id, and ids are numbered per document
// (c1, c2, …), so against a different copy an undo could remove someone
// else's answer. A new document starts new sittings.
onDocReplaced(() => { sessions = { next: freshSession(), regret: freshSession() }; });

function remember(key) {
  const s = S();
  s.recent = [...s.recent.filter(k => k !== key), key].slice(-RECENT);
}

function sessionCount() {
  const s = S();
  return s.made.length - s.sessionStart;
}

function record(result, ctx) {
  const s = S();
  if (!s.current) return;
  const [a, b] = s.current;
  const dimension = MODES[mode].dimension;
  let entry = null;
  mutate(d => {
    d.comparisons = d.comparisons || [];
    const c = result === 'tie'
      ? newComparison(d.comparisons, a, b, true, dimension)
      : result === 'left'
        ? newComparison(d.comparisons, a, b, false, dimension)
        : newComparison(d.comparisons, b, a, false, dimension);
    d.comparisons.push(c);
    entry = { id: c.id, pair: [a, b] };
  });
  if (entry) s.made.push(entry);
  remember(pairKey(a, b));
  s.round += 1;
  s.current = null;
  ctx.rerender();
}

function skip(ctx) {
  const s = S();
  if (!s.current) return;
  remember(pairKey(s.current[0], s.current[1]));
  s.round += 1;
  s.current = null;
  ctx.rerender();
}

/**
 * Undo the last answer given in this sitting, and only that.
 *
 * §3 says comparisons are append-only and a changed mind is a new comparison
 * with a later date. A mis-keyed answer seconds ago is not a changed mind, and
 * leaving it in would record a judgement nobody made. Anything older stays.
 */
function undo(ctx) {
  const s = S();
  const last = s.made.pop();
  if (!last) return;
  mutate(d => {
    d.comparisons = (d.comparisons || []).filter(c => c.id !== last.id);
  });
  s.current = last.pair;
  s.recent = s.recent.filter(k => k !== pairKey(last.pair[0], last.pair[1]));
  s.round = Math.max(0, s.round - 1);
  ctx.rerender();
}

function keepGoing(ctx) {
  const s = S();
  s.sessionStart = s.made.length;
  ctx.rerender();
}

export function compareKeys(e, ctx) {
  if (sessionCount() >= SESSION_LENGTH) {
    if (e.key === 'Enter') { e.preventDefault(); keepGoing(ctx); return true; }
    if (e.key === 'u') { e.preventDefault(); undo(ctx); return true; }
    return false;
  }
  const map = {
    1: () => record('left', ctx), ArrowLeft: () => record('left', ctx),
    3: () => record('right', ctx), ArrowRight: () => record('right', ctx),
    2: () => record('tie', ctx), '=': () => record('tie', ctx),
    s: () => skip(ctx), u: () => undo(ctx),
  };
  const fn = map[e.key];
  if (!fn) return false;
  e.preventDefault();
  fn();
  return true;
}

/** @param {string|null} arg the route's argument: 'regret', or nothing for next */
export function renderCompare(root, ctx, arg = null) {
  mode = arg === 'regret' ? 'regret' : 'next';
  if (mode === 'next') renderNext(root, ctx);
  else renderRegret(root, ctx);
}

function modeSwitch() {
  return h('nav.lens', { 'aria-label': 'Which question' },
    Object.entries(MODES).map(([k, m]) => h(k === mode ? 'a.button.primary' : 'a.button',
      { href: m.href, 'aria-current': k === mode ? 'page' : null }, m.label)));
}

/** The question, the stop screen after a sitting, or a note that nothing is left. */
function stage(question, pair, byId, ctx, { kinship = null, back, backLabel, cardOf }) {
  const s = S();
  if (sessionCount() >= SESSION_LENGTH) {
    return h('section.compare-stop',
      h('p.compare-question', `${SESSION_LENGTH} answered this sitting.`),
      h('p.dim', 'A good place to stop. The ranking below has taken them in.'),
      h('div.actions',
        h('button.primary', { onclick: () => keepGoing(ctx) }, 'Keep going'),
        h('a.button', { href: back }, backLabel),
        s.made.length ? h('button', { onclick: () => undo(ctx) }, 'Undo the last answer') : null),
      h('p.hint.dim', h('kbd', 'Enter'), ' keep going · ', h('kbd', 'u'), ' undo'));
  }
  if (!pair) {
    return h('div.empty', h('p', mode === 'next'
      ? 'Every pair worth asking about has been asked recently. Come back after some reading, or add to the queue.'
      : 'Every nearby pair has been asked recently. Come back after some more reading.'));
  }
  const [left, right] = pair.map(id => byId.get(id));
  return h('section.compare-stage',
    h('p.compare-question', question),
    kinship ? h('p.dim.small.compare-kinship', kinship) : null,
    h('div.compare-cards',
      cardOf(left, 'left', '1', ctx),
      h('div.compare-or', 'or'),
      cardOf(right, 'right', '3', ctx)),
    h('div.compare-actions',
      h('button', { onclick: () => record('tie', ctx) }, 'Can’t separate them'),
      h('button', { onclick: () => skip(ctx) }, 'Skip'),
      s.made.length ? h('button.linkish', { onclick: () => undo(ctx) }, 'Undo') : null),
    h('p.hint.dim.compare-keys',
      h('kbd', '1'), ' / ', h('kbd', '←'), ' left · ',
      h('kbd', '3'), ' / ', h('kbd', '→'), ' right · ',
      h('kbd', '2'), ' can’t separate · ', h('kbd', 's'), ' skip · ', h('kbd', 'u'), ' undo · ',
      `${sessionCount()} of ${SESSION_LENGTH} this sitting`),
  );
}

function pickButton(t, side, key, ctx, ...body) {
  return h(`button.compare-card.${side}`, {
    type: 'button',
    'aria-label': `${t.title || 'Untitled'} — choose (${key})`,
    onclick: () => record(side, ctx),
  },
    h('span.compare-title', t.title || '(untitled)'),
    ...body,
    h('span.compare-pick', h('kbd', key), ' this one'));
}

function certainty(se) {
  if (se < 0.7) return ['settled', 'Settled'];
  if (se < 1.3) return ['rough', 'Roughly placed'];
  return ['unsure', 'Barely placed'];
}

function rankList(fit, byId) {
  const pct = percentiles(fit);
  return h('ol.compare-rank', fit.items.map((it) => {
    const t = byId.get(it.id);
    const p = pct.get(it.id);
    const [cls, label] = certainty(it.se);
    return h('li',
      h('span.rank-pos.tabular', `${p.rank}`),
      h('a', { href: `#/text/${encodeURIComponent(it.id)}` }, t.title || '(untitled)'),
      h('span.dim.small', ` ${authorLine(t) || ''}`),
      h('span.spacer'),
      h('span.dim.small.tabular', `top ${p.top}%`),
      h(`span.certainty.${cls}`, { title: `${it.games} comparison${it.games === 1 ? '' : 's'}` }, label));
  }));
}

// ── next: queued texts ───────────────────────────────────────────────

/** "3 weeks", "5 months", "2 years": how long a text has waited, roughly. */
function waited(days) {
  if (!Number.isFinite(days)) return null;
  if (days < 14) return days <= 1 ? 'a day' : `${days} days`;
  if (days < 61) return `${Math.round(days / 7)} weeks`;
  if (days < 730) return `${Math.round(days / 30.4)} months`;
  return `${Math.round(days / 365)} years`;
}

function renderNext(root, ctx) {
  const doc = state.doc;
  const texts = doc.texts || [];
  const byId = byIdIndex(texts);
  const due = dueDates(doc);
  const { eligible, playing, fit } = nextRanking(doc, { due, w: state.prefs.w, alpha: state.prefs.alpha });
  const ids = playing.map(t => t.id);
  const idSet = new Set(ids);
  const rel = queueRelations(texts, { subjects: doc.subjects });
  const s = S();

  const head = h('header.view-head.compare-head',
    h('p.crumb', h('a', { href: '#/queue' }, '← Queue')),
    modeSwitch(),
    h('div.compare-meta',
      h('span.dim.small.tabular',
        `${fit.used} answer${fit.used === 1 ? '' : 's'} counting · ${ids.length} of ${eligible.length} queued texts in play`)),
  );

  if (ids.length < 2) {
    mount(root, head, h('div.empty',
      h('p', 'There need to be at least two queued texts, outside course readings already scheduled, before there is anything to compare.'),
      h('div.empty-actions', h('a.button', { href: '#/queue' }, 'Go to the queue'))));
    return;
  }

  if (s.current && !(idSet.has(s.current[0]) && idSet.has(s.current[1]))) s.current = null;
  if (!s.current) {
    const got = nextQueuedPair(fit, { round: s.round, avoid: new Set(s.recent), ...rel });
    s.current = got ? got.pair : null;
  }
  const kinship = s.current ? KINSHIP[rel.affinity(s.current[0], s.current[1])] : null;

  mount(root,
    head,
    stage('Which would you rather read next?', s.current, byId, ctx, {
      kinship, back: '#/queue', backLabel: 'Back to the queue',
      cardOf: (t, side, key) => queuedCard(t, side, key, ctx, doc, due),
    }),
    h('details.card.compare-results', {
      open: resultsOpen,
      ontoggle: (e) => { resultsOpen = e.target.open; },
    },
      h('summary', `Your order — ${fit.used} answer${fit.used === 1 ? '' : 's'} across ${ids.length} texts`),
      h('p.hint',
        fit.used
          ? 'Recomputed from your answers every time; nothing here is saved. '
          : 'No answers yet. The order below is arbitrary until there are some. ',
        `An answer counts half as much after about ${Math.round(NEXT_HALF_LIFE_DAYS / 30.4)} months and not at all after `
        + `${Math.round((NEXT_HALF_LIFE_DAYS * CUTOFF_HALF_LIVES) / 30.4)}, since what you would read next moves with your work. `
        + `New texts come in from the top of the priority order as others are read.`),
      rankList(fit, byId)),
  );
}

function queuedCard(t, side, key, ctx, doc, due) {
  const size = t.pages ? `${t.pages} pp` : t.est_hours != null ? `about ${t.est_hours} h` : null;
  const meta = [authorLine(t), t.year || null, t.type !== 'article' ? t.type : null, size].filter(Boolean);
  const projects = (t.project_ids || [])
    .map(id => (doc.projects || []).find(p => p.id === id)).filter(Boolean).map(p => p.title);
  const subjects = (t.subject_ids || [])
    .map(id => (doc.subjects || []).find(x => x.id === id)).filter(Boolean).map(x => x.name);
  const d = due.get(t.id);
  const since = waited(daysSinceISO(t.date_added));
  return pickButton(t, side, key, ctx,
    meta.length ? h('span.compare-sub', meta.join(' · ')) : null,
    h('span.compare-tags',
      t.status === 'reading'
        ? h('span.tag.soft', t.date_started ? `Reading since ${t.date_started}` : 'Reading')
        : null,
      ...projects.map(p => h('span.tag.soft', p)),
      ...subjects.map(x => h('span.tag.soft', x))),
    d ? h('span.dim.small', d.past
      ? `Was set for ${d.course}, ${formatDay(d.date)}`
      : `Optional for ${d.course}, ${formatDay(d.date)}`) : null,
    h('span.compare-verdict.dim', since ? `Queued ${since} ago.` : 'No date added.'));
}

// ── regret: read texts ───────────────────────────────────────────────

function renderRegret(root, ctx) {
  const texts = state.doc.texts || [];
  const byId = byIdIndex(texts);
  const pool = texts.filter(REGRET_SCOPES[regretScope].test);
  const ids = pool.map(t => t.id);
  const idSet = new Set(ids);
  const inScope = (state.doc.comparisons || [])
    .filter(c => c.dimension === DIMENSION && idSet.has(c.winner_id) && idSet.has(c.loser_id));
  const fit = fitBT(ids, inScope);
  const target = suggestedTotal(ids.length);
  const s = S();

  const scopeSelect = h('label.sel', h('span.sr-only', 'Which texts'),
    h('select', {
      'aria-label': 'Which texts',
      onchange: (e) => { regretScope = e.target.value; s.current = null; s.recent = []; ctx.rerender(); },
    }, Object.entries(REGRET_SCOPES).map(([k, v]) =>
      h('option', { value: k, selected: k === regretScope }, `${v.label} (${texts.filter(v.test).length})`))));

  const head = h('header.view-head.compare-head',
    h('p.crumb', h('a', { href: '#/pool' }, '← Pool')),
    modeSwitch(),
    h('div.compare-meta',
      scopeSelect,
      h('span.dim.small.tabular',
        `${inScope.length} answered · about ${target} to settle ${ids.length} texts`)),
  );

  if (ids.length < 2) {
    mount(root, head, h('div.empty',
      h('p', regretScope === 'pool'
        ? 'The pool needs at least two texts before there is anything to compare.'
        : 'There need to be at least two read texts to compare.'),
      h('div.empty-actions', h('a.button', { href: '#/pool' }, 'Go to the pool'))));
    return;
  }

  if (s.current && !(idSet.has(s.current[0]) && idSet.has(s.current[1]))) s.current = null;
  if (!s.current) s.current = nextPair(fit, { round: s.round, avoid: new Set(s.recent) });

  mount(root,
    head,
    stage('Which would you more regret never having read?', s.current, byId, ctx, {
      back: '#/pool', backLabel: 'Back to the pool',
      cardOf: (t, side, key) => readCard(t, side, key, ctx),
    }),
    regretResults(fit, pool, byId, inScope),
  );
}

function readCard(t, side, key, ctx) {
  const meta = [authorLine(t), t.year || null, t.type !== 'article' ? t.type : null,
    t.pages ? `${t.pages} pp` : null].filter(Boolean);
  const verdict = (t.verdict || '').trim();
  return pickButton(t, side, key, ctx,
    meta.length ? h('span.compare-sub', meta.join(' · ')) : null,
    h('span.compare-tags',
      t.assessment === 'good' ? h('span.tag.good', 'Good') : null,
      t.assessment === 'bad' ? h('span.tag.bad', 'Bad') : null,
      t.date_finished ? h('span.dim.small', `finished ${t.date_finished}`) : null),
    verdict
      ? h('span.compare-verdict', verdict.length > 320 ? `${verdict.slice(0, 319)}…` : verdict)
      : h('span.compare-verdict.dim', 'No verdict written.'));
}

function regretResults(fit, pool, byId, inScope) {
  const audit = agreement(inScope, byId);
  const rho = rankCorrelation(fit, byId);
  return h('details.card.compare-results', {
    open: resultsOpen,
    ontoggle: (e) => { resultsOpen = e.target.open; },
  },
    h('summary', `Ranking — ${fit.used} answer${fit.used === 1 ? '' : 's'} across ${pool.length} texts`),
    fit.used
      ? h('p.hint', 'Recomputed from your answers every time; nothing here is saved. Texts you have '
        + 'compared less sit nearer the middle until you do.')
      : h('p.hint', 'No answers yet. The order below is arbitrary until there are some.'),
    rankList(fit, byId),
    h('details.compare-audit',
      h('summary', 'Against the evaluator’s scores'),
      h('p.hint.warn', 'Looking at these before you have finished comparing will pull your answers '
        + 'toward them.'),
      audit.n
        ? h('p', `Its predicted absolute values agree with ${audit.agree} of ${audit.n} answers `
          + `(${Math.round((audit.agree / audit.n) * 100)}%) where both texts have one.`)
        : h('p.dim', 'No answered pair has predicted scores on both sides yet.'),
      rho ? h('p', `Order agreement over ${rho.n} texts: Spearman ρ = ${rho.rho.toFixed(2)}.`) : null,
      audit.disagreements.length
        ? h('ul.compare-disagree', audit.disagreements.map(({ winner, loser }) => h('li',
          h('strong', winner.title), ` over ${loser.title}`,
          h('span.dim.small', ` — predicted ${winner.predicted.value_abs} vs ${loser.predicted.value_abs}`))))
        : null),
  );
}
