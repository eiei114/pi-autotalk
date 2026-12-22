# pi-autotalk Roadmap

## Current Status: MVP ✅

pi-autotalk 0.7.1 (`package.json`) is a working MVP that has been locally dogfooded.
Core functionality is solid; it is not a production service, and the package ships as an
opt-in Pi extension that stays off until `/autotalk:on`. The npm registry serves
0.4.4 (`npm view pi-autotalk version`), so `main` is ahead of the published package: a
merge to `main` is not a publish, and the release is a manual `workflow_dispatch` of
`.github/workflows/auto-release.yml`.

## Completed

Every item below is on `main` and names the file or test that proves it.

- [x] Timed editor watching with configurable interval (5–120s) — `extensions/index.ts`,
  `lib/autotalk.ts` (`MIN_INTERVAL_SEC` / `MAX_INTERVAL_SEC`)
- [x] Typing guard (2s idle before send) — `lib/autotalk.ts` (`IDLE_BEFORE_SEND_MS`),
  `extensions/index.ts` (tick gate)
- [x] Slash-command guard (preserves `/` commands) —
  `tests/extension-registration.test.mjs` (`a due tick preserves slash commands and still
  sends ordinary editor text`)
- [x] Safe editor clearing (only if unchanged during send) —
  `tests/extension-registration.test.mjs` (`a successful send preserves an editor draft
  replaced during delivery`)
- [x] Editor-snapshot reuse on a due tick (no duplicate UI read) —
  `tests/extension-registration.test.mjs` (`a due send reuses the editor snapshot from the
  change check`)
- [x] Empty-prompt mode (single "ask one question" continuation), gated on a new memo per
  enable cycle — `lib/autotalk.ts` (`formatEmptyPrompt`),
  `tests/extension-registration.test.mjs` (`empty-editor follow-ups require a new memo in
  the current enable cycle`)
- [x] Two busy-agent delivery modes: `followUp` and `steer` —
  `tests/extension-registration.test.mjs` (`a due send while busy forwards followUp` /
  `... forwards steer`)
- [x] Failed timer deliveries retry on a later tick instead of dropping the buffer —
  `extensions/index.ts`, `tests/extension-registration.test.mjs` (`a failed timer send
  retries the memo on a later tick` / `... the empty follow-up on a later tick`)
- [x] A failed timer delivery says why it failed in one bounded line, keeping the memo out of the
  warning and the previous text when the error reports no cause —
  `lib/autotalk.ts` (`formatDeliveryFailure`, `cutCodePoints`, `toSingleLine`),
  `tests/extension-registration.test.mjs` (`a failed timer send reports an Error message` /
  `... an error code and message` / `... keeps the existing warning` /
  `... keeps a multi-line cause on one bounded line`), `tests/autotalk.test.mjs`
  (`formatDeliveryFailure reports the cause in one bounded line or keeps the old text`)
- [x] A failed settings save leaves the active timer, delivery mode and footer unchanged —
  `tests/extension-registration.test.mjs` (`a failed settings save preserves the active
  timer, delivery mode, and footer`)
- [x] Settings persistence (`~/.pi/agent/extensions/autotalk/settings.json`) — `lib/autotalk.ts`
  (`getSettingsPath`, `loadSettings`, `saveSettings`)
- [x] Settings are written atomically, so an interrupted save cannot truncate the file and reset
  the interval — `lib/autotalk.ts` (`saveSettings` writes a sibling temporary file and renames it),
  `tests/autotalk.test.mjs` (`saveSettings replaces settings.json through a sibling temporary file
  and rename` / `a save interrupted at the replace step keeps the previous settings.json
  byte-for-byte`)
- [x] Enabled state never persisted (starts off every session) — `extensions/index.ts`
- [x] Seven slash commands: `/autotalk:on`, `:off`, `:pause`, `:resume`, `:mode`, `:confirm`,
  `:settings` —
  `extensions/index.ts` (`registerCommand`), `tests/extension-registration.test.mjs`
  (`extension registers AutoTalk commands`)
- [x] Per-session pause: `/autotalk:pause` suspends sending while keeping the interval, delivery
  mode and editor buffer, and `/autotalk:resume` restarts from a fresh 2s idle window. Pause is
  session-scoped (never written to `settings.json`, cleared by `/autotalk:off` and
  `session_start`), and the footer reads `AutoTalk paused` — `extensions/index.ts`
  (`paused`, `pause`, `resume`, tick gate), `tests/extension-registration.test.mjs`
  (`/autotalk:pause stops sends ...`, `/autotalk:resume restarts the timers from a fresh idle
  window`, `pause and resume report the existing state instead of erroring`, `pause does not
  survive /autotalk:off or a new session`)
- [x] CI with TypeScript typecheck, unit tests, the Pi SDK smoke and `npm pack --dry-run` —
  `package.json` (`ci` script), `.github/workflows/ci.yml`
