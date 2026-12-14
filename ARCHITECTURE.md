# AutoFill Desk & Stealth HUD — Architecture Guide

> Agents: start with [AGENTS.md](AGENTS.md) (product rules, commands, gotchas) and
> [docs/decisions.md](docs/decisions.md) (why). This file is the module map.

> **Pre-Audit Revert Point:** `snapshot/pre-audit-2026-12-09` (commit `66ff8e5`).
> Roll back at any time with: `git checkout snapshot/pre-audit-2026-12-09`

---

## 1. Goals → pipeline → code

Goals, task types and the quality bar: [docs/product/goals.md](docs/product/goals.md). Status per
capability: [docs/product/capabilities.md](docs/product/capabilities.md). The app is one pipeline;
each stage has a scorecard line ([docs/quality/process.md](docs/quality/process.md)). Code by stage
(paths under `apps/desktop/electron/services/autofill/` unless noted):

| Stage | Modules |
|---|---|
| **Find** (sweep → checklist) | `portal-autopilot.ts`, `portal/course/course-discovery.ts`, `portal/course/course-due-list.ts` + `portal/mission/course-due.ts` (what is due from course data, the window, one annotation call, failed-load alerts), `portal/mission/mission-dedup.ts`, `portal/deliver/calendar-export.ts`, `course-map-store.ts`, `campus-memory.ts`, `storage/mission-store.ts` |
| **Perceive & navigate** (read pages, move between them) | `browser/transport.ts` (routing; see *Transports* below) over `browser/transport-applescript.ts` + `browser/transport-owned.ts`, `browser/dom-extractor.ts` + `portal/mission/page-scripts.ts` (scout, scroll sweep, action map, click, step navigation; their in-page code is the page-script package, see *Page scripts* below; `browser/page-script-call.ts` builds each call), `portal/fallback/tab-matching.ts`, `portal/fallback/embedded-frames.ts` + `portal/fallback/embedded-tool-follow.ts` (tools inside frames/shadow roots) |
| **Classify** (task type, lane, safety) | `portal/deliver/deliverable-engine.ts` (`classifyWorkLaneFromMetadata`, `detectDeliverablePage`), `portal/safety/self-tracking.ts`, `portal/safety/persist-gate.ts`, `policy/execution-policy.ts` (what each mode may do), payment fields, answer-posting controls and controls that send a changing request to the page's own site in the page-script package (`page-scripts/src/shared/payment.ts`, `shared/answer-post.ts`, `shared/change-request.ts` with `shared/site.ts`) |
| **Ground** (spec, rubric, course material) | **Course-first (R2):** `portal/course/course-source.ts` (contract: a course as a tree, read one item), `portal/course/connectors/d2l.ts` (read-only connector), `portal/course/connectors/canvas.ts` (the same for Canvas, built from the documented API; not yet run on a real site), `portal/course/connectors/moodle.ts` + `moodle-pages.ts` (the same for Moodle, read from the pages the student is shown — course page, activity information pages, calendar month and day views — as structure: classes, attributes, Moodle's identifiers and address shapes, parsed with node-html-parser; never a hand-in form, an attempt or a `sesskey`), `portal/course/portal-fetch-tab.ts` (GET through the signed-in tab), `portal/course/course-select.ts` (place the assignment, select by rule, no model request), `portal/course/course-first-grounding.ts` (read, send whole inside one budget; three items read at once across its phases, used in the reading order), `portal/course/course-snapshot-store.ts`, `portal/documents/document-reader.ts` (whole text, pdf.js), `portal/documents/text-recognition.ts` (scanned PDF pages → text, local Tesseract in WebAssembly on up to four engines shared by every document, page by page in turn (the pages of one scan on several engines at once; texts put back by page number), results saved under userData `ocr-results` with a size cap; `portal/documents/page-picture.ts` turns a page into the picture recognition reads, run in a worker thread by `portal/documents/page-picture-worker.ts` so the app stays responsive; `portal/documents/pdfjs-node.ts` shares pdf.js), `portal/documents/outside-page-reader.ts` + `portal/documents/screen-page-reader.ts` (page text → visible tab → screenshot read → ask), `portal/writing/question-ask.ts` (the ask: when the question the task answers could not be read, the task stops before any writer call in every mode, ends flagged with `questionNeeded` and the checklist row asks for it; the student's answer is kept on the item as `studentQuestion` and the next run packs it first, marked as given by the student; the decision itself stays `detectMissingQuestion`'s), `portal/course/student-share.ts` (the student's own part when the course splits the class: name from the account menu, the list that names them, lines written to them), `portal/course/course-context.ts` (wiring: the connectors first, then the outline reader), `portal/course/outline-source.ts` (the generic reader for a portal with no connector, id `outline`: the course's table of contents read through the browser into the same tree — every script-driven entry opened once in a new tab, the links each click reveals are that unit's items, headings with their links on a server-rendered page; what may be clicked is decided by structure in the page script `page-scripts/src/course/outline.ts`; null with fewer than two units, and then the lookup below runs). **Last resort (no reader gave a tree, or the tree had nothing for the task):** `portal/fallback/reactive-grounding.ts` (also the home of what both readers of a material page share: `fetchAttachmentBytes`, `resolveMaterialPageContent`, `findCourseIndexLink`), `portal/course/course-span.ts` (whole-course prompts: content vs. admin pages, picks spread across the term), `portal/fallback/relevance-ranker.ts` (AI picks what to open and what to send, by meaning; rules filter, failures keep rule order), `portal/fallback/ai-course-navigator.ts`, `portal/documents/document-extractor.ts`, `portal/documents/scanned-document-reader.ts`, `portal/course/course-context-store.ts`, `portal/deliver/spec-coverage.ts` (requirement list from the instructions), `portal/writing/voice-learning.ts` (student's own past posts → voice) |
| **Do** (answer, fill, build files) | `dom-solver.ts`, `calc-engine.ts`, `figure-loader.ts`, `vision.ts`, `browser/dom-writer.ts` (in-page code: `page-scripts/src/writer/`), `browser/autosave-guard.ts` (pages that save as you type: answers prepared in a file, never typed; probe in `page-scripts/src/autosave/`), `browser/save-watch.ts` + `browser/typing-save-watch.ts` + `browser/field-restore.ts` (in the app's own browser, Review First: a request of the tab that carries a value the app wrote is held back while it types, `transport-owned.ts` `startOwnedSaveWatch`; the fields are put back and the task takes the prepared-answers path; in-page code `page-scripts/src/writer/restore.ts`), `browser/step-submit.ts`, `portal/deliver/deliverable-engine.ts` (generation + .pptx/.docx renderers; a stated format's layout applied to the Word file from `bp.statedFormat`), `portal/deliver/stated-format.ts` (the stated format as typed fields: one cached call over the requirement list's format lines, only on deliverables and only when there are such lines; the Word layout it asks for; the words-per-page formula and the writer's length target), `format/markup.ts` + `format/markup-office.ts` (the writer's markdown read once with markdown-it, rendered as rich-text elements, Word and slide runs), `portal/writing/open-writing.ts` + `portal/writing/writing-style.ts` + `portal/writing/writing-coverage.ts` (open writing: reveal, style/voice, requirements), `voice-store.ts`, `voice-engine.ts` |
| **Check** (verify before the student sees it) | `portal/deliver/output-integrity.ts`, `applyReferenceCheck()` in `portal/deliver/deliverable-engine.ts`, `portal/deliver/spec-coverage.ts` (coverage check), `portal/deliver/file-format-check.ts` (the built .docx/.pptx read back against the stated format; decides those requirements; a file type the app does not build becomes a `convert-file` student step on the summary), `portal/deliver/format-faces.ts` (common and monospace faces, shared with the eval), `quality/honest-status.ts`, `quality/scorecard.ts` + `quality/live-scorecard.ts` (per-task stage scorecard), `quality/case-file.ts` |
| **Run & observe** | `controller.ts` (mission runner), `progress-position.ts` (where the run is for the status bar: course, task N of M, step, document and page N of M, why it is slow; at most about four updates a second, a step's last update always sent), `llm-router.ts`, `rate-limit.ts`, `flight-recorder.ts`, `dev-harness.ts` |
| **Quality tooling** (`apps/desktop/scripts/`) | `test-autofill.ts`, `page-corpus/` (capture + offline replay), `quality/` (case replay → scorecard, `npm run quality:replay`), `tests/` (suites registry), `page-scripts/build.mjs` (page-script compiler), `bench-models.ts`, `mock-portal-server.ts`, `simulate-student.ts` |

New code goes in the module for its stage; a new task type gets its own handler module, never a
per-site branch.

`portal/` is split by what a module does (roadmap A7): `portal/course/` the course as data
(contract, connectors in `course/connectors/`, selection, course-first grounding, saved course,
fetch through the session or a tab, student's share), `portal/documents/` reading files and pages
into text, `portal/fallback/` the click-navigation lookup for portals without a connector,
`portal/writing/` open-ended writing and research, `portal/deliver/` building and checking
deliverables, `portal/safety/` what may be clicked or touched, `portal/mission/` the sweep and the
checklist; `portal/types.ts` holds the shared types.

### Transports

Everything that drives a browser calls `browser/transport.ts` (directly or through the
`browser-dom.ts` facade), never a transport module. It offers the thirteen operations and routes each
call: a tab with `engine: 'app'` goes to **the app's own browser** (`browser/transport-owned.ts`:
Electron windows, not shown, on the persistent session `persist:portal`; the student signs in once by
hand in a visible window; session-only sign-in cookies kept two weeks; page pop-ups arrive as debugger
events and are reported through `browser/page-dialog.ts`, never answered; `browser/request-hub.ts`
owns the session's one listener per request event — it counts each tab's requests in flight that can
change what its page shows, so a page is ready only once they have answered (bounded), and the save
watch is its `onBeforeRequest` delegate); any other tab goes to
**the student's own browser** through AppleScript (`browser/transport-applescript.ts`, unchanged).
Calls that name no tab follow the `browserTransport` setting (`config.json`, default
`'student-browser'`; Settings → General → *Your School*); the mock browser and offline eval runs always
take the AppleScript module, which serves the mock and refuses AppleScript in eval mode.
AppleScript is removed only once the whole eval set is at parity on the app browser.

With the app browser chosen (A4 part 2):
- **Signed in or not** — `browser/app-browser-start.ts` `decidePortalSignIn`, one pure function fed
  by a probe read in every frame: opening `portalHomeUrl` (https, `config.json`) in a tab never shown,
  the page that settles is signed out when it is on another registrable site (an identity provider)
  or presents a drawn `input[type=password]`; otherwise signed in. No per-site patterns. The
  student-facing state is *not set up · signed out · signed in*.
- **Where work starts** — every start that used `detectActiveBrowserTab()` (Daily Sweep, Run, Find/Map
  classes, a class check, a sources scan, Quick-Fill's course lookup, the bench capture) asks
  `chooseAppBrowserStartTab` (over `browser/app-browser-start-host.ts`): the most recently used app tab
  on the portal's site, else a new tab never shown at `portalHomeUrl`. Signed out → nothing starts, the
  status bar says to sign in and offers the button; the sign-in window is never forced open. Nothing in
  the student's own browser is touched in this mode.
- **Connectors read through the session** — `portal/course/course-context.ts` `portalFetchForTab`: a lookup
  running on an app-browser tab gets `createSessionPortalFetch({ origin })` (that tab's site, GET only,
  no tab); any other tab gets `createTabPortalFetch`, as before. Offline eval runs reach neither.
- **Page pop-ups answered by the student** — the transport reports alert/confirm/prompt;
  `browser/page-popup-relay.ts` shows the site, the page's message and its buttons on the status bar;
  the student's click goes through the status bar's IPC handler (`electron/ipc/page-popup-ipc.ts`),
  which alone holds the answering function (`claimStudentPopupAnswer`, claimable once). The app never
  answers (`answerPagePopups` false in every mode). While a pop-up waits, calls to that tab wait for
  the answer (bounded; Stop/Skip end the wait); other tabs keep working. Leave-page prompts are kept
  as before (the page stays).

### Page scripts (code that runs inside a web page)

Code the app runs inside a page is real TypeScript in ONE package, `apps/desktop/page-scripts/src/`
(DOM types, its own `tsconfig.json`, checked by `npm run typecheck` as `typecheck:page`; it imports
nothing from `electron/`):

- `entries/<name>.ts` — one file per script the app executes; each is compiled to the constant
  `PAGE_<NAME>` in `apps/desktop/electron/services/autofill/browser/page-bundle.generated.ts`
  (checked in, never edited by hand). Today: `field-extractor`; the portal scripts `portal-scout`,
  `portal-scroll-sweep`, `action-map`, `click-nav-element`, `step-navigation`; the writer scripts
  `dom-filler`, `single-field-async`, `single-field-animate`, `single-field-verify`; `field-state-read` /
  `field-state-restore` (`browser/field-restore.ts`: a field's state before a write, put back);
  `autosave-probe`;
  `embedded-frame-scan` (`buildEmbeddedFrameScanScript()` in `portal/fallback/embedded-frames.ts`);
  the per-question submit `question-submit-click` / `question-submit-probe` (`browser/step-submit.ts`);
  the transports' and app browser's probes `page-state`, `navigation-state`, `scroll-hydrate`,
  `scroll-page-down`, `sign-in-probe` (`browser/app-browser-start.ts`), `unsaved-app-work`, `open-modal-dialog`
  (`browser/page-dialog.ts`); the tab fetch `portal-fetch-start` / `-status` / `-chunk` / `-forget`
  (`portal/course/portal-fetch-tab.ts`); `outside-page-text` and `account-menu-text`
  (`portal/course/course-context.ts`); the outline reader's `course-outline` (reads a page's
  tables of contents and headed link lists) and `course-outline-open` (`{ group, index, text }`:
  clicks one entry the read lists, nothing else) (`portal/course/outline-source.ts`); the fallback
  readers `pdfjs-extract-start` /
  `pdfjs-extract-poll`, `material-page`, `in-page-nav-entries`, `in-page-nav-click`
  (`portal/fallback/reactive-grounding.ts`), `navigator-snapshot` / `navigator-click`
  (`portal/fallback/ai-course-navigator.ts`); `attachment-fetch` (`portal/documents/document-extractor.ts`);
  `voice-learning-page` (`portal/writing/voice-learning.ts`); for the bench and replay
  `describe-nav-control` (`bench/course-capture.ts`) and `replay-inject-frames`
  (`scripts/quality/case-replay.ts`); and, for the eval only, `eval-aria-behaviour` (below),
  `eval-control-dump` (`eval/delivery-observe.ts`), `eval-act-probe` (`eval/act-probe.ts`) and
  `eval-define-custom-elements` (`eval/case-pages.ts`, written into a saved page as a script tag);
  for the dev harness only, `tab-fields` (`browser/tab-fields.ts`: the answer fields the app stamped
  in its own tab, read only).
- `submit/`, `browser/`, `course/`, `grounding/`, `writing/`, `eval/`, `bench/`, `quality/` — the
  logic of those entries, one module per caller area (the entries only call it).
- `field-extractor/` — the extractor's logic in modules (context, constants, dom, descriptions,
  figures, labels, signals, feedback, controls, aria-widgets, walk, step-groups, instructions,
  extract).
- `portal/` — `roots` (document + open shadow roots + readable frames), `scout`, `scroll-sweep`,
  `action-map`, `click-nav`, `step-navigation` (its phase patterns and safety stops are constants
  there).
- `writer/` — `dom` (find a stamped control, native setters, events, option match), `rich-text`
  (rich-text boxes built node by node), `visual` (highlight, typing plan), `aria` (ARIA widgets,
  below), `filler`, `single-field` (async, animated with timers, verify).
- **ARIA widgets are answer fields** (roadmap A6; `shared/aria.ts` says which roles and reads their
  state). The walk reads a non-native element with one of these roles like its native equivalent,
  with the same field record and marker: the radios of a `radiogroup` → one `radio-group`
  (`[[RADIO …]]`, each radio stamped `<id>_<i>`); `checkbox` → `checkbox`; a `listbox` → `select`
  (options by name; an `aria-multiselectable` one → one `checkbox` per option); a select-only
  `combobox` → `select` with the options of the listbox it names (`aria-controls` / `aria-owns`) or
  holds, read even while hidden (an editable combobox stays a text field; one whose options exist
  only once opened is not a field: the extractor never clicks). State from `aria-checked` /
  `aria-selected` / the combobox's shown text; label from `aria-label`, `aria-labelledby`, a label
  element, then (radio, checkbox, option) the widget's own text; descriptions as for native
  controls. No field: `aria-disabled` (inherited) or a `disabled` attribute, `aria-readonly`, a mixed
  checkbox, `switch` (a setting; a native input with that role too), payment (`shared/payment.ts`
  `afPayAttrs`) and sensitive widgets, widgets in navigation or search; their text is read as text.
  Page chrome that carries these roles is no field either, by structure alone (found on a saved
  real page, decisions.md 2026-12-12): a link (`a[href]`) keeps being a link whatever role it
  carries; nothing inside a `toolbar`, `menubar`, `menu` or `tablist` is an answer; and a lone
  checkbox widget is only a toggle unless the page gives it a place among answers — inside a
  form, beside other answer controls, or on a page with a control that sends answers (`loneToggle`; the
  click gate already reads such a toggle as saving). A `textbox` widget marked read-only or
  disabled only shows a value (a styled picker's current choice): its text is read where it
  stands, not as an answer already given.
  A native radio / checkbox paired with a widget (inside it, the control of the label that holds it,
  or its adjacent sibling) is reported once: the native input when it is itself clickable (not
  hidden, not transparent, takes pointer events, wider and taller than 2 px, not clipped), else the
  widget (`nativeIsClickable`). Question blocks and the submit scope count these widgets like native
  controls. The writer (`writer/aria.ts`) answers by a pointer + mouse sequence and a click on the
  radio / checkbox / option (a collapsed combobox opened first), tries the paired native input's own
  click, then one keyboard fallback (Space; Home / ArrowDown / Enter in a list); a `textbox` that is
  not editable gets keys typed (then, as before, its text written). Every item is read back
  (`aria-checked`, `aria-selected`, shown value, shown text); one whose state did not change is
  reported failed, never filled. The eval's control dump (`eval/delivery-observe.ts`) lists the same
  widgets, and saved eval pages get the standard ARIA behaviour (`eval/aria-behaviour.ts`, entry
  `eval-aria-behaviour`, appended by `eval/case-pages.ts` `ARIA_WIDGET_BEHAVIOUR`) because a saved page
  runs no script of its own.
- `autosave/probe.ts` — the autosave probe; its two patterns stay in `browser/autosave-guard.ts`
  (`AUTOSAVE_SCRIPT_RE_SOURCE`, `AUTOSAVE_TEXT_RE_SOURCE`, also used by the Node classifier) and
  reach the page as arguments.
- `shared/` — helpers used by several scripts: `aria.ts` (ARIA widget roles, states, pairing: the
  extractor, the writer, the eval behaviour), `payment.ts` (payment fields and forms: the extractor,
  the action map's `paymentForm`, step navigation never clicks them), `answer-post.ts` (controls that
  post answers: the action map's `postsAnswers`), `embedded-frames.ts` (extractor, scout, standalone
  scan), `attributes.ts` (the `data-af-*` names every script stamps or reads: `data-af-id`,
  `data-af-nav`, `data-af-qsubmit`, `data-af-qscope`, `data-af-written`), `text.ts`. Their one source
  of truth is here; the action-map entry also exports the payment and answer-post checks so the
  parity suite can compare them with the hand-written originals on every element.

**Compile step.** `apps/desktop/scripts/page-scripts/build.mjs` bundles each entry with esbuild (the
one every npm script uses; no extra dependency) as an IIFE, target ES2017, ASCII, minified, sloppy
mode like the string scripts (`alwaysStrict: false`), and writes `PAGE_<NAME>` as ONE expression
evaluating to the entry's exports. The caller makes it a single expression returning a string, with
its arguments as a JSON literal: `buildExtractorScript()` returns
`PAGE_FIELD_EXTRACTOR + '.run({"idPrefix":"af","descriptionMax":2000,"instructionsMax":4000})'`. The
bounds stay exported from `browser/dom-extractor.ts` and reach the page only through those
arguments. The other builders keep their names and signatures and call
`pageScriptCall(PAGE_<NAME>, args)` (`browser/page-script-call.ts`; U+2028/2029 escaped):
`buildStepNavigationScript(phase)` → `{phase}`; `buildClickNavElementScript(id, opts)` →
`{targetId, preferSameTab}`; `buildFillerScript(answers)` → `{actions}` (the writer's markup read once
in Node: `rich` / `plain` on each answer); `buildSingleFieldAsyncScript` /
`buildSingleFieldAnimateStartScript(answer, visual)` → `{item, vis}` (`vis` = speed, glow, scroll and
the accent as `"r, g, b"`); `buildSingleFieldVerifyScript(answer)` → `{item}`;
`buildAutosaveProbeScript()` → `{scriptRe, textRe}`; the scout, scroll sweep and action map take
none (`.run()`). Async behaviour is unchanged: the scroll sweep and the async single-field writer
return a promise (Electron `executeJavaScript` awaits it); the animated start script returns at once
and runs its typing on page timers, for AppleScript, which does not await. Nothing leaks a global;
the same string runs through AppleScript `execute javascript` and Electron `executeJavaScript`. Size
of each call (characters, all ASCII; every script travels through `osascript`), new against the
string script it replaced: extractor ~46,900 (68,300; ~36,000 before ARIA widgets); scout 7,555
(10,660); action map 5,439 (8,615); step navigation 3,572 (4,521); click 2,217 (2,724); scroll sweep
1,543 (1,814); filler with one short answer ~13,100 (11,218; 6,107 before ARIA widgets); one field
async ~16,500 (14,851; 9,530 before), animated ~16,000 (14,447; 9,180 before), verify ~4,700 (11,797:
it embedded every writer helper; 1,927 before); autosave probe 2,085 (2,228). The third move (every
other string script) keeps each builder's name and signature too; its arguments: question submit
`{gid}`, tab fetch `{url,key,maxBytes}` / `{key}` / `{key,from,to}`, pdf.js start `{docUrl}`,
in-page nav click `{want}` (lower-cased in Node), navigator click `{want}` (the number as a string),
attachment fetch `{url,maxBytes}`, voice page `{known}`, describe `{id}`, frame injection `{frames}`;
the rest `.run()`. Module sizes (characters, before `.run(...)`; a short script grows by ~470, the
esbuild export wrapper), against the string script: voice page 13,415 (21,807); material page 4,136
(6,917); control dump 4,181 (5,816); act probe 3,649 (5,196); navigator snapshot 3,181 (3,856);
frame scan 3,597; attachment fetch 2,479 (3,164); in-page nav entries 2,096 (2,594); account menu
2,042 (1,956); pdf.js start 2,037 (2,381); outside page text 1,861 (1,639); question submit click
1,597 (1,657) and probe 1,172 (991); describe 1,541 (1,435); tab fetch start 1,570 (1,185); in-page
nav click 1,280 (1,141); sign-in probe 1,213 (883); navigation state 1,108 (790); unsaved work 1,017
(810); frame injection 1,015 (728); page state 952 (517); navigator click 882 (494); define custom
elements 859 (464); tab fetch status / chunk / forget 711 / 762 / 589 (251 / 278 / 108); scroll
hydrate 696 (217); pdf.js poll 580 (109); scroll page down 607 (124).

**What is still a string, and why.** Only one-line reads too small to be worth a module (an entry
costs ~470 characters of wrapper): `window.location.href` (`browser/step-submit.ts`,
`browser/transport-applescript.ts`), the AppleScript transport's
`JSON.stringify({ready, url, title})` load check and `document.visibilityState`, the owned
transport's `'1'` liveness check and `document.readyState+"|"+…` load check, the controller's
`window.scrollTo(0,0)` before a screen read. `eval/case-pages.ts` `ARIA_WIDGET_BEHAVIOUR` is a
`<script>` tag around `PAGE_EVAL_ARIA_BEHAVIOUR`, not a script of its own. Scripts the caller passes
in are run as given (`mock-browser.ts`, the dev harness (`/student/ui`)). Test code (`scripts/tests/`,
`scripts/transport-selftest/`, the two one-line probes in `scripts/bench-models.ts`) and the mock
portal's own page scripts are test fixtures, not app page scripts.

**No build-order trap.** `npm run build:page-scripts` writes the generated module (only when it
changed); `npm run dev` writes it before launching; `--check` (`npm run check:page-scripts`) fails when
the module does not match the sources and runs first in `test:autofill`, `test:transport`,
`corpus:replay`, `quality:replay`, `bench:models` and the desktop build (hence `build:desktop`, `eval`,
`sim:student`, `package:*`). Every runner imports the checked-in module, so none needs a manual step,
and a stale module cannot pass the gate.

**Adding or changing a page script.** Edit (or add) the TypeScript under `page-scripts/src/`; a new
script is a new file in `entries/` exporting its function(s), and its caller in `electron/` imports
`PAGE_<NAME>` and appends the call (`.run(<JSON args>)`). Run `npm run build:page-scripts` and commit
the sources with the regenerated module; cover the behaviour with a suite under `scripts/tests/`.
No new string scripts. Every move was proven the same way: port it unchanged, keep the old builder
as a test fixture for the length of the move, and run a parity suite — two fresh loads of the same
page, the same arguments, and identical return value, page state (HTML, shadow roots, frames,
control values, editable text, focus) and event sequence, again after the script's own timers. The
parity suites and fixtures were removed once each move was confirmed, because they pin the old
behaviour and are slow; the first two (extractor; portal scripts, writer, autosave probe) are in git
at `b96a092` (`scripts/tests/extractor-parity.test.ts`, `scripts/tests/page-scripts-parity.test.ts`),
the third (every other string script, with its legacy fixture
`scripts/tests/fixtures/legacy-page-scripts.ts`) in the commit that moved them. A library
used inside pages (e.g. accessible-name computation from an open-source package) is imported by the
module that needs it under `page-scripts/src/` (in `shared/` when several scripts use it); esbuild bundles it into each entry that imports it, so watch that entry's size.

### Execution policy (what each mode may do on a page)

`policy/execution-policy.ts` is the one place that says what a completion mode may do: Prepare Only,
Review First, Step-by-Step, Auto-Fill & Submit (`PortalCompletionMode`). `executionPolicy(mode)`
returns a frozen object of named booleans (type answers, type into a page that saves as you type,
open an editor, click a persist control, submit steps, final submit; never: fill self-tracking
controls, answer page pop-ups, pay) and every mode decision reads it — the click gate
(`portal/safety/persist-gate.ts` `gateControlClick`), the autosave hold (`browser/autosave-guard.ts`), the
step loop in `controller.ts`, the step-decision prompt in `portal-autopilot.ts`. The detection rules
(persist classifier, autosave probe, self-tracking, payment fields in `page-scripts/src/shared/payment.ts`)
are the safety floor; the policy decides what a mode does with them. Prepare Only is the autosave
hold taken on every fillable page: answers worked out, saved to a file, task flagged, nothing typed
or clicked. Which persisting controls a mode clicks is the derived `persistScope`: `none` (Review
First, Prepare Only), `question` (Step-by-Step), `any` (Auto-Fill & Submit; payments never). For
`question` the gate needs the control's scope from structure, not its label: the extractor's
question blocks (`browser/dom-extractor.ts`) mark a block's submit control `question` only when the
page holds at least two disjoint blocks that each hold answer fields and carry their own submit
control; a single block, the form/body fallback, and every control outside a block (a page-level
"Submit", "Start quiz", a wizard's last step) are page-level or unknown and left to the student
(`finalSubmitLeftNote`). The scope travels on `ControlDescription.scope` via the action map
(`data-af-qscope`) and the step-submit groups; every click site builds its description with
`navControlDescription` / `stepGroupControlDescription`. In a test build (`isTestBuild`, the dev harness's condition) a run's submit modes are
held to Review First unless the owner starts the app with `AUTOFILL_DEV_ALLOW_SUBMIT=1`
(`testBuildRunMode`); packaged builds are not affected.

---

## 2. UX Simplicity Gate (Anti-Bloat Rules)

Every new feature or UI change must pass all 3 checks:
- **Zero surface sprawl:** Fits inside the 4-tab layout (`Workspace`, `Quick-Fill`, `Voice`, `Settings`) + floating Status Bar. Never add raw model names (keep `Turbo` / `Deep`) or unnecessary tabs/toggles.
- **Removes manual friction:** Eliminates real student steps rather than introducing new settings to babysit.
- **One-line clarity:** Every task's state (filled, submitted, deliverable ready, paused for rate limit, or needs review) is readable at a glance.

---

## 3. Core Engineering Guardrails

- **Universal / Software-Wide Only:** Zero hardcoded LMS/courseware templates (no Cengage/WebAssign/Lamaku-only selectors or special-casing). Every DOM, navigation, and deliverable fix must work generically across portals.
- **Zero Secret Leakage:** Never log, commit, or print API keys, `.env` values, or URL query session tokens (`UserPass`, etc.). Always redact URLs via `redactUrlForTrace()`.
- **Always launch Electron dev mode with:** `env -u ELECTRON_RUN_AS_NODE npm run dev`
- **Only the floating Status Bar stays always-on-top** (`layer=1001`); the main dashboard behaves like a normal movable desktop window.

---

## 4. Autonomous 3-Layer Verification Workflow

Before committing any change, run the automated verification gate (0 external API calls, 0 live homework touched):

```bash
npm run test:autofill && npm run typecheck && npm run build:desktop
```

- **Layer 1 (Unit):** `calc-engine.ts` exact precision & injection defense, JSON truncation repair, URL redaction, semantic announcement deduplication, LLM router provider failover.
- **Layer 2 (Mock Multi-Portal E2E):** Headless Electron runs production DOM scripts against [mock-portal-server.ts](apps/desktop/scripts/mock-portal-server.ts) (`npm run mock:portals` on `http://127.0.0.1:17930`) covering 4 archetypes from a clean `0%` reset (`POST /api/reset`) with a strict **Attempt-1-only Scorecard** (`GET /api/scorecard`):
  1. `/portal/quant-hw` — Multi-part STEM homework, strict dirty-tracker, embedded chart, Answer Wall Part B unlock, per-question POST submit.
  2. `/portal/single-page-quiz` — Timed 1-attempt quiz + header `"Grades"` decoy link guard.
  3. `/portal/step-wizard` — 3-page wizard navigation (`Next Question` → `Finish & Submit`).
  4. `/portal/project-dropbox` — Non-form presentation/paper file-upload portal + Dropbox `"Comments"` trap guard.
- **Layer 3 (Workspace Build & Typecheck):** `tsc --noEmit` across `@copilot/shared`, `@copilot/desktop`, `@copilot/api`, `@copilot/web` + `electron-vite build`.

### Product Design Testing vs. Output Quality Control (Bucket A / B / C / D)
Always separate **product/wrapper mechanics** (Buckets A, C, D — tested at \$0 locally!) from **LLM reasoning strength** (Bucket B — tuned via 1-line model routing):
- **Bucket A (`A-wrapper`):** Missing figure/table/context or clipped DOM payload → fix `dom-extractor.ts` / `figure-loader.ts`.
- **Bucket B (`B-model`):** Clean context + figure delivered & submitted properly, yet model reasoned wrong → replay same payload on stronger model in `llm-router.ts`.
- **Bucket C (`C-math-format`):** Right formula/logic, wrong mental math or rounding → enforce `calcExpr` in `calc-engine.ts`.
- **Bucket D (`D-dom-submit`):** Model returned right answer, but browser fill/dirty-tracker/submit dropped it → fix `dom-writer.ts` / `step-submit.ts`.

**Commands:**
- Zero-cost Bucket A Wrapper Audit (0 API calls): `npm run bench:models`
- Live Same-Payload Attempt-1 A/B Model Comparison: `BENCH_API_KEY="sk-or-v1-..." npm run bench:models -- --models openai/gpt-6.1-terra,google/gemini-4-neon,anthropic/claude-sonnet-5.5`

---

## 4b. Reactive Course Grounding (deliverables & open-ended work)

`portal/fallback/reactive-grounding.ts` → `gatherReactiveCourseContext()`, cache in `portal/course/course-context-store.ts`
(`course-context.json`), consumed by `portal/deliver/deliverable-engine.ts`.

1. **Triage (0 LLM calls):** decides whether the assignment needs course material and extracts search
   cues (UI-chrome, date and toolbar phrases are filtered out). Stale/low-substance cache entries
   (calendar stubs, viewer chrome, glyph noise) are pruned first.
2. **Tier 1 (0 hops):** fetch files linked on the assignment page through the student's authenticated tab.
3. **Tier 2 (temporary tab, bounded):** open the course index (Content/Modules/Syllabus); if module
   entries are script-driven, click the most relevant TOC entries (syllabus, readings, cue matches;
   max 4 clicks) and collect the links that appear; then extract up to 3 targets (deliverables). Each
   target page is resolved to its underlying document (pdf.js `?file=`, `data-location`, embeds).
4. **Documents:** text extracted locally (`document-extractor.ts`); PDFs without usable text (scanned, or
   fonts with no Unicode map) go to `portal/documents/scanned-document-reader.ts`, which has Gemini read the pages
   and return paraphrased study notes (Gemini keys only, ≤3 per run). Unreadable material is reported
   in the log, never cached as filler.
5. **Outcome gate → AI navigator:** if the rule-based path read nothing, `portal/fallback/ai-course-navigator.ts`
   gets ≤5 read-only steps on the course site (open/click/stop over an accessibility-label snapshot;
   a safety gate removes submit/start-quiz/post/delete/off-site controls before the model sees them).
   If still nothing, the log says so plainly and the draft relies on the assignment page.
6. **Reference check:** before files are written, `applyReferenceCheck()` (deliverable-engine) keeps a
   citation only if its title appears as a phrase, with an author nearby, in what the app actually read
   (assignment page, course material, student text). Others leave the References and are listed in the
   student's review steps ("look up and confirm these outside sources").
7. **Refine (optional):** `refineDeliverableFromFeedback()` edits a finished deck from `.blueprint.json`.
8. **Output-integrity check:** after files are written, `portal/deliver/output-integrity.ts` reads them back
   and confirms every item the model wrote (headings, bullets, metric cards, steps, table cells,
   speaker notes, references) is present in full — bucket **D** if dropped or cut. Prompt caps that
   hid part of the assignment page or course material are bucket **A**. Saved as `.integrity.json`
   beside the files and logged as `[Integrity] …`. Renderers never chop model text at fixed
   character counts: `fitTextToBox()` shrinks the font to the box and only cuts at a word, which the
   check then reports.
9. **Stated format:** when the requirement list has format lines, `portal/deliver/stated-format.ts`
   reads them once more as typed fields (line spacing, type size and face, margins, pages, words,
   slides, minutes, file type, citation style, title page; each with the requirement ids it came
   from). The writer gets a `<stated_format>` block (word target from pages × words per page, slide
   count, spoken words, citation style); the Word builder applies the layout; after the files are
   written `portal/deliver/file-format-check.ts` reads them back and decides those requirements in
   the coverage report (`decidedBy: 'file'`). A file type the app does not build is a structured
   step on the summary (`studentSteps`, `convert-file`). Nothing stated, no reply, or no key: today's
   files, byte for byte.

All model calls added here (page reader, navigator) go through `withRateLimitPause()` in `rate-limit.ts`:
a free-tier 429 pauses with a countdown and resumes; it never cancels the step. Use it for any new call.

## 5. Before-Audit vs. After-Audit Structure

### Before Audit (`snapshot/pre-audit-2026-12-09`)
- **Total source lines:** `26,665` (`.ts`, `.tsx`, `.css`)
- **Top 5 monoliths (16,629 lines = 62% of repo):**
  - `apps/desktop/electron/services/autofill/controller.ts`: `5,120` lines
  - `apps/desktop/src/autofill/AutoFillApp.tsx`: `3,533` lines
  - `apps/desktop/electron/services/autofill/browser-dom.ts`: `2,767` lines
  - `apps/desktop/src/autofill/autofill.css`: `2,763` lines
  - `apps/desktop/electron/services/autofill/portal-autopilot.ts`: `2,446` lines

### After Audit (`snapshot/post-audit-2026-12-09` on `refactor/modular-architecture`)
| Before-Audit Monolith | Before | After | Extracted Modules |
| :--- | ---: | ---: | :--- |
| `browser-dom.ts` | 2,767 | **5** (barrel) | `browser/types.ts` (147), `browser/transport-applescript.ts` (711), `browser/dom-extractor.ts` (807), `browser/dom-writer.ts` (661), `browser/step-submit.ts` (482) |
| `portal-autopilot.ts` | 2,446 | **755** | `portal/types.ts` (50), `portal/mission/page-scripts.ts` (499), `portal/mission/mission-dedup.ts` (367), `portal/course/course-discovery.ts` (711), `portal/deliver/calendar-export.ts` (81), `portal/deliver/deliverable-engine.ts` (591) |
| `AutoFillApp.tsx` | 3,533 | **2,098** | `constants.ts` (296), `components/UiPrimitives.tsx` (80), `tabs/StealthTab.tsx` (194), `tabs/VoiceTab.tsx` (512), `tabs/SettingsTab.tsx` (773) |
| `public/campus-lab/` | 604 (17 files) | **0** (deleted) | Superseded by `scripts/mock-portal-server.ts` (983 lines, 4-archetype local sandbox) |
| New Core Capabilities | — | Added | `llm-router.ts` (242 — Gemini/OpenRouter/OpenAI/Claude + instant 429 failover), `storage/mission-store.ts` (51), `portal/deliver/deliverable-engine.ts` (591 — `.pptx`/`.docx`/Teleprompter script + Comments-trap guard) |

**Remaining Next-Pass Modularization Targets:** Extract `portal/mission-runner.ts` from `controller.ts` (currently 5,167 lines) and `tabs/WorkspaceTab.tsx` from `AutoFillApp.tsx` (currently 2,098 lines) in a fresh chat.

**Instant Rollback Commands:**
- Pre-audit exact state: `git checkout snapshot/pre-audit-2026-12-09`
- Post-audit verified state: `git checkout snapshot/post-audit-2026-12-09`
