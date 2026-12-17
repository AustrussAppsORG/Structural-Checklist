# Austruss production checklist apps

Single-file HTML tablet apps for the Austruss production bays. They run on
Samsung tablets in Chrome, installed via Add to Home Screen so they're
full-screen with no address bar. No build step, no framework, no bundler: each
app is one self-contained `.html` file with its CSS and JS inline, edited in
place and served as-is.

| File | Bay | Works from |
|---|---|---|
| `frame-checklist.html` | LGS | FRAMECAD detailer report + production drawings |
| `structural-checklist.html` | Structural steel | Cut length sheets + production drawings |
| `operations-board.html` | Structural office | Read-only board of every scheduled structural job |

The structural app is the newer one and is the usual subject of work here. It
was built as a sibling of the LGS app and deliberately shares its design
system, proxy plumbing and gesture code. **Read both files before changing
either.** A fix worth making in one is usually worth porting to the other, but
they are separate files on purpose: don't merge them.

## Hard-won constraints. Do not rediscover these.

These cost real debugging time. Treat them as settled.

- **Smartsheet sends no CORS headers.** The browser can never call
  `api.smartsheet.com` directly. Everything goes through the Cloudflare Worker
  in `smartsheet-proxy-worker.js`, which holds the Smartsheet token as a
  secret. A separate `APP_KEY` guards the Worker, so leaking its URL alone
  doesn't hand out Smartsheet access.
- **The structural app no longer uploads anything to Smartsheet** (Dec 2026):
  re-versioning attachments on every save was slowing the sheet down, so
  counts live in Supabase. Don't bring uploads back. The Worker's `/upload`
  route is still there for the LGS app; if it's ever used, uploads are raw
  bytes with exact `Content-Type`, `Content-Length` and
  `Content-Disposition` headers, never multipart, JSON or base64.
- **Attachment downloads go through the Worker's `/download`**, which resolves
  the pre-signed URL and fetches the bytes in the same request. That URL
  expires in 60 seconds and the client must never see it. Don't send an
  Authorization header when fetching a pre-signed URL; it can break it.
- **Read cell `value`, not `displayValue`** — except contact-list columns
  (Designer), where `displayValue` is the person's name and `value` is their
  email, and multi-picklists (Types of Items, Finishes), where `displayValue`
  holds the comma-joined text and `value` is null.
- **Match Smartsheet columns by title, never by hardcoded column ID.**
- **Supabase does send proper CORS headers**, so counts, session logging and
  issue notes go direct from the browser. Only Smartsheet needs the Worker.
- **Never use localStorage as the source of truth for anything that matters.**
  It holds connection details, the active session, the check picked per job,
  a cache of counts for offline use, and the outbox of unsent writes
  (`ssc_outbox`). Counts are in Supabase.

## Smartsheet specifics (structural app)

- Report: `Structural - Work Orders (Working)`, ID `4428779186245508`, over the
  Work Order sheet `8417646009601924`. Jobs render in the report's own row
  order. Rows marked Complete are hidden.
- The report carries **no Work Order Type column** because it's already
  filtered to Structural server-side. Don't add a client-side type filter to
  the Scheduled list.
- The job screen has two lists, like the Frame Ticker app: **Scheduled** (the
  report above) and **Completed**. The report hides completed rows, so
  Completed reads the Work Order sheet itself, asking for only the job list's
  columns (`JOB_COLUMNS`), and keeps rows where Work Order Type is
  `Structural` (`CONFIG.JOB_TYPE`) and Complete is `Complete`, newest work
  order first. The sheet's primary column is titled `Work Order ID`; the
  report shows it as `Primary`, so on the sheet it's found by its `primary`
  flag and renamed. Each list is cached until Refresh.
- Columns read, by title: Primary, Complete, Project & Zone Number, Designer,
  Scheduled Start Date, Scheduled End Date, Target Delivery Date, Work Record
  URL, Types of Items, Finishes, Total Weight (kg), No. of Structural
  Assemblies, No. of Fabrication Items, No. of Structural Drawings.
