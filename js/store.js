// Application state, local mirror, and the sync state machine (spec §2).

import { getFile, putFile, GitHubError } from './github.js';
import { emptyDoc, validateDoc, compactDoc, hydrateDoc } from './model.js';

const LS = {
  token: 'rt.token',
  tokenSetAt: 'rt.tokenSetAt',
  owner: 'rt.owner',
  repo: 'rt.repo',
  cache: 'rt.cache',
  prefs: 'rt.prefs',
};

const DEFAULTS = { owner: 'jiayuebo', repo: 'reading-data', path: 'data.json' };
const AUTOSAVE_MS = 15000;

const DEFAULT_PREFS = {
  w: 0.7,          // spec §4: weight on absolute value
  alpha: 0.7,      // spec §4: small-item correction
  sort: 'smart',
  group: true,       // nest chapters under their book by default
  lookup: true,      // DOI/ISBN/title metadata lookup (Settings can switch it off)
  filters: { q: '', project: '', type: '', familiarity: '', status: 'active' },
};

function lsGet(k, fallback = null) {
  try {
    const v = localStorage.getItem(k);
    return v == null ? fallback : v;
  } catch { return fallback; }
}
function lsSet(k, v) {
  try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode / quota */ }
}
function lsJSON(k, fallback) {
  const raw = lsGet(k);
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

// ── state ───────────────────────────────────────────────────────────

export const state = {
  doc: null,
  /**
   * Bumped whenever anything the view is built from changes — the document
   * or the preferences — and never for a sync-status change. The view is rebuilt from this, so a background autosave flipping
   * "dirty" to "saving" to "saved" no longer tears down and rebuilds every
   * field on screen, which is what was discarding text mid-typing.
   */
  rev: 0,
  sha: null,            // remote blob sha this doc is based on
  dirty: false,
  status: 'init',       // init|notoken|loading|clean|dirty|saving|saved|offline|conflict|error
  message: '',
  savedAt: null,
  loadedFrom: null,     // 'github' | 'cache' | 'import' | 'new'
  conflict: null,       // { remoteText, remoteSha, localText, detail }
  pendingRestore: null, // { cachedAt, sha, remoteChanged, doc }
  error: null,
  prefs: loadPrefs(),
};

/**
 * Saved preferences over the defaults, one level deeper for `filters`. A flat
 * spread let a saved `filters` object replace the default one wholesale, so a
 * filter added to the defaults later never reached a device that had saved
 * any filter before — its key was simply absent.
 */
function loadPrefs() {
  const saved = lsJSON(LS.prefs, {}) || {};
  return {
    ...DEFAULT_PREFS,
    ...saved,
    filters: { ...DEFAULT_PREFS.filters, ...(saved.filters || {}) },
  };
}

const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of [...listeners]) fn(state); }

const replacedListeners = new Set();

/**
 * Run `fn` whenever the document is swapped for a different one — a load, an
 * import, a restore, taking GitHub's side of a conflict, a repo switch.
 *
 * For views that keep state of their own about the document: Compare's undo
 * list, a pasted evaluation awaiting Apply, Backfill's undo stack. That state
 * describes the document it was built against. Kept across a replacement, an
 * undo could delete a different comparison that happens to share an id (they
 * are numbered c1, c2, … on every device), or a stale parse could merge scores
 * onto rows read from the previous copy.
 */
export function onDocReplaced(fn) { replacedListeners.add(fn); return () => replacedListeners.delete(fn); }

function setDoc(doc) {
  // Every document enters here — from GitHub, the cache, an import, a restore —
  // and data.json leaves empty fields out, so this is where rows are filled out.
  state.doc = hydrateDoc(doc);
  for (const fn of [...replacedListeners]) {
    try { fn(); } catch (e) { console.error('[tracker] reset after document replaced', e); }
  }
}

// ── settings ────────────────────────────────────────────────────────

export const settings = {
  get token() { return lsGet(LS.token, ''); },
  set token(v) {
    lsSet(LS.token, v || null);
    if (v) lsSet(LS.tokenSetAt, new Date().toISOString());
    else lsSet(LS.tokenSetAt, null);
  },
  get tokenSetAt() { return lsGet(LS.tokenSetAt, null); },
  get owner() { return lsGet(LS.owner, DEFAULTS.owner); },
  set owner(v) { lsSet(LS.owner, v || null); },
  get repo() { return lsGet(LS.repo, DEFAULTS.repo); },
  set repo(v) { lsSet(LS.repo, v || null); },
  get path() { return DEFAULTS.path; },
  get hasToken() { return !!this.token; },
};

