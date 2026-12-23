# Changelog

## 0.7.2 - 2026-12-22

### Changed

- Dependabot: chore(deps-dev): bump the pi-sdk group across 1 directory with 4 updates (#87).
  `@earendil-works/pi-agent-core`, `pi-ai`, `pi-coding-agent` and `pi-tui` move from `1.7.0`
  to `1.10.0` together, and `docs/verification/pi-sdk-smoke.json` is regenerated against
  those pins by `npm run smoke:pi -- --update-curated-report`, so the committed evidence
  records the four `1.10.0` versions it was actually produced with instead of stale `1.7.0`
  values. The curated smoke still records every required case as passing on the new SDK
  (extension load, happy path, error path, reload cleanup and the host shell), so `1.10.0`
  is behaviourally compatible with this extension's Pi surface; no extension code changed.

## [0.7.1] - 2026-12-22

### Changed

- Dependabot: chore(deps-dev): bump the npm-dependencies group across 1 directory with 2 updates (#92).

## 0.7.0 - 2026-12-15

### Added

- The agent can now pull the current editor buffer on demand: `autotalk_read_buffer` is registered
  with `pi.registerTool` (TypeBox `parameters: Type.Object({})`), so "what are you typing?" is
  answered from the live buffer instead of a pasted copy. The ROADMAP's agent-triggered pull item
  recorded the gap — AutoTalk read the buffer only on its own timer — and this closes it with one
  read-only tool rather than a new command, keeping every command argument-free.
  The result is `{ text, length, available, truncated }` with an optional `reason`:
  - a call with editor text returns that text with `available: true`, `truncated: false` and
    `length` equal to the returned text's **code-point** length (`Array.from`, not UTF-16 units);
  - the response is bounded at `BUFFER_TEXT_MAX_LENGTH` (8,000) code points. `takeCodePoints`
    walks the text with `for...of` and returns an exact prefix, so an emoji or other astral
    character at the bound is dropped whole instead of leaving a lone surrogate (the same failure
    the confirmation preview and the delivery warning already fixed) and no marker is appended,
    because `truncated: true` carries the signal;
  - an empty editor returns empty text with `available: true`;
  - a session without a UI returns `available: false`, empty text and `BUFFER_NO_UI_REASON`, and a
    failing editor read returns `available: false`, empty text and one bounded one-line reason
    (`formatBufferReadFailure`, 200 units, an emoji at the bound dropped whole) — never a thrown
    error, and a host that answers with something other than text is treated the same way;
  - reading is deliberate and read-only: the tool needs no `enabled` state, so a pull works with
    AutoTalk off, and it touches nothing the timer path owns — `observeEditor`, the typing guard,
    the slash guard, the safe clear and the empty-editor follow-up are unchanged, no snapshot is
    stored, no timer is started or stopped, and nothing is sent, cleared or written after the read.
    The description states all of this, and that the text is never written to a file or sent
    anywhere except back in the tool result.
  No setting and no command were added. README gains a Tools section next to the commands table
  (a tool, not a slash command) plus the read-only promise, and its pinned npm install example now
  names the version npm actually publishes (`0.4.4`). `typebox` stays a Pi-provided module, which
  Pi's extension loader aliases; it is pinned in `devDependencies` (`1.3.27`) so typecheck and the
  tests resolve the same schema implementation. `tests/extension-registration.test.mjs` covers
  registration and the description, the four outcomes, the code-point cut and the unchanged
  buffer/timer path; `tests/autotalk.test.mjs` covers the pure helpers.

## 0.6.0 - 2026-12-15

### Added

- Thought-memo instruction sets are now selectable: `memoTemplate` adds `expand` (the
  unchanged default), `summarise` and `japanese` to `AutoTalkSettings`, `DEFAULT_SETTINGS` and
  `settings.json`, and `/autotalk:settings` asks for the template next to the interval, the
  delivery mode and the minimum words. `formatThoughtMemo(text, template)` builds the memo from
  one of three fixed instruction bodies: `summarise` swaps only the second instruction line, and
  `japanese` carries the header, instruction and safety lines in Japanese. The `[AutoTalk]` tag
  line, the `--- Thought memo ---` marker and the editor text below it stay byte-identical across
  all three, so the memo remains recognisable in a transcript whatever the user chose. A closed
  enum is accepted on purpose: no arbitrary prompt text reaches the agent. A settings file written
  before this change has no `memoTemplate` and keeps sending today's exact bytes, and a
  hand-edited value such as `"memoTemplate": 42` keeps the `expand` fallback and reports one
  warning line at session start naming the field, the value that was read and the fallback in use,
  exactly like `minWords` and `intervalSec`. `/autotalk:settings` reports the saved value in its
  confirmation, and cancelling the template prompt saves nothing and leaves the previous template
  active. The empty-editor continuation prompt is unchanged. README's "AutoTalk message format"
  and "Settings persistence" sections list the three templates, the shared tag/marker contract
  and the fallback; `tests/autotalk.test.mjs` covers the default-memo golden case, the two
  alternates, the closed-enum validation and the rejected value, and
  `tests/extension-registration.test.mjs` covers the settings prompt, the confirmation, a cancelled
  template prompt and the template each sent memo carries.

## 0.5.0 - 2026-12-15

### Added

- AutoTalk now shows its state on the editor, not only in the footer. While AutoTalk is on, one
  line sits as a widget above the editor at the single stable key `autotalk`, so someone typing
  into the buffer sees that the buffer will be sent without looking away from it. Both surfaces
  are composed by the same `statusLine` helper inside `updateStatus`, so the widget reads exactly
  the footer line (`AutoTalk on 10s followUp`, or `AutoTalk paused` under a pause) with the same
  `theme.fg` accent and dim colouring and the two can never disagree on wording. The widget is a
  one-line `string[]` at the default `aboveEditor` placement: it is display-only, takes no focus,
  intercepts no keys, carries no editor text and adds no setting or command. `/autotalk:off`,
  `session_start`, the `session_shutdown` path and every state where AutoTalk is not enabled clear
  it with `setWidget("autotalk", undefined)`, so a stale `AutoTalk on` line cannot outlive its
  session. One key is used for every state instead of a per-state key, so no earlier line is left
  behind. The footer status line is unchanged: this is an added surface, not a replacement.
- `tests/extension-registration.test.mjs` records widget writes in every `ctx.ui` mock next to the
  status writes they accompany, and asserts on one widget key across the whole extension plus the
  set on `/autotalk:on`, the `AutoTalk paused` line on `/autotalk:pause`, the return to the on line
  on `/autotalk:resume`, and the clear on `/autotalk:off`, a new `session_start` and the session end
  path, with the widget line equal to the footer line in each state and no editor text in any
  line. Existing footer-status assertions pass unchanged. README's indicator and pause sections
  and the `/autotalk:off` command row now document the widget line.

## 0.4.4 - 2026-12-14

### Fixed

- `/autotalk:on` now clears the pause, so a user who paused AutoTalk and turned it back on sends
  again instead of staying silently paused behind an `AutoTalk paused` footer. `enable` resets
  `paused` before `startTimers`, the mirror of `disable`, so turning sending on also ends the pause
  it is the counterpart of. The command reports which case applied, guarded by `ctx.hasUI` like
  the sibling commands: `AutoTalk is on. The pause is cleared.` when it ended a pause, and
  `AutoTalk is already on.` when AutoTalk was already on and unpaused, which now returns before
  `startTimers` so a repeated command no longer restarts the idle window the user is waiting out.
  `enable`'s existing resets (`emptyFollowUpPending = false` and the fresh idle window) and the
  `AutoTalk paused` footer for a genuinely paused run are unchanged; `/autotalk:off` still clears
  the pause, and the enabled state and pause stay session-scoped with no `settings.json` write.
- `tests/extension-registration.test.mjs` covers the pause-then-on sequence: the cleared footer,
  the notice, the fresh idle window with a due tick that sends the memo kept during the pause, the
  already-on report that leaves the timers alone, and an untouched settings file.
  README's `Pause` section and command table now document that `/autotalk:on` clears the pause.

## 0.4.3 - 2026-12-13

### Fixed

- The send-confirmation preview is now cut on a code-point boundary, so an emoji at the 80-unit
  bound is dropped whole instead of leaving a lone surrogate before the `…` in the dialog Pi has
  to render. `formatMemoPreview` hands its collapsed line to the existing `cutCodePoints` helper
  that `formatDeliveryFailure` already used, so one cutter owns both bounded lines. Plain-ASCII
  behaviour is unchanged: text at or under `MEMO_PREVIEW_MAX_LENGTH` is returned untouched, a cut
  preview still ends with `…` and stays at most 80 UTF-16 units, and the newline collapsing,
  trimming and dialog question text are as before. The memo that is actually sent and the
  confirmation flow are unaffected.
- `tests/autotalk.test.mjs` adds the boundary-with-emoji case, asserting the exact code units and
  that no lone surrogate survives, and checks the preview equals `cutCodePoints` output for a
  handful of inputs.

## 0.4.2 - 2026-12-12

### Fixed

- A failed timer send now says why it failed instead of showing the same generic line for every
  cause. `trySendUserMessage` binds the thrown error and folds its `message` (prefixed by its `code`
  when the error carries one as a string) into the warning, so a rejected `deliverAs` mode, a
  session without a UI and a refused queue read differently from each other. The cause is collapsed
  to a single line and cut at 200 characters with a trailing `…`, code-point safe so an emoji at
  the cut is dropped whole instead of leaving a lone surrogate. An error with an empty message or a
  thrown non-`Error` value keeps the previous `AutoTalk could not send the message.` text. The
  memo itself is never folded in: the editor contents are the user's. The non-throwing contract is
  unchanged, so `tick` still keeps running, the memo stays in the editor and the pending
  empty-editor continuation is not consumed.
- `formatDeliveryFailure`, `cutCodePoints` and `toSingleLine` in `lib/autotalk.ts` build that line;
  `tests/autotalk.test.mjs` covers the bound, the surrogate-safe cut, the whitespace collapse and
  every fallback value, and `tests/extension-registration.test.mjs` covers a cause-bearing send
  failure that still retries on the next tick and the fallback cases. README documents the warning
  and its bound.

## 0.4.1 - 2026-12-11

### Fixed

- The send-confirmation preview now collapses a lone `\r`, `U+2028` and `U+2029` as well as
  `\n`/`\r\n` into single spaces, so it always stays one line.
- A preview cut at 80 characters now ends with `…`, so a shortened memo is not mistaken for the
  whole memo.

## 0.4.0 - 2026-12-09

### Added

- Minimum word count: the new `minWords` setting (default `1`, allowed range `1`-`50`) skips
  trivial editor fragments. A due tick whose memo has fewer whitespace-separated words than the
  threshold returns before sending, clearing the editor or arming the empty-editor continuation, so
  a one-word scrap simply waits in the editor until you have written more. The default `1` keeps
  the previous behaviour, where any non-empty non-slash editor text was sent.
- `countWords` and `normalizeMinWords` in `lib/autotalk.ts` measure the threshold and validate the
  persisted value. `normalizeMinWords` mirrors `normalizeInterval`: integers in range, plain
  decimal digit strings from the settings prompt, and anything else falls back to `1` with one
  warning line naming the field, the value that was read and the fallback.
- `/autotalk:settings` now asks for the minimum words after the interval and the delivery mode,
  showing the range in the prompt and keeping the previous settings when the answer is out of
  range. `/autotalk:mode` is unchanged.
- A settings file written by 0.1.16 (only `intervalSec` and `deliveryMode`) or by 0.3.0 (no
  `minWords`) still loads: a missing key takes its documented default instead of being reported as
  invalid.
- `tests/autotalk.test.mjs` covers the default, malformed and out-of-range values, `countWords` and
  the older settings file; `tests/extension-registration.test.mjs` covers a below-threshold tick
  that sends nothing and leaves the editor untouched, an at-threshold send, the ungated
  empty-editor continuation and an out-of-range settings answer that saves nothing. README
  documents the setting, its range and the skipping rules, and `ROADMAP.md` marks the item done.

## 0.3.0 - 2026-12-08

### Added

- Opt-in send confirmation: the new `confirmBeforeSend` setting (default `false`) makes a due send
  ask `ctx.ui.confirm("Send this AutoTalk memo?", <preview>)` before anything is sent. The preview
  is the first 80 characters of the memo with newlines collapsed to spaces. Confirming runs the
  existing send path unchanged; cancelling sends nothing, keeps the editor text and the pending
  follow-up state, and lets the next interval ask again.
- `/autotalk:confirm` toggles `confirmBeforeSend` and persists it to
  `~/.pi/agent/extensions/autotalk/settings.json` without touching the interval, the delivery mode
  or the running timers. A failed save keeps the active value and reports the existing warning.
- The empty-editor continuation prompt is fixed text, not a memo, so it is never confirmed.
- `formatMemoPreview` in `lib/autotalk.ts` builds the single-line preview;
  `tests/autotalk.test.mjs` and `tests/extension-registration.test.mjs` cover the default, the
  malformed persisted value, confirm, cancel and the empty-prompt exception. README documents the
  setting, the default and the new command, and `ROADMAP.md` marks the item done.

## 0.2.0 - 2026-12-08

### Added

- `/autotalk:pause` suspends AutoTalk sending without turning it off. `enabled`, the interval,
  the delivery mode, `latestContext` and the editor buffer are all kept, and the tick timer keeps
  running: a paused tick returns before observing the editor, so a memo typed during the pause is
  neither sent nor cleared.
- `/autotalk:resume` clears the pause and restarts the tick timer and editor watcher from a fresh
  idle window (`lastInputChangeAt = Date.now()`), so the first send waits the documented 2 seconds
  instead of firing immediately with the buffer queued during the pause.
- The pause is session-scoped and never written to `~/.pi/agent/extensions/autotalk/settings.json`:
  `/autotalk:off`, `session_shutdown` and `session_start` clear it, and a new session starts
  unpaused. `/autotalk:pause` while already paused, `/autotalk:resume` while not paused, and
  `/autotalk:pause` while AutoTalk is off each report the current state instead of erroring.
- The footer renders `AutoTalk paused` while paused and returns to
  `AutoTalk on <n>s <mode>` on resume; `updateStatus` remains the single place that renders it.
- `tests/extension-registration.test.mjs` covers pause (no send, editor buffer and settings file
  untouched), resume (fresh idle window, both timers re-armed, footer restored), the two no-op
  states and the `session_start` / `session_shutdown` / `/autotalk:off` resets. README documents
  the two commands and the pause rules.

## 0.1.20 - 2026-12-07

### Fixed

- AutoTalk settings are now written atomically, so an interrupted save can no longer reset the
  interval and delivery mode on the next launch. `saveSettings` used to write
  `~/.pi/agent/extensions/autotalk/settings.json` in place; a kill, a crash or a full disk during
  that write left a truncated file, and the next Pi session silently fell back to
  `intervalSec: 10` and `deliveryMode: "followUp"`. The bytes are now written to a sibling
  `settings.json.<pid>.<random>.tmp` and renamed over `settings.json`, so a reader sees either the
  previous file or the new one. When the replace fails the temporary file is removed and the
  existing `settings.json` is left untouched — it is never deleted as a fallback.
- `saveSettings` keeps its `(settings, path)` signature. Its optional third argument only supplies
  the filesystem operations, which the new tests use to interrupt the replace step and to prove the
  previous file survives byte-for-byte; production always uses `node:fs/promises`. No new
  dependency, no file lock, and the written bytes keep the documented two-space JSON with one
  trailing newline.
- `tests/autotalk.test.mjs` covers the sibling temporary file plus rename, a save interrupted at the
  replace step, a save that fails before it, and the absence of any `*.tmp` file after a successful
  save; the existing documented path, key order and trailing-newline guards still pass.
- README settings persistence section documents that saves are atomic.

## 0.1.19 - 2026-12-07

### Added

- Persisted settings that are rejected are now reported instead of silently replaced. On
  `session_start`, when `~/.pi/agent/extensions/autotalk/settings.json` exists but a field cannot be
  used, AutoTalk shows one `warning` notification naming each rejected field path, the value read
  and the fallback in use, for example
  `intervalSec: expected an integer from 5 to 120 seconds, got 3; using 10` and
  `deliveryMode: expected "followUp" or "steer", got "interrupt"; using "followUp"`.
- `lib/autotalk.ts` exposes `normalizeSettingsWithReport()` and `loadSettingsWithReport()` returning
  `{ settings, warnings }`; `normalizeSettings()` and `loadSettings()` keep their previous
  signatures and results.
- A truncated or otherwise unparsable settings file is reported in the same notification, so a
  damaged file is distinguishable from a missing one. A missing file stays silent, the session
  still starts with AutoTalk off, and the effective runtime defaults are unchanged.
- `tests/autotalk.test.mjs` and `tests/extension-registration.test.mjs` cover a rejected interval, a
  rejected delivery mode, the silent missing-file and valid-file cases, and the truncated file.
- README settings persistence section documents the new warning and its one-line format.

## 0.1.18 - 2026-12-05

### Fixed

- `/autotalk:settings` now rejects interval strings that are not plain decimal digits. The prompt
  previously ran them through `Number()`, so `0x10` silently configured 16 seconds and `1e1`
  configured 10; `+10`, `10.0`, `0b1010` and `1_0` were coerced or ignored instead of being
  refused. Such entries now keep the persisted and active interval and show the existing
  "Interval must be an integer from 5 to 120 seconds." warning. Real JSON numbers
  (`intervalSec` from `settings.json`) and integer-like decimal strings such as ` 10 ` and `007`
  are still accepted within the 5–120 range.
- `tests/autotalk.test.mjs` covers the accepted and rejected string forms, and
  `tests/extension-registration.test.mjs` drives `/autotalk:settings` with a hex entry to prove the
  warning, the unchanged timer and the untouched settings file.

## 0.1.17 - 2026-12-05

### Changed

- `npm run ci` now runs a required `npm run publish:guard`
  (`scripts/check-no-npm-token.mjs`), which fails when any file in
  `.github/workflows/` references `NPM_TOKEN` or `NODE_AUTH_TOKEN`, so a workflow
  cannot quietly reintroduce a long-lived npm token alongside Trusted Publishing.
- `tests/ci-workflows.test.mjs` fails when `package.json#scripts.ci` stops running
  `publish:guard`, and proves the guard exits non-zero on a token reference.
- README Development section lists all five `npm run ci` steps, including the new
  publish guard.

## 0.1.16 - 2026-12-04

### Changed

- README install section now shows a pinned npm install (`pi install npm:pi-autotalk@0.1.14`)
  and states that a version merged to `main` is not published until the maintainer dispatches
  `.github/workflows/auto-release.yml`; the inaccurate on-merge auto-release description in the
  Release section is corrected to the actual `workflow_dispatch` trigger.
- README Development section lists all four `npm run ci` steps in order (typecheck, test,
  `smoke:pi`, `pack:check`) and names `scripts/pi-sdk-smoke.mjs`, the smoke that spawns a real
  Pi host.
- README Package contents now matches `package.json#files`: the previously listed `tests/` is
  not published, and the published root documents are named.

## 0.1.15 - 2026-11-08

### Fixed

- Exercise AutoTalk's own invalid-interval handling in the Pi SDK smoke `error_path` case:
  the live harness now invokes `/autotalk:settings` with an out-of-range value, asserts the
  feature warning, and asserts invalid settings are not persisted. The Pi RPC parser check
  remains as a supplemental assertion, and a negative contract test fails when the feature
  warning is missing.
- Seed known-valid AutoTalk settings for the smoke `error_path` case so it no longer depends on
  the preceding `happy_path` host: the before-state is written explicitly, asserted against the
  expected seed, and a missing or wrong seed now fails `handled_error`.
- Require the `error_path` seed to be a settings file AutoTalk itself would accept (5-120s integer
  and a known delivery mode), so an unchanged but invalid starting file can no longer pass.
- Record the supplemental parser host as a session of `error_path`: its nonzero exit, timeout or
  spawn failure now fails `host_parse_error_supplemental` instead of being invisible.
- Record the actual `/autotalk:settings` interval exchange for `error_path` and require a matching
  `999` answer, so a warning emitted without the invalid request reaching AutoTalk's validation
  branch fails `handled_error` (negative contract test added).

## 0.1.14 - 2026-11-07

### Changed

- Verify compatibility with Pi SDK 1.5.0.

## 0.1.13 - 2026-11-02

### Changed

- Centralize settings persistence and status refresh for AutoTalk settings commands.

## 0.1.12 - 2026-10-18

### Changed

- Reuse the editor snapshot during an AutoTalk send tick to avoid a duplicate UI read.

## 0.1.11 - 2026-10-16

### Changed

- Verify compatibility with Pi SDK 1.2.0.

## 0.1.10 - 2026-10-12

### Changed

- Verify compatibility with Pi SDK 1.1.0.

## 0.1.8 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## Unreleased

## [0.1.9] - 2026-09-30

### Changed

- Update `@earendil-works/pi-*` dependencies to `0.99.1`.

## [0.1.7] - 2026-08-22

### Changed

- Merge the 2026-08-22 managed OSS dependency and maintenance PR batch.

### Changed

- Add Buy Me a Coffee sponsor button to README and native GitHub funding link via `.github/FUNDING.yml`.

All notable changes to this project will be documented in this file.

This project follows semantic versioning.

## [0.1.6] - 2026-08-04

### Changed

- Bump package version for the Discord release webhook verification.

## [0.1.5] - 2026-07-21

### Changed

- Bump package version to `0.1.5` for the patch release.

## [0.1.4] - 2026-07-04

### Fixed

- Publish pipeline: removed `registry-url` from `setup-node` in `.github/workflows/publish.yml`
  so `npm publish --provenance` uses the OIDC token for both provenance signing and HTTP
  authentication. Previously `NODE_AUTH_TOKEN` (set to GITHUB_TOKEN by setup-node) took
  precedence, causing `E404 PUT` even when npm Trusted Publisher was correctly configured.

## [0.1.3] - 2026-06-18

### Fixed

- Release pipeline recovery: `publish.yml` now runs `npm publish --provenance` so npm Trusted Publishing (GitHub Actions OIDC) authenticates correctly. Without provenance, auto-release could create tags and GitHub Releases while npm publish failed with `E404`.

### Changed

- Maintainer release docs (`docs/release.md`, README) now point maintainers at the post-release verification checklist for GitHub release state and npm `latest` after every version bump.

## [0.1.2] - 2026-06-06

### Fixed

- Auto-release workflow was added in 0.1.1 but version never changed in that commit, preventing npm publish. This release bumps the version so auto-release triggers and publishes to npm.

## [0.1.1] - 2026-06-03

### Changed

- Removed stale template docs (`examples.md`, `github-template.md`, `repository-settings.md`, `template-checklist.md`, `typescript.md`) that referenced non-existent files and commands.
- Updated README Package contents to reflect remaining docs.

## [0.1.0] - 2025-06-01

### Added

- Initial pi-autotalk MVP: timed AutoTalk brainstorming from the editor input.
- Commands: `/autotalk:on`, `/autotalk:off`, `/autotalk:mode`, `/autotalk:settings`.
- Settings persistence and validation.
- CI and npm Trusted Publishing workflow.
