// Shell: routing, the sync indicator, keyboard, and the two banners that have
// to interrupt (restore-from-cache and conflict).

import { h, mount, clear, isTyping } from './dom.js';
import {
  state, settings, load, save, subscribe, installGuards, resolveRestore, startEmpty,
} from './store.js';
import { renderQueue, queueKeys } from './views/queue.js';
import { renderLog } from './views/log.js';
import { renderTriage, triageKeys } from './views/triage.js';
import { renderBackfill, backfillKeys } from './views/backfill.js';
import { renderPool } from './views/pool.js';
import { renderEvaluate } from './views/evaluate.js';
import { renderSubjects, renderSubjectDetail } from './views/subjects.js';
import { renderProjects, renderProjectDetail } from './views/projects.js';
import { renderVerdicts } from './views/verdicts.js';
import { renderCompare, compareKeys } from './views/compare.js';
import { renderCourses, renderCourseDetail } from './views/courses.js';
import { renderDetail } from './views/detail.js';
import { renderSettings } from './views/settings.js';
import { quickLog, newTextDialog, conflictDialog, helpDialog } from './views/dialogs.js';

const view = document.getElementById('view');
const statusEl = document.getElementById('sync-status');
const bannerEl = document.getElementById('banner');
const navEl = document.getElementById('nav');

const ctx = {
  go: (hash) => { location.hash = hash; },
  rerender: () => schedule(true),
  quickLog: () => quickLog(ctx),
  newText: () => newTextDialog(ctx),
  toast,
};

// ── routing ─────────────────────────────────────────────────────────

