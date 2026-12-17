# Roadmap

Design proposals from the December 2026 review, with what was decided about each.
Numbers match the original list. Nothing below is built unless it says so.

## Done

- **19. Smaller data file.** Text rows are saved without null, empty-string,
  empty-list or all-empty fields, and filled back out to the full shape when a
  document is loaded (`compactText` / `hydrateText` in `js/model.js`). The local
  copy in `localStorage` is compacted the same way. The first save after this
  rewrites the whole file once; after that, saves are diffs of the edit.
- **6. Compare queued texts on "which would you rather read next?"** Compare now
  opens on this question (`#/compare`); the old question about read texts is
  kept as a second mode (`#/compare/regret`) and stays the check on the
  predicted scores until proposal 5 can take that over. As decided:
  - **Pairing similar texts.** A new text is first compared with the nearest
    one sharing its container, a project, a subject or an author; later
    questions increasingly bridge unrelated texts, which the fit needs to put
    groups into one order. Pairs the data already settles (a text and its
    parent, chapters with a reading order, prerequisites) are never asked.
  - **What it feeds.** A queue sort, "Your order, then priority": texts with
    answers first in your order, then the rest by priority. Opt-in for now; to
    become the default once a few sittings show the order is right. Not yet a
    term in priority itself; that waits for real data.
  - **Which texts.** Queued and reading texts, less required course readings
    with an upcoming session (optional and past-due ones take part). A book in
    play stands for its own queued chapters, which the queue already orders.
    At most 30 are ranked at once: those with answers, then never-compared
    texts from the top of the priority order, which decides only who is asked
    about, never the ranking. Ranking within a project, by following the
    queue's filter, can come later if it is wanted.
  - **Changes over time.** An answer's weight halves every 60 days and is gone
    after 240 (`decayWeight` in `js/compare.js`), rather than tied to terms,
    which the data does not record. Answers are still kept in the file; only
    the fit forgets them.
  - **Prerequisites.** Only a direct prerequisite blocks a pair, not a chain.
  - **Relative value.** These answers may later check the predicted relative
    values, after the fact. They are not to go into the Evaluate export, which
    would make that check circular.
- **23. Security headers.** `index.html` has a Content Security Policy (scripts
  and styles from this site only; connections only to GitHub's API, Crossref and
  OpenLibrary) and a `no-referrer` policy. The boot guard moved from an inline
  script to `js/boot.js` so the policy can forbid inline scripts.

## Approved

### Compare and Pool

- **11. Derive the Pool.** Build it from rules (for example, marked good, linked to
  a project, or confirmed from a syllabus), with manual additions and removals on
  top, instead of picking every member by hand. Good marks alone are not enough:
  they mark excellent philosophy, and texts that matter as background, such as
  textbooks, go unmarked, so those need adding by hand or by another rule. Now
  that Compare asks about the queue (6), the Pool keeps its other uses: the read
  texts given to an evaluation as context, and the default set for the regret
  question.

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
  careful tests; a wrong merge loses data silently. Less pressing once proposal
  25 exists, since AI changes then never write the file directly.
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

### Changes from outside the app

- **25. Proposed changes from an AI, reviewed in the app.** A way for an AI (a
  script, Claude Code, another assistant) to suggest changes to the data without
  writing to `data.json` itself. Built in this order:
  1. **An inbox.** Proposals are files in the data repository, for example
     `inbox/2026-12-16-scoring.json`. Each holds small operations (set predicted
     scores on a row, add an open question to a project, link a text to a
     project, mark a text read), each with a reason and its source (a file, a
     paper, a scoring run). An "Incoming" screen lists them to accept or reject,
     one by one or by batch. Accepted operations go through the app's normal
     edit path, so autosave, undo and the local copy behave as for any edit,
     and the inbox file is then removed or marked done. Because proposals sit
     in their own files, they never conflict with an open tab, and nothing
     changes until the reader accepts it, which keeps the rule that mastery is
     asserted by the reader, never inferred.
  2. **A command-line tool** in this repository: a Node script reusing the
     app's own modules (the schema, `validateDoc`, compaction, and the scoring
     paste-back checker), signed in through `gh` rather than the browser's
     token. Commands like `export-for-scoring`, `propose` and, for changes the
     reader trusts, `apply`. Its first use replaces the copy-and-paste scoring
     loop: build the export, run Claude Code non-interactively (`claude -p`, on
     the existing subscription rather than a paid API key), check the reply, and
     file the scores as a proposal. (This absorbs proposal 4.)
  3. **Surveys of the reader's writing.** Read seminar papers, drafts and notes,
     and propose project summaries, open questions and linked texts; texts cited
     in a bibliography as probably read, with approximate dates; and a termly
     review of subjects.
  4. **Optionally, a local MCP server** wrapping the command-line tool, so an
     assistant can call it directly (`list_queue`, `propose_project_update`).

  Risks: text an AI reads (notes with pasted passages, say) may carry
  instructions meant for it, and the inbox is what keeps that from reaching the
  data unreviewed. Too many low-quality proposals make review a chore, so they
  should be grouped by source and run. The inbox format needs a version number
  and a validator of its own.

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

- **3. A record of "paid off".** "good" marks excellent philosophy and an
  unmarked text carries no signal, so nothing records whether a text was worth
  its hours (a solid textbook, say). If that is ever wanted, it would be a
  separate flag, not a change to what "good" means.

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
