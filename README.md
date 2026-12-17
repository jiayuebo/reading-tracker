# reading-tracker

A single-user reading and study tracker. Plain HTML, CSS and ES modules — no build
step, no framework, no dependencies, and no third-party scripts of any kind.

This repository holds only the application shell. All data lives in a separate
private repository and is fetched at runtime through the GitHub Contents API using
a fine-grained token supplied by the user, so the published page contains nothing
personal. A visitor without a token sees a prompt and none of the data.

## What it does

- **Queue, triage, quick-log and text detail.** Texts nest to any depth (book →
  chapter → section), with drag-to-nest, bulk actions and DOI/ISBN/title lookup
  against Crossref and OpenLibrary.
- **Backfill and Verdicts.** Sweeps for filling in missing metadata and writing
  verdicts on finished texts.
- **Evaluate.** Exports a self-contained document to score in a chat, then validates
  and merges the pasted-back scores. No model API key lives in the page.
- **Compare and Pool.** Pairwise questions, ranked by Bradley-Terry. The default
  asks which of two queued texts you would rather read next; those answers fade
  over a few months, pair related texts first, and can order the queue ("Your
  order, then priority"). A second mode asks which of two read texts you would
  more regret never having read, drawn from the Pool, as a check on the
  predicted scores.
- **Subjects, Projects and Courses.** Topics with mastery levels, open questions
  with provenance, and courses with dated sessions and syllabus import.
- **Log.** Finished, abandoned and reread texts by date.
- **Sync.** One JSON file in the private repository, autosaved; edits are mirrored
  in `localStorage` and survive going offline. A save that GitHub rejects because
  the file changed elsewhere is never merged automatically: you choose. Empty
  fields are left out of the file and filled back in when it is loaded.

## Editing

Change a file, commit, done. There is nothing to install and nothing to run.

The logic that writes to the file has tests that need only Node (22 or later), no
packages: `node --test tests/`. They cover sync, deletes, the GitHub transport and
encoding, score paste-back, syllabus import, the comparison ranking and pair choice,
and lookups (against a faked network). They are not part of the page and load
nothing at runtime.

## Token

Create a fine-grained personal access token scoped to the data repository only,
with `Contents: Read and write` and no other permission. Paste it into the app's
settings screen. It is stored in `localStorage` on that device and is never
committed here.

Because the token is in `localStorage`, `index.html` carries a Content Security
Policy: scripts and styles load only from this site, and the page can connect only
to GitHub's API, Crossref and OpenLibrary. A lookup service added later needs its
host added to `connect-src` there. A referrer policy keeps the page's address out
of requests to those services.