function route() {
  const raw = (location.hash || '#/queue').replace(/^#\/?/, '');
  const [name, ...rest] = raw.split('/');
  return { name: name || 'queue', arg: rest.length ? decodeURIComponent(rest.join('/')) : null };
}

let scheduled = false;
// Views keep state of their own that the store knows nothing about — which
// rows are ticked in the queue, where the backfill cursor is, which scope the
// evaluate view is on. Those call ctx.rerender() explicitly, and it has to
// rebuild the view even though neither the document nor the route moved.
let forceView = false;

/**
 * WHEN a rebuild runs matters as much as whether it does.
 *
 * Text fields commit on `change`, and `change` fires while focus is still
 * leaving the field — before the click that moved it has landed, before Tab
 * has reached the next field. A rebuild run straight away (it used to be a
 * microtask) replaced the button or field being moved to underneath the
 * gesture: the click never fired, Tab landed on <body>, and whatever was typed
 * next went nowhere. Every first click after an edit was lost.
 *
 * So the rebuild waits. It runs as a task rather than a microtask, which is
 * after focus has settled on its new target, and while a pointer is down it
 * waits for the pointer to come up and the click to dispatch first. Then
 * captureFocus() sees where the user actually went and puts them back there.
 *
 * Still not requestAnimationFrame: rAF can be withheld indefinitely in a
 * background tab, which would leave a tab opened behind another stuck on the
 * loading screen until it was focused. A timer in a background tab is only
 * slowed, never withheld.
 */
let pointerDown = false;
let pointerDownAt = 0;
// A press longer than this is not a click in progress (a drag that never
// reported its end, a pointer released outside the window); render anyway.
const POINTER_GRACE_MS = 1500;

function schedule(force) {
  if (force) forceView = true;
  if (scheduled) return;
  scheduled = true;
  setTimeout(flush, 0);
}

function flush() {
  if (!scheduled) return;
  if (pointerDown && Date.now() - pointerDownAt < POINTER_GRACE_MS) {
    // pointerup re-queues this; the timer is only a backstop for a lost one.
    setTimeout(flush, POINTER_GRACE_MS);
    return;
  }
  scheduled = false;
  render();
}

document.addEventListener('pointerdown', () => { pointerDown = true; pointerDownAt = Date.now(); }, true);
const pointerReleased = () => {
  pointerDown = false;
  // A task, so the click this release completes is dispatched before the
  // rebuild replaces its target.
  if (scheduled) setTimeout(flush, 0);
};
document.addEventListener('pointerup', pointerReleased, true);
document.addEventListener('pointercancel', pointerReleased, true);

let lastRev = -1;
let lastRoute = '';
let lastDoc = null;

function render() {
  const r = route();
  const routeKey = `${r.name}/${r.arg || ''}`;
  const before = captureFocus(routeKey);
  const scrollY = window.scrollY;

  renderNav(r);
  renderStatus();
  renderBanner();

  // A sync-status change is not a document change. Autosave fires on a timer
  // and walks the status from dirty to saving to saved, and rebuilding every
  // field on screen for that was throwing away whatever was half-typed in the
  // box the caret was sitting in. The chrome above always redraws; the view
  // below only when the document or the route actually moved.
  const unchanged = !forceView
    && state.doc
    && state.doc === lastDoc
    && state.rev === lastRev
    && routeKey === lastRoute;
  if (unchanged) {
    restoreFocus(before);
    maybeOpenConflict();
    return;
  }
  forceView = false;
  const arrived = routeKey !== lastRoute;
  lastDoc = state.doc;
  lastRev = state.rev;
  lastRoute = routeKey;

  if (!state.doc) {
    renderWelcome(r);
  } else {
    try {
      if (r.name === 'log') renderLog(view, ctx);
      else if (r.name === 'triage') renderTriage(view, ctx);
      else if (r.name === 'backfill') renderBackfill(view, ctx);
      else if (r.name === 'pool') renderPool(view, ctx);
      else if (r.name === 'evaluate') renderEvaluate(view, ctx);
      else if (r.name === 'subjects') renderSubjects(view, ctx);
      else if (r.name === 'subject' && r.arg) renderSubjectDetail(view, ctx, r.arg);
      else if (r.name === 'verdicts') renderVerdicts(view, ctx, { arrived });
      else if (r.name === 'compare') renderCompare(view, ctx, r.arg);
      else if (r.name === 'projects') renderProjects(view, ctx);
      else if (r.name === 'project' && r.arg) renderProjectDetail(view, ctx, r.arg);
      else if (r.name === 'courses') renderCourses(view, ctx);
      else if (r.name === 'course' && r.arg) renderCourseDetail(view, ctx, r.arg);
      else if (r.name === 'text' && r.arg) renderDetail(view, ctx, r.arg);
      else if (r.name === 'settings') renderSettings(view, ctx);
      else renderQueue(view, ctx);
    } catch (err) {
      console.error(err);
      mount(view, h('div.empty',
        h('p', 'Something went wrong rendering this view.'),
        h('pre.dump', String(err && err.stack || err)),
        h('a.button', { href: '#/queue' }, 'Back to the queue')));
    }
  }

  restoreFocus(before);
  if (r.name === 'text' || r.name === 'triage' || r.name === 'subject' || r.name === 'project' || r.name === 'course') window.scrollTo(0, scrollY);
  maybeOpenConflict();
}

/** Re-rendering a whole view on each edit would otherwise eject the caret. */
function captureFocus(routeKey) {
  const a = document.activeElement;
  if (!a || a === document.body || a === view) return null;
  let o;
  if (a.id) {
    o = { id: a.id, tag: a.tagName };
  } else if (view.contains(a) && routeKey === lastRoute) {
    // A field or button without an id is found again by its position in the
    // view. A rebuild on the route the view was built for renders the same
    // structure, so the path lands on the same element; the tag and label are
    // checked in case something above it came or went. On another route the
    // path means nothing.
    o = { path: pathOf(a), tag: a.tagName, sig: sigOf(a) };
  } else {
    return null;
  }
  if (typeof a.selectionStart === 'number') { o.start = a.selectionStart; o.end = a.selectionEnd; }
  // Text fields commit on `change`, which fires at blur. So anything typed
  // since the field was focused exists only in the DOM, and a rebuild from the
  // stored document silently reverts it. Carry it across — but only into a
  // field found by id, on the route it was typed on: anywhere else the text
  // would sit where its next change event commits it to the wrong record.
  if (o.id && routeKey === lastRoute && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'checkbox' && a.type !== 'radio') {
    o.value = a.value;
  }
  return o;
}

/** What tells two otherwise identical elements apart: type, label, wording. */
function sigOf(el) {
  return [el.type || '', el.getAttribute('aria-label') || '', el.placeholder || '',
    el.matches('input, textarea, select') ? '' : (el.textContent || '').trim().slice(0, 60)].join('|');
}

/** Child indices from the view down to `el`. */
function pathOf(el) {
  const path = [];
  for (let n = el; n && n !== view; n = n.parentElement) {
    path.unshift(Array.prototype.indexOf.call(n.parentElement.children, n));
  }
  return path;
}

function atPath(path) {
  let n = view;
  for (const i of path) {
    n = n && n.children[i];
    if (!n) return null;
  }
  return n;
}

function restoreFocus(o) {
  if (!o) return;
  let el;
  if (o.id) {
    el = document.getElementById(o.id);
  } else {
    el = atPath(o.path);
    if (el && sigOf(el) !== o.sig) return;
  }
  if (!el || el.tagName !== o.tag) return;
  const now = document.activeElement;
  // A view that moved focus itself while rendering (Verdicts, to the next
  // box) knows better than where the old focus happened to be.
  if (now && now !== el && now !== document.body && view.contains(now)) return;
  const same = el === now;
  // Only for a field that was rebuilt underneath the caret, and only when the
  // rebuild actually changed what is in it — never overwrite a value the view
  // deliberately recomputed while the user was elsewhere.
  if (o.value != null && !same && el.value !== o.value) {
    el.value = o.value;
  }
  if (same) return;
  el.focus();
  if (o.start != null && typeof el.setSelectionRange === 'function') {
    try { el.setSelectionRange(o.start, o.end); } catch { /* type doesn't support it */ }
  }
}

// ── chrome ──────────────────────────────────────────────────────────

function renderNav(r) {
  const texts = state.doc ? (state.doc.texts || []) : [];
  const triageCount = texts.filter(t => t.status === 'triage').length;
  mount(navEl,
    navLink('#/queue', 'Queue', r.name === 'queue'),
    // Triage empties out and stays empty; keep it out of the way once it has.
    triageCount || r.name === 'triage'
      ? navLink('#/triage', triageCount ? `Triage ${triageCount}` : 'Triage', r.name === 'triage')
      : null,
    navLink('#/compare', 'Compare', r.name === 'compare'),
    navLink('#/log', 'Log', r.name === 'log'),
    navLink('#/verdicts', 'Verdicts', r.name === 'verdicts'),
    navLink('#/backfill', 'Backfill', r.name === 'backfill'),
    navLink('#/subjects', 'Subjects', r.name === 'subjects' || r.name === 'subject'),
    navLink('#/projects', 'Projects', r.name === 'projects' || r.name === 'project'),
    navLink('#/courses', 'Courses', r.name === 'courses' || r.name === 'course'),
    navLink('#/pool', 'Pool', r.name === 'pool'),
    navLink('#/evaluate', 'Evaluate', r.name === 'evaluate'),
    navLink('#/settings', 'Settings', r.name === 'settings'),
  );
}

function navLink(href, label, current) {
  return h('a', { href, class: current ? 'current' : null, 'aria-current': current ? 'page' : null }, label);
}

const STATUS_TEXT = {
  init: () => ['', 'Starting…'],
  loading: () => ['busy', 'Loading…'],
  saving: () => ['busy', 'Saving…'],
  saved: () => ['ok', `Saved · ${state.savedAt ? state.savedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}`],
  clean: () => ['ok', 'Synced'],
  dirty: () => ['warn', 'Unsaved changes'],
  offline: () => ['warn', 'Offline'],
  conflict: () => ['bad', 'Conflict'],
  notoken: () => ['warn', 'No token'],
  error: () => ['bad', 'Sync error'],
};

function renderStatus() {
  const [cls, text] = (STATUS_TEXT[state.status] || STATUS_TEXT.init)();
  mount(statusEl,
    h(`span.dot.${cls || 'idle'}`, { 'aria-hidden': 'true' }),
    h('span.status-text', text),
    state.dirty && state.status !== 'saving'
      ? h('button.small', { onclick: () => save({ message: 'Save from tracker' }) }, 'Save')
      : null,
    state.status === 'conflict'
      ? h('button.small', { onclick: () => conflictDialog(ctx) }, 'Resolve')
      : null,
    state.status === 'notoken'
      ? h('a.small', { href: '#/settings' }, 'Add one')
      : null,
  );
  statusEl.title = state.message || '';
}

function renderBanner() {
  clear(bannerEl);
  const p = state.pendingRestore;
  if (p) {
    const when = p.cachedAt ? new Date(p.cachedAt).toLocaleString() : 'earlier';
    bannerEl.append(h('div.banner',
      h('p',
        h('strong', 'This device has unsaved changes'),
        ` from ${when}${p.remoteChanged ? ', and data.json on GitHub has also changed since then' : ''}.`),
      h('div.actions',
        h('button.primary', { onclick: () => { resolveRestore(true); toast('Restored this device’s version. Save when ready.'); } }, 'Keep my local version'),
        h('button', { onclick: () => { resolveRestore(false); toast('Using the copy from GitHub.'); } }, 'Discard, use GitHub’s copy'),
      )));
    return;
  }
  if (state.message && (state.status === 'error' || state.status === 'offline')) {
    bannerEl.append(h('div.banner.warn', h('p', state.message),
      h('div.actions', h('button', { onclick: () => load() }, 'Try again'))));
  }
}

let conflictOpen = false;
// dialogs.js fires this on teardown; the native `close` event is not dependable.
document.addEventListener('modal-closed', () => { conflictOpen = false; });

function maybeOpenConflict() {
  if (state.status === 'conflict' && !conflictOpen && !document.querySelector('dialog.modal[open]')) {
    conflictOpen = true;
    if (!conflictDialog(ctx)) conflictOpen = false;
  }
}

function renderWelcome(r) {
  if (r.name === 'settings') { renderSettings(view, ctx); return; }
  mount(view,
    h('div.welcome',
      h('h1', 'Reading & study tracker'),
      state.status === 'loading'
        ? h('p', 'Loading data.json from GitHub…')
        : [
          h('p', 'This page is a shell. Everything in it lives in a private repository and is fetched at runtime, so there is nothing here until you supply a token.'),
          h('div.actions',
            h('a.button.primary', { href: '#/settings' }, 'Add a token'),
            h('button', { onclick: () => startEmpty() }, 'Start an empty file')),
          state.message ? h('p.notice.warn', state.message) : null,
        ],
    ));
}

// ── toast ───────────────────────────────────────────────────────────

let toastTimer = null;
function toast(text) {
  let el = document.getElementById('toast');
  if (!el) { el = h('div#toast', { role: 'status' }); document.body.append(el); }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

// ── keyboard (spec §8: keyboard-friendly) ───────────────────────────

let pendingG = false;
function keys(e) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    save({ message: 'Save from tracker' });
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('dialog.modal[open]')) return;

  if (isTyping()) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }

  if (pendingG) {
    pendingG = false;
    const map = { q: '#/queue', t: '#/triage', s: '#/settings', b: '#/backfill', p: '#/pool', e: '#/evaluate', u: '#/subjects', l: '#/log', r: '#/projects', v: '#/verdicts', c: '#/courses' };
    if (map[e.key]) { e.preventDefault(); location.hash = map[e.key]; }
    return;
  }

  // The active view gets first refusal on a key, so Backfill can bind 1-5/s/u
  // without those becoming global shortcuts everywhere else.
  if (route().name === 'backfill' && backfillKeys(e, ctx)) return;
  if (route().name === 'queue' && queueKeys(e, ctx)) return;
  if (route().name === 'compare' && compareKeys(e, ctx)) return;
  if (route().name === 'triage' && triageKeys(e)) return;

  switch (e.key) {
    case 'g': pendingG = true; setTimeout(() => { pendingG = false; }, 900); break;
    case '/': {
      const q = document.getElementById('q');
      if (q) { e.preventDefault(); q.focus(); q.select(); }
      break;
    }
    // Both write into the document, so with none loaded (the welcome screen,
    // a load still in flight) there is nothing for their Add to write into.
    case 'n': if (state.doc) { e.preventDefault(); ctx.newText(); } break;
    case 'l': if (state.doc) { e.preventDefault(); ctx.quickLog(); } break;
    case '?': e.preventDefault(); helpDialog(); break;
    case 'j': case 'k': {
      const rows = [...document.querySelectorAll('.row-main')];
      if (!rows.length) return;
      e.preventDefault();
      const i = rows.indexOf(document.activeElement);
      const next = e.key === 'j'
        ? Math.min(rows.length - 1, i < 0 ? 0 : i + 1)
        : Math.max(0, i < 0 ? 0 : i - 1);
      rows[next].focus();
      rows[next].scrollIntoView({ block: 'nearest' });
      break;
    }
    default: break;
  }
}

// ── boot ────────────────────────────────────────────────────────────

// Tells the boot guard in index.html that the module graph loaded and ran.
window.__trackerBooted = true;

subscribe(() => schedule());
window.addEventListener('hashchange', () => schedule(true));
document.addEventListener('keydown', keys);
installGuards();
render();
load();

// Surface anything that would otherwise die silently in the console.
window.addEventListener('error', e => console.error('[tracker]', e.error || e.message));
window.addEventListener('unhandledrejection', e => console.error('[tracker] unhandled', e.reason));
