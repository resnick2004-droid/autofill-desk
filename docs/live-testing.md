# Live testing runbook (real portal, dev build)

For agents verifying a change end to end on the owner's real school portal. Get the owner's OK before
driving their browser, use **Review First** only, and touch only the item they name.

## 1. Restart the app on the current code

```bash
ps -axo pid,lstart,command | grep "MacOS/Electron \." | grep -v grep   # stale instance? note start time
kill -TERM <electron pid> <electron-vite pid>                           # tray instances survive ⌘Q
npm run dev >> /path/to/scratch/dev-app.log 2>&1                        # run in the background
```

Confirm the new Electron start time is **after** your last edit to `apps/desktop/electron/`.

## 2. Drive it through the dev harness (`http://127.0.0.1:17923`, dev builds only)

```bash
curl -s http://127.0.0.1:17923/health                       # mission items: id, selected, mode, status
curl -s -X POST http://127.0.0.1:17923/student/ui -H 'Content-Type: application/json' \
  -d '{"target":"desk","script":"window.autofillApi.runMission().then(()=>\"started\")"}'
```

Useful renderer calls (`script` runs in the desk window):
- `window.autofillApi.runDailySweep()` — scan the portal and rebuild the checklist
- `window.autofillApi.bulkUpdateMissionItems(ids, { selected: false })`
- `window.autofillApi.updateMissionItem(id, { selected: true, completionMode: 'fill-and-review' })`
- `window.autofillApi.runMission()` — returns immediately; watch the log

`POST /student/screenshot` captures the app. **Never call `/student/reset`** — it wipes real state.

## 3. Watch the run

Filter the app log for `[Grounding]`, `[Mission]`, `[Autopilot]`, errors and `429`. New deliverables land
in `~/Documents/AutoFill Deliverables/<course> - <title>/` (`.pptx`, `.docx`, script `.md`, and
`.blueprint.json`, which the Refine box uses).

## 4. Check what grounding actually saved

`~/Library/Application Support/@copilot/desktop/course-context.json` holds cached course material per
course. Inspect excerpts, not just lengths: viewer toolbars, glyph noise and repeated footers have all
masqueraded as "readings" before. Back the file up before editing it, and only edit with the app
stopped (it rewrites the file from memory).

## 5. Read-only browser probes

To see how a real page is built, open it in a **new background tab** via AppleScript, run a read-only
script, and close the tab. Never click submit-type controls in a probe. Generate probe scripts from the
app's own builders where possible so you test the exact code that ships.

## 6. Real-page corpus (private, offline replay)

Mock portals are not evidence. To test against real page structure without touching the portal,
capture pages read-only and replay them offline:

```bash
node apps/desktop/scripts/page-corpus/capture.mjs --items pm_12_1,pm_12_2   # checklist item ids
node apps/desktop/scripts/page-corpus/capture.mjs --url https://… --name some-page
npm run corpus:replay [-- <name filter>]
```

- Capture opens each page in a background Chrome tab, serializes it (open shadow roots as declarative
  shadow DOM, same-origin iframes, live checkbox/value state), and closes the tab. No clicks, no typing.
- Pages are saved to `~/Library/Application Support/@copilot/desktop/page-corpus/`. They contain the
  student's personal data: **never copy them into the repo, a fixture, a log or a chat.** Turn what
  you learn into a synthetic regression case instead.
- Replay loads each page with scripts stripped and all network blocked, runs the app's own extractor
  and page-intent logic, and prints fields, to-do entries and the detected intent.

## 7. Report

Compare the new deliverable with the previous ones: real course material used (which docs, how many
characters), citation accuracy (no invented publishers/years), the case drawn from course material,
no fabricated statistics, layout variety. Classify remaining problems by bucket (A–D, see AGENTS.md).