export function savePrefs(patch) {
  Object.assign(state.prefs, patch);
  lsSet(LS.prefs, JSON.stringify(state.prefs));
  // Sort, filters and the weight sliders all change what the view shows, so
  // this counts as a change the view is built from — unlike a save status.
  state.rev++;
  emit();
}

// ── serialization ───────────────────────────────────────────────────

/**
 * Two-space indent with non-ASCII left unescaped, and text rows without their
 * empty fields (compactText). A file saved before compaction was introduced
 * is rewritten once, on its next save; after that a save is a diff of the
 * actual edit.
 */
export function serialize(doc = state.doc) {
  return JSON.stringify(compactDoc(doc), null, 2);
}

// ── local cache ─────────────────────────────────────────────────────

let cacheTimer = null;
const CACHE_DEBOUNCE_MS = 400;

function writeCache() {
  clearTimeout(cacheTimer);
  cacheTimer = null;
  if (!state.doc) return;
  // While the restore offer is open, the cache holds the only copy of this
  // device's unsaved edits — the document in memory is GitHub's. Writing it now
  // would overwrite those edits before the reader has chosen, and a reload or a
  // closed tab would then lose them without the question ever being answered.
  // resolveRestore() writes the cache once the choice is made.
  if (state.pendingRestore) return;
  try {
    localStorage.setItem(LS.cache, JSON.stringify({
      doc: compactDoc(state.doc),
      sha: state.sha,
      dirty: state.dirty,
      savedAt: state.savedAt,
      cachedAt: new Date().toISOString(),
    }));
  } catch (e) {
    // Under 1 MB fits comfortably in a 5 MB quota; if it ever does not, say so
    // rather than letting the mirror silently stop working.
    state.message = 'Local backup failed (storage full). Your edits exist only in this tab until you save.';
    console.warn('cache write failed', e);
  }
}

/**
 * The local mirror after an edit, batched.
 *
 * Every edit used to serialize the whole document — several hundred KB — and
 * write it to localStorage synchronously, on the main thread, before the view
 * could redraw. A burst of edits (a run of good/bad marks down the read list,
 * a bulk action, a paste-back) now costs one write at the end of it.
 *
 * What the batching risks is the last fraction of a second of edits if the
 * browser dies outright. A reload, a closed tab, or switching away all flush
 * first (installGuards), and every sync transition still writes at once.
 */
function scheduleCacheWrite() {
  if (cacheTimer) return;
  cacheTimer = setTimeout(writeCache, CACHE_DEBOUNCE_MS);
}

/** Write any batched edit to the local mirror now. */
export function flushCache() {
  if (cacheTimer) writeCache();
}

function readCache() { return lsJSON(LS.cache, null); }
export function clearCache() {
  clearTimeout(cacheTimer);
  cacheTimer = null;
  lsSet(LS.cache, null);
}

// ── mutation ────────────────────────────────────────────────────────

let autosaveTimer = null;

/**
 * Counts edits to the document. A save notes the count when it serializes and
 * compares on success: if it moved, something was edited while the PUT was in
 * flight, and that edit is not on GitHub yet — so the document stays dirty.
 */
let edits = 0;

/**
 * Changes only when the document's content does: an edit, or a different
 * document object. `state.rev` also moves for prefs, which re-filter views
 * but leave the file as it was, so it cannot key anything derived from the
 * file alone (its serialized size, say).
 */
export function docVersion() {
  return `${edits}`;
}

/**
 * True while a PUT is outstanding. Kept apart from `state.status` because an
 * edit during the save must not be able to clear it: when it could, a second
 * save started alongside the first with the same base sha, and GitHub answered
 * it with a 409 against this device's own write.
 */
let saving = false;

/** A save asked for while another was in flight; run it as soon as that lands. */
let saveQueued = false;

/** Every change to the document goes through here. */
export function mutate(fn) {
  if (!state.doc) return;
  fn(state.doc);
  edits++;
  state.rev++;
  state.dirty = true;
  // Neither a conflict nor an in-flight save is something an edit resolves, so
  // the indicator keeps saying so.
  if (state.status !== 'conflict' && state.status !== 'saving') {
    state.status = 'dirty';
    state.message = '';
  }
  scheduleCacheWrite();
  scheduleAutosave();
  emit();
}

