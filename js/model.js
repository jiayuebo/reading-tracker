// Schema helpers (spec §3).
//
// Rule for the whole file: data.json is SPARSE. Empty fields are left out when
// a document is saved (compactText), and only newText's fields are filled back
// in when it is loaded (hydrateText). Everything else — reread_log,
// reread_wanted, doi, the varying keys of an `import` block — may be absent
// from any row, so nothing here may assume such a key exists. Read
// defensively; write full shapes only for rows this app creates.

// `collection` is gone. It only ever held author blocks and seminar blocks —
// Google Tasks scaffolding that duplicated information the rows already carry.
// Real containment is now expressed by parent_id, at any depth.
export const TYPES = ['book', 'chapter', 'article', 'section'];
export const STATUSES = ['queued', 'reading', 'read', 'abandoned', 'triage'];
export const SOURCES = ['queue', 'off-list', 'coursework'];

/**
 * Why a text was reread (spec §4.5). The first two are the cases the spec
 * names as the reasons a reread cannot be priced, and the only place the
 * schema preserves which one it was.
 */
export const REREAD_KINDS = [
  ['terrain', 'The terrain has changed'],
  ['canonical', 'Canonical return'],
  ['other', 'Other'],
];

export const STATUS_LABEL = {
  queued: 'Queued', reading: 'Reading', read: 'Read',
  abandoned: 'Abandoned', triage: 'Triage',
};

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Whole calendar days from a YYYY-MM-DD date to today, both in local time.
 * Parsing the date as UTC midnight and measuring against the local clock was
 * a day out for part of every day west of Greenwich. Counting by date, not
 * by elapsed milliseconds, also keeps a daylight-saving day from rounding
 * wrong. Infinity for anything that is not a date.
 */
export function daysSinceISO(iso, today = todayISO()) {
  const day = s => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN;
  };
  const n = day(today) - day(iso);
  return Number.isNaN(n) ? Infinity : Math.max(0, n);
}

export function slugify(s) {
  return String(s).toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'untitled';
}