- Attachments: everything except names starting with `Cover Page`, `Pack Label`
  or `Mapping`, names containing `Detailer - Report` (weight summaries the bay
  doesn't check off from), and the app's own `IN PROGRESS:` uploads. A name
  matching `CUT[\s_-]*LENGTHS?` or `JOB[\s_-]*INFO[\s_-]*FILE` (structural job
  info files are cut length sheets) opens as a cut list; everything else opens
  as drawings.
  The separator tolerance matters: Smartsheet displays `ZONE A3 - CUT LENGTHS`
  but a downloaded copy arrives as `ZONE_A3_-_CUT_LENGTHS.pdf`.

## Supabase

Project is shared with the LGS app; tables are separate.

| Table | Used by |
|---|---|
| `session_log`, `frame_issues` | LGS app. Leave alone. |
| `ss_session_log`, `ss_issues` | Structural app. DDL in `sql/`. |
| `ss_counts`, `ss_files` (+ `_latest` views) | Structural app and the Operations Board. `sql/ss_counts_and_files.sql`. |

`ss_counts` is append-only, one row per tap: `work_order_id`, `file_name`,
`stage` (`cut` on a cut list, else the drawing check `plates` / `beams` /
`fab`), `item_key` (bare, no check prefix), absolute `count`, `device`. The
latest row per (work order, file, stage, item) is the count;
`ss_counts_latest` gives just those. `ss_files` is what a tablet read from a
file: `kind`, `items` (key, mark, label, qty, page, desc, size, lengthMm,
weightKg; no positions) and the version note `source_id` / `skip_id`. A row is
only added when one of those changes (`recordFile`). Both views are
`security_invoker`, so the tables' RLS applies.

`ss_session_log.drawing_checks` (text, comma-joined check ids touched in the
session) comes from `sql/ss_session_log_drawing_checks.sql`. If that hasn't
been run, `addSessionLogRow` retries the insert without the column, so the
session is still logged.

RLS restricts the anon (publishable) key to select and insert. The publishable
key is hardcoded in the HTML by design; that's what it's for. The Worker's
`APP_KEY` is **not** in the repo and must never be committed: it's entered on
the tablet's Settings screen and lives in localStorage.

localStorage keys are prefixed `ssc_` in the structural app and `fc_` in the
LGS app, so both can be installed on one tablet without collision. The
structural app falls back to reading `fc_` connection details so the key
doesn't have to be typed twice.

## PDF parsing

Uses pdf.js 3.11.174 (loaded from cdnjs) to read the text layer. (pdf-lib was
used to write marked-up copies until Dec 2026; the app no longer loads it.
The test harness still uses it to build a fake old markup.)

- **Always work in viewport coordinates.** `getPageItems` converts every item
  through `page.getViewport().convertToViewportPoint`. The cut length sheets
  are stored with a 90 degree page rotation, so raw `transform[4]/[5]` has x
  and y swapped. Raw coordinates are still kept alongside (they were for
  pdf-lib, which works in unrotated PDF space).
- **Cluster rows with a Y tolerance (4pt), never exact equality.** Cells in one
  row of the Excel-exported cut sheet sit 1 to 2pt apart on different
  baselines. Exact matching splits a single row into two.
- **Columns are anchored by header X position**, and each word is assigned to
  the nearest header to its left. That's what survives `5060 mm` arriving as
  two separate text items.
- Drawing identity is a **strategy list, first match wins**. Add to it; don't
  rewrite the existing entries, each is tuned to a real export:
  1. `strategyStructuralTable` — Austruss structural title block, the
     MARK / QTY / LENGTH (mm) / WEIGHT (kg) table, one data row under the header.
  2. `strategyGirder` — FRAMECAD Structure girder trusses,
     `Quantity Required = 2 Mark as GI903`.
  3. `strategyFramecadDetailer` — FRAMECAD Detailer welded LGS panels: the mark
     sits in the title-block column directly above the `DRAWING NAME` label,
     with the office phone number (`02 4860 1400`) as a fallback anchor.
  4. `strategyTitleBlockBelow` — Austruss LGS title block, where the mark sits
     directly **below** the `DRAWING NAME` label. Covers welded LGS panels and
     girder pages without a `Quantity Required` line. Those girder pages say
     `DOUBLE GIRDER — 2× GI1000`, but each page is one truss of the pair, so
     quantity is 1 per page.
  5. `strategyMarkAs` — FRAMECAD Structure beams and wall panels that say
     `Mark as B101` with no `Quantity Required`; quantity 1 per page.
  The structural MARK cell is shown exactly as printed, including ranges
  (`P102-106`), suffixes (`B9215(RHS)`, `CB15050 (L)`) and section-style marks
  on small fabricated parts (`RHS-150X50X3.0_BP`). These are still drawings
  and are counted like any other.
  A page no strategy identifies still works: it's labelled `Page N` with a
  quantity of 1. A page with **no text layer at all** (scanned or flattened)
  gets the same, plus a hint to tap + when complete; the parser harness
  reports these as expected rather than as failures.
- Nothing is keyed off the filename beyond cut list vs drawings, so a file like
  `Combined Structural.pdf` is handled page by page like any other.

## Counting model

Every cut list mark and every drawing page has a quantity and a count, capped
at that quantity. Done means count equals quantity; anything between shows
amber. Cut list marks with quantity 1 are a single tap; above 1 they get a
compact plus/minus so a part-cut mark reads 2/4. Drawing pages use the larger
counter in the bottom bar under the sheet.

Counts are stored per work order and **per attachment name**, so a new
version of a file keeps its progress.

### Where counts live

In Supabase (`ss_counts`), not in the PDFs. Every tap goes through
`setCount` -> `queueCount` -> the outbox -> `ss_counts`, so a tap made with
no Wi-Fi waits in `ssc_outbox` and is sent on the next flush (every 30s, on
`online`, or by tapping the sync pill in the top bar: Saved / N to sync /
Offline). Opening a job, and going back to its file list, loads everyone's
counts (`loadJobCounts`) with any unsent taps on top, so two tablets on one
job stay in step. Offline, the app shows the last counts this tablet cached.

The first time a tablet opens a job after the move, counts it kept in
localStorage are sent up, but only for files Supabase has nothing on
(`migratedToSupabase` in the job state), so it never overwrites newer work.

### Three drawing checks

Drawings are checked off three times, independently, usually by different
people at different stages: **Plates / Plasma**, **Posts & Beams**, and
**Fabricated** (`CONFIG.DRAWING_CHECKS`, ids `plates`, `beams`, `fab`). Cut
lists have only the one count.

- The operator picks the check with the big toggle on the job (files) screen.
  It's remembered per job per tablet (`ssc_check_<rowId>`), each button shows
  that check's progress across the job's opened drawings, and the counter in
  the bottom bar names the active check.
- Drawing counts sit in the same flat per-file map, keyed `check:itemKey`
  (`checkKey`). Always go through `getCount` / `setCount` / `countKey`, never
  `fileCounts(name)[key]`, or a drawing count lands under no check.
- Counts saved before the checks existed have bare keys and were all
  fabrication counts; `migrateDrawingCounts` moves them under `fab:` on load,
  and does the same to a stored session snapshot so its delta stays right.
- The ids are stored in localStorage keys and in `ss_session_log`. Labels can
  change; ids can't.
- File badges, the job summary and the session's job totals are cut lists plus
  the **active** check. The session delta counts every check (a page ticked
  under Plates and Fabricated is two pieces of work), and only Fabricated adds
  to kg fabricated.
### Sessions

Start Job snapshots the counts (localStorage). **End Session** (it replaced
Save Progress; the buttons only show while a session is running) flushes the
outbox, logs the delta to `ss_session_log` and clears the session. Neither
writes counts: those are already saved on every tap.

### Drawing versions

**Never count against the app's own markup.** Until Dec 2026 Save Progress
uploaded a marked-up copy as a new version of each file (and before that a
separate `IN PROGRESS: <name>.pdf`, still hidden). Those versions are still in
Smartsheet, and parsing one would read its stamps back as text. So opening a
file always goes back to a clean drawing version:

- Those saves came from the Worker token's Smartsheet account (`/users/me`);
  designers upload revisions from their own logins. That's how
  `pickWorkingVersion` tells the two apart in the version history
  (`/sheets/{id}/attachments/{id}/versions`, via the Worker's `/api`
  passthrough).
- Which version a file is counted on, and any newer revision declined, is
  kept in `ss_files` (`source_id`, `skip_id`). For jobs counted before the
  move, the note is read from the old markup's PDF keywords
  (`austruss-ssc-markup ssc-source:<id> [ssc-skip:<id>]`); `cleanOf` follows
  that note as a safety net whenever the history can't be trusted.
- A designer version newer than the one counted on (and not declined) gets a
  NEW REVISION badge in the file list, and opening the file asks: keep
  counting on the version you started, or switch. Counts are keyed by mark,
  so they carry over either way.

## Operations Board

`operations-board.html`, served next to the app
(`.../Structural-Checklist/operations-board.html`), for the office. Read-only:
it writes nothing anywhere. Uses the same Worker URL and App Key (from
localStorage, `ssc_` or `fc_`, or a connect form on a PC that hasn't got
them).

- Jobs: the same schedule report, completed rows left off.
- Per job, four bars: Cut list, Plates / Plasma, Posts & Beams, Fabricated,
  as pieces done / total from `ss_files_latest` + `ss_counts_latest` (each
  count capped at its item's qty), plus target delivery (red when past),
  issues from `ss_issues`, and time of the last count. Status chips: Not
  started, In progress, Fabricated (every drawing piece fabricated).
- Click a job for a table per file: every mark (cut list) or page (drawings)
  with a cell per stage, and the row's files nobody has opened on a tablet yet
  (fetched from Smartsheet on demand). **A file only has totals once a tablet
  has opened it**, so the board says so instead of guessing.
- Refreshes every 2 minutes. Stage ids must match the app's
  (`CONFIG.DRAWING_CHECKS` plus `cut`).

## PDF viewer

One implementation (`createViewer`), two instances: `DV` (drawings) and `CV`
(the cut list's sheet), so pinch, pan, swipe and double-tap can't drift apart.

- **Sharp, not oversampled.** The base canvas is drawn at one canvas pixel
  per screen pixel (`devicePixelRatio`, at least 1.5), capped by area
  (`MAX_RENDER_PIXELS`, 12 million), not the old 2400px side, which was below
  the tablets' own resolution and made every sheet soft.
- **Hi-res pass.** Pinching only CSS-scales the base canvas. When the fingers
  lift, `scheduleHires` redraws exactly what's on screen at full resolution
  into an overlay canvas the size of the viewport (`canvas.hires`), opaque
  white over the page so the stretched base can't halo through. Any move,
  page change or re-fit hides it (`clearHires`) and cancels an unfinished
  render. Memory stays at one screenful however far in you zoom.
- **Nothing round the drawing** (the bay asked, Dec 2026). The sheet fits edge
  to edge on white, no frame or shadow. On the drawing screen the logo strip
  and bottom tabs are hidden (`body.focus-drawing`; the back arrow goes to the
  file list), and the counter, check, state, tags and issue flag sit in one
  bar with the page buttons instead of floating over the sheet.
- Turning the tablet re-fits the open sheet (debounced `resize`).

## Known gaps

- A cut sheet that parses to zero rows falls back to one tick per page. Those
  page ticks do **not** roll up into the job-wide totals. Pinned by a test in
  `test/ui.mjs`; if you fix it, that expectation moves from 3 to 4.
- Counts name a tablet (`device`), not a person: one shared login per bay.
- If whoever owns the Worker's Smartsheet token also uploads drawings from that
  same login, the app will take those uploads for old app saves and skip them
  as working versions. Designers must upload from their own accounts.
- The board's totals only cover files a tablet has opened (see above).

## Testing

Run both before and after any change. They take seconds and they have already
caught real bugs.

```bash
npm install                      # pdfjs-dist@3.11.174, pdf-lib@1.17.1, jsdom
node test/parsers.mjs            # real parsers against every PDF in samples/
node test/parsers.mjs cut        # only filenames containing "cut"
node test/ui.mjs                 # boots the app in jsdom and clicks through it
node test/board.mjs              # boots the Operations Board with stubbed data
```

`test/parsers.mjs` pulls the parser functions straight out of the HTML rather
than reimplementing them, so it can't drift from the app. It splits the inline
script at the `APP STATE` banner comment: everything above is DOM-free logic.
**If you rename that banner, update the marker in the harness.**

`test/ui.mjs` runs the app's real inline JS in jsdom with pdf.js, Smartsheet
and Supabase stubbed, and asserts on wiring the parser tests can't see: element ids,
listeners, rendering, progress arithmetic. It exposes internals via an
`Object.assign(window, {...})` list at the bottom of the file; if you rename an
exported name, update that list too.

**`samples/` is the most valuable thing in this repo.** Every production PDF
that has ever been tested against lives there, including ones that misparse.
Adding a sheet there is how a new layout gets supported without silently
breaking the layouts that already work. Never delete from it.

## Conventions

- One file per app, CSS and JS inline. Don't extract to separate files, don't
  introduce a build step, don't add a framework.
- Comments explain **why**, especially where the code looks odd but is
  deliberate (the pinch anchoring, the Y tolerance, the viewport conversion).
  Keep them when editing nearby code.
- Touch targets are large. `--tap: 56px`, counters are 56 to 64px. This is used
  in a workshop, sometimes with gloves.
- The design system is the Austruss palette already in the `:root` block.
  Orange `#F26B22`, charcoal `#262524`. Don't restyle.
- Commit before any large edit so there's a clean diff to review and revert to.