function scheduleAutosave(ms = AUTOSAVE_MS) {
  clearTimeout(autosaveTimer);
  if (!settings.hasToken || state.status === 'conflict') return;
  autosaveTimer = setTimeout(() => { save({ auto: true }); }, ms);
}

/** Failures worth trying again on their own: the network and GitHub's 5xx. */
function transient(e) {
  return e && (e.kind === 'network' || e.kind === 'server');
}

const RETRY_MS = 30000;

export function cancelAutosave() { clearTimeout(autosaveTimer); }

// ── load ────────────────────────────────────────────────────────────

export async function load({ force = false } = {}) {
  // An edit still waiting in the batch would otherwise be missing from the
  // cache read below, and lost when that copy replaces the one in memory.
  flushCache();
  const cache = readCache();

  if (!settings.hasToken) {
    if (cache && cache.doc) {
      setDoc(cache.doc);
      state.rev++;
      state.sha = cache.sha;
      state.dirty = !!cache.dirty;
      state.loadedFrom = 'cache';
    }
    state.status = 'notoken';
    state.message = 'No token set. Add one in Settings to sync with GitHub.';
    emit();
    return;
  }

  state.status = 'loading';
  state.message = 'Loading from GitHub…';
  state.error = null;
  emit();

  let remote;
  try {
    remote = await getFile({
      owner: settings.owner, repo: settings.repo, path: settings.path, token: settings.token,
    });
  } catch (e) {
    // Offline or unreachable: fall back to the mirror rather than showing nothing.
    if (cache && cache.doc && !force) {
      setDoc(cache.doc);
      state.rev++;
      state.sha = cache.sha;
      state.dirty = !!cache.dirty;
      state.loadedFrom = 'cache';
      state.status = e.kind === 'network' ? 'offline' : 'error';
      state.error = e;
      state.message = `${e.message} Showing this device's cached copy${cache.dirty ? ' with unsaved edits' : ''}.`;
    } else {
      state.status = e.kind === 'network' ? 'offline' : 'error';
      state.error = e;
      state.message = e.message;
    }
    emit();
    return;
  }

  let remoteDoc;
  try {
    remoteDoc = JSON.parse(remote.text);
  } catch (e) {
    state.status = 'error';
    state.message = 'data.json on GitHub is not valid JSON. Refusing to load it.';
    state.error = e;
    emit();
    return;
  }

  // Spec §2: if the cached copy is newer than the remote, offer to restore.
  // Never decide this silently in either direction.
  //
  // A forced load is an explicit "use GitHub's copy" (Reload, Clear cache), so
  // it withdraws any offer still open; otherwise the cache would stay frozen
  // behind it.
  if (force) state.pendingRestore = null;
  if (!force && cache && cache.doc && cache.dirty) {
    state.pendingRestore = {
      cachedAt: cache.cachedAt,
      doc: cache.doc,
      sha: cache.sha,
      remoteChanged: cache.sha !== remote.sha,
    };
  }

  setDoc(remoteDoc);

  state.rev++;
  state.sha = remote.sha;
  state.dirty = false;
  state.loadedFrom = 'github';
  state.status = 'clean';
  state.savedAt = null;
  state.message = '';
  writeCache(); // a no-op while a restore offer is open; see writeCache
  emit();
}

/** Resolve the load-time restore offer. */
export function resolveRestore(keepLocal) {
  const p = state.pendingRestore;
  state.pendingRestore = null;
  if (p && keepLocal) {
    setDoc(p.doc);
    state.rev++;
    state.dirty = true;
    state.status = 'dirty';
    state.loadedFrom = 'cache';
    // sha stays at the *remote* sha we just fetched, so the next save is a
    // clean fast-forward if nothing else changed, and a 409 if it did.
    writeCache();
  } else {
    writeCache();
  }
  emit();
}

// ── save ────────────────────────────────────────────────────────────

