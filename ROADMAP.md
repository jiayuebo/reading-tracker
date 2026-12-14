# Roadmap

Design proposals from the December 2026 review, with what was decided about each.
Numbers match the original list. Nothing below is built unless it says so.

## Done

- **19. Smaller data file.** Text rows are saved without null, empty-string,
  empty-list or all-empty fields, and filled back out to the full shape when a
  document is loaded (`compactText` / `hydrateText` in `js/model.js`). The local
  copy in `localStorage` is compacted the same way. The first save after this
  rewrites the whole file once; after that, saves are diffs of the edit.
- **23. Security headers.** `index.html` has a Content Security Policy (scripts
  and styles from this site only; connections only to GitHub's API, Crossref and
  OpenLibrary) and a `no-referrer` policy. The boot guard moved from an inline
  script to `js/boot.js` so the policy can forbid inline scripts.

## Approved

### Compare and Pool

- **6. Compare queued texts on "which would you rather read next?"** This replaces
  ranking read texts on "which would you more regret never having read?" The
  problem it answers is that very different texts are hard to rank against each
  other. Design questions:
  - **Pair similar texts.** Today a text with no answers yet is paired with a
    random neighbour, so early rounds match up texts with nothing in common.
    Pairing within a project, subject, author or container first, and only
    later across them, may matter more than which question is asked.
  - **What the ranking feeds.** It could order the queue directly (a sort
    option), or act as one input to priority beside the predicted scores.
  - **What happens to the audit.** Comparisons of read texts were the check on
    the predicted scores. If Compare moves to the queue, either keep a read-text
    mode for that, or let proposal 5 (predicted against marked) take over that
    job.
  - **Changes over time.** "Which next" answers depend on where your work is,
    so old answers should count for less, or expire, the way relative value
    does.
- **11. Derive the Pool.** Build it from rules (for example, marked good, linked to
  a project, or confirmed from a syllabus), with manual additions and removals on
  top, instead of picking every member by hand. Good marks alone are not enough:
  they mark excellent philosophy, and texts that matter as background, such as
  textbooks, go unmarked, so those need adding by hand or by another rule. If Compare moves to the queue
  (6), the Pool keeps its other use: the read texts given to an evaluation as
  context.

### Queue and capture

- **8. Queue.**
  - Group by what is due: course readings with dates, then project-linked texts,
    then the rest.
  - Show staleness, for example added long ago and never started.
  - Filter by project and subject.
  - An occasional "surprise me" pick from the upper part of the queue, against
    reading only within existing interests.
- **14. Backfill unattended.** For rows with a DOI, fetch page counts and years
  wherever the DOI gives an exact match. Then show one list of proposed changes to
  accept or reject, instead of a row-by-row sweep.

### Finishing and the record

- **9. Approximate dates.** Let a finish date be a month, a term or a year as well
  as a day, so the Log can count undated texts honestly. Backfill can then walk
  through them. This needs a date format decision (for example `2025`, `2025-03`,
  or a term label) and a rule for where an approximate date sorts and charts.
- **10. Verdicts at finish time.** Ask for one line in the finish flow, or next to
  the good/bad mark, rather than relying on a separate sweep. The Verdicts view
  stays for catching up.

### Checking the scores

- **5. Predicted against marked, by order.** Only the order of the predicted
  scores matters for prioritizing, and neither side has a shared absolute scale,
  so the check is ordinal: on a finished text, show where its predicted value
  fell among all predicted values (a percentile) rather than the raw number, for
  the reader to judge. Not a statistical test of good against unmarked: "good"
  marks excellent philosophy, and unmarked covers everything from a dull paper to
  a solid textbook, so that comparison would say little about value. Where marks
  are summarised at all, compare texts of the same kind (articles with articles,
  books with books) and leave textbooks and coursework out.

### Text detail

- **7 and 15. Show what is filled; add the rest from a menu.** Sections and
  fields with no value are hidden behind an "Add…" menu instead of always shown.
  This covers latent scores, estimated hours, familiarity, notes link, Zotero
  key and prerequisites, which are rarely filled, without removing them.

### Subjects

- **12. Keep Subjects current.** Either a light review prompt each term (goal
  still right? mastery changed?), or merge Subjects into Projects as "learning
  projects", which already have questions and linked texts. To decide between
  them.

### Sync and history

- **20. Merge instead of conflict when edits don't overlap.** The version a save
  started from is known (its sha), so a three-way merge per row and field is
  possible: two devices that changed different texts or fields merge cleanly,
  and only edits to the same field still go to the conflict screen. This needs
  careful tests; a wrong merge loses data silently.
- **21. History of a text.** Every save is a commit in the data repository, so a
  panel on a text's page could list its past values from the commit history,
  fetched on demand.
- **22. Installable and offline (PWA).** A web app manifest and a service worker,
  so the page installs on a phone and opens without a connection. The service
  worker must cache only the app's own files and never the data or token. The
  Content Security Policy then needs `manifest-src 'self'` and
  `worker-src 'self'`.

### Engineering

- **24. Checks on every push.** A GitHub Actions workflow that runs
  `node --test tests/` with no packages. Optionally, JSDoc type annotations
  checked by `tsc --checkJs` in CI only, so the page still has no build step.

## Needs planning

- **16. Zotero.** Wanted, but large enough to plan first. Today `zotero_key` is
  only stored and edited on a text's page; nothing reads it. Questions:
  - **Source.** A BibTeX or CSL-JSON export (works offline, but goes stale), or
    Zotero's web API (live, but needs a second key in the page and another host
    in the security policy).
  - **Matching.** Match by DOI and ISBN first, then title and author with
    review, and store the item key on the row.
  - **Use.** `zotero://select/library/items/<key>` links on each text; filling
    missing metadata from Zotero; perhaps adding queued texts to a collection.
  - **Direction.** Zotero to the tracker only, or both ways.

## Under discussion

- **3. A middle mark.** Leaving a text unmarked already means "fine". The open
  question is whether "bad" is used enough to anchor the low end of the scoring
  scale.
- **4. Cheaper scoring.** An API key costs extra. A local script could run
  Claude Code in non-interactive mode (`claude -p`), which uses the existing
  subscription, to score new or stale rows and commit the result.

## Lower priority

- **18. Faster adding.** A bookmarklet or a phone share target that adds the page
  you are on; PhilPapers as a lookup source if its terms and CORS allow. Worth
  doing, but it is a project outside the tracker itself, so it comes after the
  rest.

## Decided against

- **1. A short "next up" list with a limit on reading at once**, and **2. a
  regular pruning review.** A long queue is intended; it is not a backlog to
  clear.
- **13. Cleaning up legacy course records.** Not a problem in practice.
- **17. Anki links.** Card-making from a text is not frequent enough to be worth
  it, and Anki's own tags already record which deck a text went to.