export function uniqueId(base, taken) {
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** A complete text row: the shape every row has in memory (see hydrateText). */
export function newText(partial = {}) {
  return {
    id: partial.id,
    title: partial.title || '',
    authors: partial.authors || [],
    year: partial.year ?? null,
    type: partial.type || 'article',
    container: partial.container ?? null,
    parent_id: partial.parent_id ?? null,
    status: partial.status || 'queued',
    source: partial.source || 'queue',
    notes_written: false,
    carded: false,
    pages: null,
    est_hours: null,
    familiarity: null,
    predicted: { value_abs: null, value_rel: null, cost: null, date: null, rubric_version: null },
    realized: { value_abs: null, value_rel: null, cost: null, date: null },
    latent: { value_abs: null, value_rel: null, cost: null },
    verdict: '',
    notes_link: null,
    zotero_key: null,
    subject_ids: [],
    project_ids: [],
    prerequisite_ids: [],
    date_added: partial.date_added ?? todayISO(),
    date_started: partial.date_started ?? null,
    date_finished: partial.date_finished ?? null,
    import: {
      raw_title: partial.title || '',
      source_notes: partial.source_notes ?? null,
      needs_container: false,
      container_candidates: null,
    },
    ...(partial.extra || {}),
  };
}

// ── on disk sparse, in memory whole ─────────────────────────────────

/**
 * Every field of newText's shape, in its order, with the empty value it is
 * filled with when absent. `undefined` marks a field that is never empty and
 * is placed but never filled.
 */
const TEXT_SHAPE = [
  ['id'], ['title', ''], ['authors', []], ['year', null], ['type'],
  ['container', null], ['parent_id', null], ['status'], ['source'],
  ['notes_written'], ['carded'], ['pages', null], ['est_hours', null], ['familiarity', null],
  ['predicted', [['value_abs', null], ['value_rel', null], ['cost', null], ['date', null], ['rubric_version', null]]],
  ['realized', [['value_abs', null], ['value_rel', null], ['cost', null], ['date', null]]],
  ['latent', [['value_abs', null], ['value_rel', null], ['cost', null]]],
  ['verdict', ''], ['notes_link', null], ['zotero_key', null],
  ['subject_ids', []], ['project_ids', []], ['prerequisite_ids', []],
  ['date_added', null], ['date_started', null], ['date_finished', null],
  ['import', [['raw_title', null], ['source_notes', null], ['needs_container'], ['container_candidates', null]]],
];

function fill(obj, shape) {
  const out = {};
  for (const [k, empty] of shape) {
    if (k in obj) {
      const v = obj[k];
      out[k] = Array.isArray(empty) && empty.length && v && typeof v === 'object' && !Array.isArray(v)
        ? fill(v, empty) : v;
    } else if (Array.isArray(empty) && empty.length) {
      out[k] = fill({}, empty);
    } else if (empty !== undefined) {
      out[k] = Array.isArray(empty) ? [] : empty;
    }
  }
  for (const k of Object.keys(obj)) if (!(k in out)) out[k] = obj[k];
  return out;
}

/**
 * A text row as the rest of the app expects it: every field of newText's
 * shape present, the missing ones filled with their empty value, in newText's
 * order, with any other fields after them as they were.
 *
 * data.json leaves empty fields out (see compactText), but the views were
 * written against rows that carried every one of them, so a document is
 * filled out once as it is loaded. Fields outside that shape — doi, journal,
 * reread_log, the flags — stay absent when absent, as they always have.
 */
export function hydrateText(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  return fill(row, TEXT_SHAPE);
}

function compactValue(v) {
  if (v === null || v === undefined || v === '') return undefined;
  if (Array.isArray(v)) return v.length ? v : undefined;
  if (typeof v === 'object') {
    let out;
    for (const [k, x] of Object.entries(v)) {
      const c = compactValue(x);
      if (c !== undefined) (out ??= {})[k] = c;
    }
    return out;
  }
  return v;
}

/**
 * A text row as it is written to data.json: without null, empty-string,
 * empty-array or all-empty-object fields, at any depth except inside arrays,
 * whose entries are kept as they are. `false` is kept; it is a value.
 *
 * Empty fields were about half the file. Nothing in the app tells an empty
 * field from an absent one, and hydrateText puts them back on load.
 */
export function compactText(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  return compactValue(row) ?? {};
}

/** The document with every text row compacted; the rest is untouched. */
export function compactDoc(doc) {
  if (!doc || !Array.isArray(doc.texts)) return doc;
  return { ...doc, texts: doc.texts.map(compactText) };
}

/** Fill out every text row in place. For a document just read from disk. */
export function hydrateDoc(doc) {
  if (doc && Array.isArray(doc.texts)) doc.texts = doc.texts.map(hydrateText);
  return doc;
}

// ── relations ───────────────────────────────────────────────────────

/** Map of parent_id -> child rows. Rebuilt per render; at ~450 rows that is well under a millisecond. */
export function childIndex(texts) {
  const m = new Map();
  for (const t of texts) {
    if (!t.parent_id) continue;
    if (!m.has(t.parent_id)) m.set(t.parent_id, []);
    m.get(t.parent_id).push(t);
  }
  return m;
}

export function byIdIndex(texts) {
  return new Map(texts.map(t => [t.id, t]));
}

/** Container display name for a child row, whether linked by id or free text. */
export function containerName(t, byId) {
  if (t.parent_id && byId.has(t.parent_id)) return byId.get(t.parent_id).title;
  return t.container || null;
}

/**
 * Which group a row hangs under, at any depth: a real parent row if one is
 * linked, otherwise the free-text container it names.
 *
 * The fallback matters. Four rows point at books that have no row of their own
 * ("Critique of Pure Reason", "Lectures on Logic"). Grouping them by the string
 * keeps the hierarchy visible without inventing rows nobody asked for.
 */
export function groupKey(t, byId) {
  if (t.parent_id && byId.has(t.parent_id)) return `id:${t.parent_id}`;
  if (t.container) return `text:${fold(t.container)}`;
  return null;
}

export const MAX_DEPTH = 8;

/**
 * Every id at or below `id`. Used to stop a row being made its own ancestor —
 * arbitrary nesting means a cycle would hang the renderer, so the parent picker
 * refuses to offer one rather than trusting the data to be acyclic.
 */
export function descendantIds(id, children) {
  const out = new Set();
  const walk = (cur, depth) => {
    if (depth > MAX_DEPTH) return;
    for (const c of children.get(cur) || []) {
      if (out.has(c.id)) continue;
      out.add(c.id);
      walk(c.id, depth + 1);
    }
  };
  walk(id, 0);
  return out;
}

/**
 * Delete texts and every reference to them. Call inside mutate().
 *
 * A text id is pointed at from all of these, and a delete that misses one
 * leaves the file quietly inconsistent — an id that resolves to nothing, which
 * every reader of that field then has to defend against:
 *
 *   texts[].parent_id                    children are promoted to top level
 *   texts[].prerequisite_ids
 *   subjects[].topics[].text_ids
 *   projects[].text_ids
 *   projects[].questions[].text_ids
 *   courses[].sessions[].text_ids        and optional_ids
 *
 * Comparisons are deliberately left alone. §3 makes them an append-only record
 * of judgements actually made, and fitBT already ignores any id it is not
 * given, so an answer about a deleted text costs nothing and erases no history.
 *
 * A key is only rewritten when it actually held a deleted id, so the save's
 * diff shows the deletion and nothing else.
 *
 * @param {object} d the document
 * @param {Iterable<string>} idList
 * @returns {{ removed: number, promoted: number }}
 */
export function removeTexts(d, idList) {
  const ids = new Set(idList);
  const prune = (arr) => (arr || []).some(x => ids.has(x)) ? arr.filter(x => !ids.has(x)) : null;
  const before = (d.texts || []).length;
  d.texts = (d.texts || []).filter(t => !ids.has(t.id));
  let promoted = 0;
  for (const t of d.texts) {
    if (t.parent_id && ids.has(t.parent_id)) { t.parent_id = null; promoted++; }
    const p = prune(t.prerequisite_ids); if (p) t.prerequisite_ids = p;
  }
  for (const sub of d.subjects || []) {
    for (const tp of sub.topics || []) { const p = prune(tp.text_ids); if (p) tp.text_ids = p; }
  }
  for (const pr of d.projects || []) {
    const p = prune(pr.text_ids); if (p) pr.text_ids = p;
    for (const q of pr.questions || []) { const qp = prune(q.text_ids); if (qp) q.text_ids = qp; }
  }
  for (const c of d.courses || []) {
    for (const s of c.sessions || []) {
      const a = prune(s.text_ids); if (a) s.text_ids = a;
      const o = prune(s.optional_ids); if (o) s.optional_ids = o;
    }
  }
  return { removed: before - d.texts.length, promoted };
}

export function unreadPrerequisites(t, byId) {
  return (t.prerequisite_ids || [])
    .map(id => byId.get(id))
    .filter(p => p && p.status !== 'read');
}

// ── display ─────────────────────────────────────────────────────────

/**
 * 20 rows have an empty `authors` array and many of those carry the author
 * inside the title instead ("Ezra Rubenstein, \"Two Approaches…\""). Return
 * null rather than inventing one; the caller omits the field.
 */
export function authorLine(t) {
  const a = t.authors || [];
  if (!a.length) return null;
  if (a.length === 1) return a[0];
  if (a.length === 2) return `${a[0]} & ${a[1]}`;
  return `${a[0]} et al.`;
}

/**
 * Where a row sits inside its parent, or null if it has no place.
 *
 * `chapter_no` is set by the chapter importer. The fallback reads a leading
 * number off the title, because numbering the title by hand — "3 Anti-
 * Individualism" — was the only way to force reading order before this
 * existed, and those rows should keep working without being edited.
 */
export function orderOf(t) {
  if (!t) return null;
  if (Number.isInteger(t.chapter_no)) return t.chapter_no;
  const m = String(t.title || '').match(/^\s*(?:chapter|chap\.?|part|section)?\s*(\d{1,3})\s*[.:—–)-]?\s+\S/i);
  return m ? Number(m[1]) : null;
}