export async function save({ auto = false, message } = {}) {
  if (!state.doc) return false;
  if (!settings.hasToken) {
    state.status = 'notoken';
    state.message = 'No token set — cannot save to GitHub. Export the file instead.';
    emit();
    return false;
  }
  if (state.status === 'conflict') return false;
  if (saving) {
    // Not refused outright: an explicit save pressed mid-flight is a request
    // to get the latest edits up, and it is honoured once the base sha is
    // known. An autosave needs no queueing — the success path reschedules one.
    if (!auto) saveQueued = true;
    return false;
  }
  // Nothing to write. Cmd-S on a clean document should not mint an empty commit.
  if (!state.dirty) return true;

  clearTimeout(autosaveTimer);
  saving = true;
  saveQueued = false;
  state.status = 'saving';
  state.message = auto ? 'Autosaving…' : 'Saving…';
  emit();

  state.doc.updated = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const text = serialize(state.doc);
  const editsAtStart = edits;
  // The document this save belongs to. If it has been replaced by the time the
  // PUT answers — a repo switch, a forgotten token, a forced reload — the
  // answer is about a document no longer on screen, and must not stamp its sha
  // or its status onto the one that is.
  const doc = state.doc;

  try {
    const r = await putFile({
      owner: settings.owner, repo: settings.repo, path: settings.path, token: settings.token,
      text, sha: state.sha, message: message || `Update data.json (${new Date().toLocaleString()})`,
    });
    saving = false;
    if (state.doc !== doc) return false;
    state.sha = r.sha;
    state.savedAt = new Date();
    state.message = '';
    // Anything edited while the PUT was in flight is in memory but not in the
    // commit that just landed. Saying "saved" would clear the unload guard and
    // mark the cache clean, and the edit would be lost on the next reload.
    const later = edits !== editsAtStart;
    state.dirty = later;
    state.status = later ? 'dirty' : 'saved';
    writeCache();
    emit();
    if (later) {
      if (saveQueued) return save({ message });
      scheduleAutosave();
    }
    return true;
  } catch (e) {
    saving = false;
    if (state.doc !== doc) return false;
    if (e.kind === 'conflict') {
      await enterConflict(e);
      return false;
    }
    state.status = e.kind === 'network' ? 'offline' : 'error';
    state.error = e;
    state.message = e.message;
    writeCache(); // the edits are still local and still dirty
    emit();
    // A dropped connection gets its own retry from the `online` event; this
    // covers the cases that event never reports — GitHub down, or a network
    // the browser believes is up — so the edits do not sit unsaved until the
    // next keystroke happens to reschedule an autosave.
    const knownOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (transient(e) && !knownOffline) scheduleAutosave(RETRY_MS);
    return false;
  }
}

/**
 * Spec §2: on 409, refetch, say plainly what happened, and hand the user their
 * pending edits as copyable JSON. No automatic merge — a single-file store has
 * no safe three-way merge, and a wrong one loses rows silently.
 *
 * The local text is taken from memory once the refetch is back, not from what
 * the failed save sent: edits made during that save, or during the refetch,
 * are part of what the reader stands to lose and belong in the dump.
 */
async function enterConflict(err) {
  state.status = 'conflict';
  state.message = 'This file changed on another device.';
  state.error = err;
  let remoteText = null, remoteSha = null;
  try {
    const remote = await getFile({
      owner: settings.owner, repo: settings.repo, path: settings.path, token: settings.token,
    });
    remoteText = remote.text;
    remoteSha = remote.sha;
  } catch { /* leave null; the dump below is the part that matters */ }
  state.conflict = { localText: serialize(state.doc), remoteText, remoteSha, detail: err.detail || err.message };
  writeCache();
  emit();
}

/** Discard local edits and take the version on GitHub. */
export function resolveConflictTakeRemote() {
  const c = state.conflict;
  if (!c || !c.remoteText) return false;
  try {
    setDoc(JSON.parse(c.remoteText));
    state.rev++;
  } catch { return false; }
  state.sha = c.remoteSha;
  state.dirty = false;
  state.conflict = null;
  state.status = 'clean';
  state.message = "Reloaded GitHub's copy. Your previous edits were discarded.";
  writeCache();
  emit();
  return true;
}

/** Keep local edits and overwrite the remote, rebasing onto the newer sha. */
export function resolveConflictForceLocal() {
  const c = state.conflict;
  if (!c) return false;
  if (c.remoteSha) state.sha = c.remoteSha;
  state.conflict = null;
  state.status = 'dirty';
  state.dirty = true;
  state.message = 'Kept this device\'s version. Save again to overwrite GitHub.';
  writeCache();
  emit();
  return true;
}

// ── import / export ─────────────────────────────────────────────────