- [x] Version-bump PR guard: a bumped version must be semver-increasing, carry a matching
  `CHANGELOG.md` entry, and a major bump needs explicit approval —
  `scripts/check-version-bump.mjs`, `npm run version:check` in `.github/workflows/ci.yml`
  (pull_request only)
- [x] npm Trusted Publishing (GitHub Actions OIDC, no token secret) —
  `.github/workflows/publish.yml`, documented in `docs/release.md`
- [x] Release is a deliberate manual step, not a merge side effect: a bumped version merged to
  `main` is not published until `.github/workflows/auto-release.yml` is dispatched, and a
  green auto-release run is not proof npm received the package — `docs/release.md`
  (Model, Post-release verification checklist)
- [x] Pi SDK smoke runs a real Pi host at the pinned `1.7.0` devDependencies and records its
  cases in `docs/verification/pi-sdk-smoke.json` — `scripts/pi-sdk-smoke.mjs` (`npm run
  smoke:pi`), `tests/curated-report.test.mjs` (report matches the `package.json` pins)
- [x] Agent-triggered pull: `autotalk_read_buffer` is a read-only `pi.registerTool` tool that
  returns the current editor buffer on demand (e.g. "what are you typing?"), bounded at 8,000
  code points with `truncated: true`, and `available: false` plus a one-line reason when there is
  no UI or the read fails — `extensions/index.ts` (`registerTool`, `readBufferForTool`),
  `lib/autotalk.ts` (`BUFFER_TOOL_NAME`, `BUFFER_TEXT_MAX_LENGTH`, `takeCodePoints`,
  `buildEditorBufferRead`, `formatBufferReadFailure`), `tests/extension-registration.test.mjs`
  (`extension registers the read-only buffer tool ...`, `a buffer call returns the editor text
  ...`, `a session without a UI reads as unavailable ...`, `a failing editor read reports why ...`,
  `a buffer longer than the bound is cut to 8000 code points ...`, `a buffer call leaves the editor
  buffer byte-identical ...`, `a buffer pull does not touch the timer path ...`),
  `tests/autotalk.test.mjs` (`takeCodePoints ...`, `buildEditorBufferRead ...`)
- [x] Dependabot configured for weekly grouped updates — `.github/dependabot.yml`
- [x] Dependency audit clean for the shipped tree (`npm audit --omit=dev` reports 0
  vulnerabilities; the package has no runtime dependencies). The dev-only tree still carries
  transitive advisories through `@earendil-works/pi-coding-agent`; they are not shipped and
  are resolved by that package's own releases, not here.

## Short-term (next 1–2 releases)

- [ ] **AutoTalk indicator**: Show "AutoTalk is ON" in a more visible widget (e.g., editor
  header or footer badge) rather than only the status line. Not implemented — `extensions/index.ts`
  only calls `ctx.ui.setStatus("autotalk", ...)`; there is no widget call.
- [x] **Send confirmation**: `/autotalk:confirm` toggles the opt-in `confirmBeforeSend` setting
  (off by default), and a due send then asks before sending with a newlines-collapsed preview of
  the first 80 characters — `lib/autotalk.ts` (`confirmBeforeSend`, `formatMemoPreview`),
  `extensions/index.ts` (`tick`, `toggleConfirmBeforeSend`). Cancelling sends nothing; the
  empty-editor continuation is never confirmed.

## Medium-term

- [ ] **Multiple thought-memo templates**: Let users choose or customize the AutoTalk prefix
  message via a settings file or command. Not implemented — `lib/autotalk.ts` has a single
  fixed `AUTOTALK_PREFIX`.
- [x] **Word-count threshold**: `minWords` (default `1`, range `1`-`50`) gates a due tick, so a
  fragment below the threshold is left in the editor and never sent as a memo — `lib/autotalk.ts`
  (`minWords`, `normalizeMinWords`, `countWords`), `extensions/index.ts` (`tick`, `openSettings`).
  The empty-editor continuation has no memo text and is not gated.
- [ ] **Message styling**: Support sending structured content (code blocks, lists) rather
  than plain text only. Not implemented — the editor buffer is sent as plain text.

## Long-term / Exploratory

- [ ] **Multi-buffer support**: Watch multiple open editor buffers or files. Not implemented —
  the watcher reads a single `getEditorText()`.
- [ ] **Voice-to-text integration**: Transcribe microphone input through a local STT engine
  and pipe into AutoTalk. Not implemented.
- [ ] **Session summaries**: Periodically send a compact thought-memo summarizing the recent
  conversation context. Not implemented — the memo is the editor buffer only.
- [ ] **Rate-limit-aware backoff**: If the agent is busy for an extended period, reduce send
  frequency rather than queuing indefinitely. Not implemented — a busy agent keeps the
  configured interval and uses the selected delivery mode.

## Non-goals

- Persistent enabled state across sessions (by design — safety choice)
- Sending while the editor starts with `/` (by design — command protection)
- File-system or network access from AutoTalk messages (by design — agent instruction)

---

*Last updated: 2026-12-15*