export function sortKeyTitle(t) {
  return String(t.title || '').toLowerCase().replace(/^(the|a|an)\s+/, '');
}

// ── subjects (spec §3, §5.6) ────────────────────────────────────────

/**
 * §3: 0 unfamiliar / 1 exposed / 2 can explain / 3 can use.
 *
 * The wording matters as much as the number. "Can explain" and "can use" are
 * different competences and the gap between them is where most reading stalls —
 * you can follow a completeness proof long before you can construct one.
 */
export const MASTERY = [
  [0, 'unfamiliar'],
  [1, 'exposed'],
  [2, 'can explain'],
  [3, 'can use'],
];

export function masteryLabel(n) {
  const m = MASTERY.find(([v]) => v === Number(n));
  return m ? m[1] : 'unfamiliar';
}

/**
 * §3: progress is the count of topics at or above target, deliberately NOT a
 * percentage. A bar invites gaming — splitting one hard topic into three easy
 * ones would move it — where a count just says what is true.
 */
export function subjectProgress(sub) {
  const topics = sub.topics || [];
  const target = sub.target_mastery ?? 2;
  const at = topics.filter(t => Number(t.mastery || 0) >= target).length;
  return { at, total: topics.length, target };
}

/**
 * Texts belonging to a subject, from both directions §3 records them in:
 * `text.subject_ids` says a text belongs to the subject, `topic.text_ids` says
 * it covers a particular topic. Neither implies the other, so the union is what
 * the reader means by "the reading for this subject".
 */