export function importDoc(obj, { from = 'import' } = {}) {
  const errs = validateDoc(obj);
  if (errs.length) return errs;
  setDoc(obj);
  state.rev++;
  state.dirty = true;
  state.status = 'dirty';
  state.loadedFrom = from;
  state.pendingRestore = null;
  state.message = 'Imported. Nothing has been sent to GitHub yet — press Save when you are ready. Your next edit will autosave it.';
  writeCache();
  emit();
  return [];
}

export function startEmpty() {
  setDoc(emptyDoc());
  state.rev++;
  state.sha = null;
  state.dirty = false;
  state.loadedFrom = 'new';
  state.status = settings.hasToken ? 'clean' : 'notoken';
  emit();
}

// ── switching source, forgetting the device ─────────────────────────

/** Drop the document in memory, and everything tied to where it came from. */
function unload() {
  cancelAutosave();
  saveQueued = false;
  setDoc(null);
  state.rev++;
  state.sha = null;
  state.dirty = false;
  state.conflict = null;
  state.pendingRestore = null;
  state.error = null;
  state.savedAt = null;
  state.loadedFrom = null;
}

/**
 * Point the app at a different data repository.
 *
 * The document in memory, its sha and the local cache all belong to the repo
 * they came from. Keeping them across a change meant the next autosave PUT
 * this repo's data into the other one, quoting a sha from the wrong history;
 * and a dirty cache from the old repo would have been offered for "restore"
 * into the new. So all three go, and the new repo is loaded from scratch.
 * The caller confirms first when there are unsaved edits.
 */
export function switchRepo({ owner, repo }) {
  const o = (owner ?? settings.owner).trim();
  const r = (repo ?? settings.repo).trim();
  if (o === settings.owner && r === settings.repo) return;
  settings.owner = o;
  settings.repo = r;
  unload();
  clearCache();
  emit();
  return load({ force: true });
}

/**
 * Forget the token, and optionally this device's copy of the data.
 *
 * Without `clearData`, the cached document stays readable here — useful on
 * your own machine, and the old behaviour. With it, nothing private is left in
 * this browser profile, which is what forgetting a token on a borrowed or
 * shared machine is for.
 */
export function forgetToken({ clearData = false } = {}) {
  settings.token = '';
  cancelAutosave();
  if (clearData) {
    unload();
    clearCache();
    state.status = 'notoken';
    state.message = 'Token and local copy removed from this device.';
    emit();
    return;
  }
  // Re-enter through load() so the status says "no token" rather than still
  // claiming to be synced. The cached copy stays on screen, still editable;
  // edits are kept on this device until a token is added again.
  load();
}

// ── ambient ─────────────────────────────────────────────────────────

export function installGuards() {
  window.addEventListener('beforeunload', (e) => {
    flushCache();
    if (state.dirty) { e.preventDefault(); e.returnValue = ''; }
  });
  // pagehide is the one a mobile browser reliably fires; visibilitychange
  // catches a tab sent to the background that may be discarded later.
  window.addEventListener('pagehide', flushCache);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushCache();
    });
  }
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
}

/**
 * Back online: do what the offline message promised. Unsaved edits are saved
 * (a 409 there is the ordinary conflict path, not a special case). A clean
 * copy that came from the cache because GitHub was unreachable is replaced by
 * a fresh load, and so is a first load that never got anything at all.
 *
 * A conflict, a save already under way, or a missing token is left alone:
 * reconnecting resolves none of them.
 */
export function onOnline() {
  if (!settings.hasToken) return;
  if (state.status === 'conflict' || saving || state.status === 'loading') return;
  if (!state.doc) { load(); return; }
  if (state.dirty) {
    state.status = 'dirty';
    state.message = '';
    emit();
    save({ auto: true });
    return;
  }
  if (state.loadedFrom === 'cache') { load(); return; }
  if (state.status === 'offline') {
    state.status = 'clean';
    state.message = '';
    emit();
  }
}

/**
 * Only a settled state becomes "offline". A conflict must survive this — when
 * it did not, the reconnect turned it back into "dirty" and the next save went
 * ahead as though nothing had been rejected. A save or load in flight reports
 * its own failure, and an error says more than "offline" would.
 */
export function onOffline() {
  if (!['clean', 'dirty', 'saved'].includes(state.status)) return;
  state.status = 'offline';
  state.message = 'Offline. Edits are kept on this device and will save when you reconnect.';
  emit();
}

export { GitHubError };