export function textsForSubject(sub, texts) {
  const ids = new Set();
  for (const t of texts) if ((t.subject_ids || []).includes(sub.id)) ids.add(t.id);
  for (const topic of sub.topics || []) for (const id of topic.text_ids || []) ids.add(id);
  return texts.filter(t => ids.has(t.id));
}

export function nextSubItemId(existing, prefix) {
  const taken = new Set((existing || []).map(x => x.id));
  let n = 1;
  while (taken.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

// ── comparison pool (spec §4) ───────────────────────────────────────

/**
 * Can this text be compared at all?
 *
 * §4: comparisons are drawn only from completed reading — the whole constraint
 * is that unread texts cannot be judged against each other.
 *
 * §10: a row imported from a syllabus but never confirmed as actually read is
 * excluded. A wrong row there does not merely mislabel itself; it enters the
 * Bradley-Terry training set and teaches the rubric something false, which then
 * propagates to every prediction in the queue.
 *
 * `abandoned` is deliberately out. It is a first-class outcome worth keeping,
 * but "which would I more regret never having read" is not answerable about a
 * text that was put down partway.
 */
export function poolEligible(t) {
  if (t.status !== 'read') return false;
  if ((t.import || {}).confidence === 'syllabus') return false;
  return true;
}

export function inPool(t) { return t.in_pool === true; }

/**
 * What a pool of this size costs, at §4's 4-6 comparisons per item per
 * dimension. Each comparison covers two items, so ~2.5N per dimension.
 * Surfaced live while choosing, because the number is the whole argument for
 * sampling rather than comparing the entire read corpus.
 */
export function poolCost(n) {
  const perDimension = Math.ceil(n * 2.5);
  const total = perDimension * 3;
  return {
    perDimension,
    total,
    batches: Math.ceil(total / 20),
    minutes: Math.round(total * 3 / 60),
  };
}

// ── scores (from an evaluation, or typed in by hand) ────────────────

/** Which block a score comes from: realized beats predicted for read texts. */
export function scores(t) {
  const r = t.realized || {};
  const p = t.predicted || {};
  return {
    value_abs: r.value_abs ?? p.value_abs ?? null,
    value_rel: r.value_rel ?? p.value_rel ?? null,
    cost: r.cost ?? p.cost ?? null,
  };
}

export function isScored(t) {
  const s = scores(t);
  return s.value_abs != null || s.value_rel != null || s.cost != null;
}

/**
 * priority = value / cost^alpha, where value = w*abs + (1-w)*rel.
 *
 * Returns null — never NaN, never Infinity — when the inputs are not there,
 * which is still true of many rows. Callers must handle null; that is
 * cheaper than defending against NaN leaking into a comparator.
 */
export function priority(t, w, alpha) {
  const s = scores(t);
  if (s.cost == null) return null;
  if (s.value_abs == null && s.value_rel == null) return null;
  const abs = s.value_abs ?? s.value_rel;
  const rel = s.value_rel ?? s.value_abs;
  const value = w * abs + (1 - w) * rel;
  const cost = Math.max(Number(s.cost), 0.1); // cost 0 would divide by zero
  const p = value / Math.pow(cost, alpha);
  return Number.isFinite(p) ? p : null;
}

/**
 * The queue's default order, as a comparator: priority highest first, rows
 * without one after every row with one, then newest added, then title, so the
 * order never jitters. Rows with no date added go last among equals.
 *
 * Shared by the queue's "Priority" sort and by Compare, which brings texts
 * into its "next" ranking in this order (compare.js contenders).
 */
export function byPriority(w, alpha) {
  return (a, b) => {
    const pa = priority(a, w, alpha), pb = priority(b, w, alpha);
    if (pa != null && pb == null) return -1;
    if (pa == null && pb != null) return 1;
    if (pa != null && pb != null && pa !== pb) return pb - pa;
    const da = a.date_added || '', db = b.date_added || '';
    if (da !== db) {
      if (!da) return 1;
      if (!db) return -1;
      return da > db ? -1 : 1;
    }
    return sortKeyTitle(a).localeCompare(sortKeyTitle(b));
  };
}

/** Spec §4: the read/card quadrant. Needs both value axes. */
export function quadrant(t, midpoint = 5) {
  const s = scores(t);
  if (s.value_abs == null || s.value_rel == null) return null;
  const hiAbs = s.value_abs >= midpoint;
  const hiRel = s.value_rel >= midpoint;
  if (hiAbs && hiRel) return { key: 'now', label: 'Read now, carefully', card: true, note: 'Card it.' };
  if (hiAbs && !hiRel) return { key: 'keep', label: "Read eventually. Don't lose it", card: true, note: 'Card it when read.' };
  if (!hiAbs && hiRel) return { key: 'fast', label: 'Read fast, instrumentally', card: false, note: "Extract and move on. Don't card." };
  return { key: 'cut', label: 'Cut', card: false, note: 'Neither axis justifies the hours.' };
}

// ── document validation (import path) ───────────────────────────────

export function validateDoc(obj) {
  const errs = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return ['Not a JSON object.'];
  if (!Array.isArray(obj.texts)) errs.push('Missing `texts` array.');
  for (const k of ['subjects', 'projects', 'comparisons', 'courses']) {
    if (k in obj && !Array.isArray(obj[k])) errs.push(`\`${k}\` is present but not an array.`);
  }
  if (Array.isArray(obj.texts)) {
    const seen = new Set();
    obj.texts.forEach((t, i) => {
      if (!t || typeof t !== 'object') { errs.push(`texts[${i}] is not an object.`); return; }
      if (!t.id) errs.push(`texts[${i}] has no id.`);
      else if (seen.has(t.id)) errs.push(`Duplicate id "${t.id}".`);
      else seen.add(t.id);
      if (t.status && !STATUSES.includes(t.status)) errs.push(`texts[${i}] "${t.id}" has unknown status "${t.status}".`);
    });
  }
  return errs;
}

export function emptyDoc() {
  return {
    version: 1,
    updated: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    texts: [], subjects: [], projects: [], comparisons: [], courses: [], rubric: {},
  };
}

/**
 * Normalise a string for matching: case, accents, and punctuation all go.
 *
 * Bibliographic titles are full of punctuation that nobody types the same way
 * twice — colons before subtitles, ampersands between authors, curly versus
 * straight apostrophes, en dashes in page ranges. Leaving any of it in place
 * means "Kringelbach Berridge" fails to find "Kringelbach & Berridge" and
 * "beyond concepts unicepts" fails to find "Beyond Concepts: Unicepts, ...".
 *
 * Apostrophes are deleted rather than spaced, so "Tyler's" folds to "tylers"
 * and both "tylers" and "tyler" still match it. "&" becomes "and" so either
 * spelling converges. Everything else becomes a space.
 */
export function fold(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')      // combining marks: Salmón -> salmon
    .replace(/[\u2018\u2019\u02bc']/g, '') // apostrophes vanish: Tyler's -> tylers
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Does `hay` match `query`? Every whitespace-separated token in the query must
 * appear somewhere in the haystack, in any order.
 *
 * Substring-matching the whole query is too brittle for this data: it makes
 * word order significant and breaks on any punctuation sitting between two
 * words the reader typed adjacently.
 */
export function matchesQuery(hay, query) {
  const tokens = fold(query).split(' ').filter(Boolean);
  if (!tokens.length) return true;
  const h = fold(hay);
  return tokens.every(tok => h.includes(tok));
}
