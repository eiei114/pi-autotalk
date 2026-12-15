# Pi AutoTalk

[![CI](https://github.com/eiei114/pi-autotalk/actions/workflows/ci.yml/badge.svg)](https://github.com/eiei114/pi-autotalk/actions/workflows/ci.yml)
[![Auto Release](https://github.com/eiei114/pi-autotalk/actions/workflows/auto-release.yml/badge.svg)](https://github.com/eiei114/pi-autotalk/actions/workflows/auto-release.yml)
[![Publish](https://github.com/eiei114/pi-autotalk/actions/workflows/publish.yml/badge.svg)](https://github.com/eiei114/pi-autotalk/actions/workflows/publish.yml)
[![npm version](https://img.shields.io/npm/v/pi-autotalk.svg)](https://www.npmjs.com/package/pi-autotalk)
[![npm downloads](https://img.shields.io/npm/dm/pi-autotalk.svg)](https://www.npmjs.com/package/pi-autotalk)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Pi package](https://img.shields.io/badge/pi-package-purple.svg)](https://pi.dev/packages)
[![Trusted Publishing](https://img.shields.io/badge/npm-Trusted%20Publishing-blue.svg)](docs/release.md)
<a href="https://buymeacoffee.com/ekawano114m"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" width="217" height="60"></a>

> Timed AutoTalk for Pi: periodically send your editor thoughts to the agent for brainstorming.

Pi AutoTalk turns Pi's interactive editor into a lightweight thinking buffer. Turn it on, type rough notes or mutterings into the editor, and Pi periodically sends them back to the agent as an AutoTalk thought memo.

Status: **MVP implemented and locally dogfooded**. AutoTalk is always off by default and only runs after `/autotalk:on`.

## Why

Sometimes you do not want to craft a polished prompt. You want to think out loud, let the agent react, and keep moving. AutoTalk is for that mode:

- brainstorming while typing fragments
- talking through an idea before it becomes a task
- keeping momentum without repeatedly pressing submit
- asking Pi to reflect on your current train of thought

## What it does

When enabled, AutoTalk:

1. watches the interactive editor buffer;
2. waits until you have stopped typing for a short moment;
3. sends the full buffer on an interval;
4. wraps it in an `[AutoTalk]` thought-memo prefix;
5. clears the editor only if the text has not changed since it was read.

It is deliberately conservative. Slash commands are protected, enabled state is not persisted, and AutoTalk messages tell the agent not to edit files, run commands, or send external requests unless explicitly asked.

## Commands

| Command | Purpose |
|---|---|
| `/autotalk:on` | Start timed sending, clearing a pause. Does not immediately send existing editor text. |
| `/autotalk:off` | Stop timed sending and clear the AutoTalk footer status and editor widget. |
| `/autotalk:pause` | Suspend sending while keeping the interval, delivery mode and editor buffer. |
| `/autotalk:resume` | Resume sending after a pause, starting from a fresh 2s idle window. |
| `/autotalk:mode` | Select busy-agent delivery mode: `followUp` or `steer`. |
| `/autotalk:confirm` | Toggle the confirmation that asks before each memo send (off by default). |
| `/autotalk:settings` | Configure interval seconds, delivery mode, minimum words and memo template. |

## Tools

One agent-facing tool sits next to the commands. It is a **tool, not a slash command**: you
never type it, the agent calls it when you ask about what you are writing.

| Tool | Purpose |
|---|---|
| `autotalk_read_buffer` | Read the text currently in the Pi editor buffer, so "what are you typing?" is answered from the buffer instead of a pasted copy. |

A pull is deliberate and read-only:

- it never clears, edits or replaces the buffer, never writes the text to a file and never sends
  it anywhere except back in the tool result;
- it does not depend on AutoTalk being on, and it starts no timer, stops no timer and rewrites
  no status line, so a pull never consumes a memo the timer was about to send;
- it takes no arguments;
- it returns at most 8,000 characters (code points) of text, cut on a code-point boundary so an
  emoji at the bound is dropped whole and never split, with `truncated: true` when the buffer was
  longer than that;
- an empty editor returns empty text with `available: true`;
- a session without an interactive UI, or an editor that cannot be read, returns `available: false`
  with empty text and a one-line reason instead of an error, so a pull never fails a turn.

The result carries `text`, `length` (the code-point length of the returned text), `available` and
`truncated`.

## Behavior details

### Sending interval

- Default: `10` seconds.
- Allowed range: `5` to `120` seconds.
- Settings UI accepts only plain decimal digits. Forms such as `1e1`, `0x10`, `+10` or `10.0`
  are rejected with the range warning and the previous interval stays active, instead of being
  coerced to another number of seconds.

### Typing guard

AutoTalk skips a tick if the editor changed within the last 2 seconds. This avoids sending half-typed fragments at the exact moment you are still writing.

### Slash-command guard

If the editor starts with `/`, AutoTalk pauses for that tick and does not clear the editor. This prevents commands like `/autotalk:off`, `/reload`, or `/model` from being auto-sent as thought memos.

### Minimum words

A one-word fragment left in the editor is a draft, not a memo. `minWords` sets how many
whitespace-separated words a due memo needs before AutoTalk sends it:

- Default: `1`, which keeps the original behaviour (any non-empty editor text is sent).
- Allowed range: `1` to `50` words.
- Words are counted on the trimmed editor text, separated by any whitespace (spaces, tabs,
  newlines), so a two-line note counts as its words, not its lines.

Below the threshold, a due tick returns before doing anything: nothing is sent, the editor keeps
the fragment and no empty-editor continuation is armed. The text is reconsidered on the next
interval, so a single stray character simply waits until you have written more. The empty-editor
continuation prompt carries no memo text and is not gated by `minWords`.

`/autotalk:settings` asks for the minimum words together with the interval, the delivery mode and
the memo template, and accepts only plain decimal digits in the range, exactly like the interval
prompt.

### Safe clearing

After sending a non-empty buffer, AutoTalk clears the editor only if the editor still exactly matches the text that was sent. If you type more while a send is happening, the new text is preserved.

### Empty prompt

After sending a non-empty memo, AutoTalk can send a one-shot continuation prompt when the editor is empty:

```text
[AutoTalk]
The editor is empty. From the conversation so far, ask one question to think about next.
```

After that prompt, AutoTalk waits for another memo before sending a new continuation. Turning AutoTalk off and back on discards any pending continuation.

### Send confirmation

Asking before a send is opt-in and off by default: `/autotalk:confirm` toggles `confirmBeforeSend`
and writes it to `settings.json`, leaving the interval, the delivery mode and the running timers
in place. With it on, each due send opens `Send this AutoTalk memo?` with a one-line preview
of the memo (line breaks collapsed to spaces, at most 80 characters; a cut preview ends with `…`
and cuts on a code-point boundary, so an emoji at the bound is dropped whole rather than split)
and sends only when you confirm. Cancelling sends
nothing: the editor text, the pending follow-up state and the timers are untouched, and the next
interval asks again. The empty-editor continuation prompt is a fixed message, not your text, so it
is never confirmed. Turning the setting off restores the dialog-free send path exactly.

### Busy-agent delivery modes

When the agent is already responding:

- `followUp` queues the thought memo after the current work finishes.
- `steer` sends it as steering input for the current stream.

Use `followUp` for orderly logs. Use `steer` for live brainstorming and course correction.

### Failed sends

A send Pi refuses is reported, not swallowed: AutoTalk shows one warning line and keeps working —
the memo stays in the editor, the pending empty-editor continuation is not consumed and the next
interval tries again. The line names the cause, for example
`AutoTalk could not send the message: E_QUEUE: queue is full`, so a permanent problem (a delivery
mode Pi no longer accepts) reads differently from a transient one (a host that refused the queue).
The cause is collapsed to a single line and cut at 200 characters with a trailing `…`; when the
failure reports no usable message the line stays `AutoTalk could not send the message.`. The memo
text itself never appears in the warning.

### AutoTalk indicator

While AutoTalk is on, its state is shown in two places from one line, so the footer and the line
just above the editor never disagree: the footer status reads `AutoTalk on 10s followUp`, and the
same single line sits as a widget above the editor, next to the text you are writing. The widget
is display-only: it takes no focus, intercepts no keys and carries no editor text, so it never
changes what a send contains. Both surfaces are cleared by `/autotalk:off`, by the end of a
session and by the next session start, so a stale `AutoTalk on` line cannot outlive the run it
belonged to.

### Pause

`/autotalk:pause` suspends sending without turning AutoTalk off. The enabled state, the
interval, the delivery mode and the editor buffer are all kept, so nothing you typed during the
pause is lost or sent. While paused both surfaces read `AutoTalk paused` instead of
`AutoTalk on 10s followUp`.

`/autotalk:resume` clears the pause and restarts the timers from a fresh idle window, so the first
send waits the documented 2 seconds rather than firing immediately. A memo typed during the pause
is then sent once you have stopped typing.

Pause is session-scoped, exactly like the enabled state: `/autotalk:pause` never writes
`settings.json`, and `/autotalk:on`, `/autotalk:off`, session end and the next session start all
clear it.

`/autotalk:on` from the paused state clears the pause together with a fresh idle window, so the
footer returns to the normal `AutoTalk on 10s followUp` line and the next tick can send again. The
command says which case applied: `AutoTalk is on. The pause is cleared.` when it ended a pause, and
`AutoTalk is already on.` when AutoTalk was already on and unpaused, which leaves the timers
running rather than restarting the idle window. `/autotalk:pause` while already paused,
`/autotalk:resume` while not paused, and `/autotalk:pause` while AutoTalk is off each report the
current state instead of failing.

## AutoTalk message format

Non-empty editor text is sent like this:

```text
[AutoTalk]
This is an automatically sent user thought memo.
Expand the ideas, organize the key points, and ask one follow-up question.
Unless explicitly requested, do not edit files, run commands, or send external messages.

--- Thought memo ---
{editor text}
```

The three instruction lines are the `expand` **memo template**, and it is the default. A
`memoTemplate` setting picks one of three closed options:

| `memoTemplate` | Instruction lines |
|---|---|
| `expand` (default) | `Expand the ideas, organize the key points, and ask one follow-up question.` |
| `summarise` | `Summarise the ideas into the key points, and ask one follow-up question.` |
| `japanese` | The same header and safety lines in Japanese, plus `アイデアを広げ、要点を整理して、フォローアップの質問を1つしてください。` |

The `[AutoTalk]` tag line, the blank line, the `--- Thought memo ---` marker and the editor text
below it are byte-identical for all three templates: only the instruction sentences change, so
the tag and the memo marker stay stable in a transcript. `/autotalk:settings` asks for the
template together with the interval, the delivery mode and the minimum words, and reports the
saved value. A hand-edited `settings.json` naming anything else keeps `expand` and reports one
warning line naming the field, the value that was read and the fallback in use.

## Settings persistence

AutoTalk persists the interval, the delivery mode, the send-confirmation toggle, the minimum
word count and the memo template globally at:

```text
~/.pi/agent/extensions/autotalk/settings.json
```

Example:

```json
{
  "intervalSec": 10,
  "deliveryMode": "followUp",
  "confirmBeforeSend": false,
  "minWords": 1,
  "memoTemplate": "expand"
}
```

A file written by an older version (no `memoTemplate`, before that no `minWords`, and before that
no `confirmBeforeSend`) still loads: each missing key takes its documented default instead of
being reported as invalid.

The enabled/disabled state is **never persisted**. Every Pi session starts with AutoTalk off, and
the pause is never persisted either: `/autotalk:pause` does not write this file, and every session
starts unpaused.

A value that falls outside this contract never breaks startup. If `settings.json` exists but a
field cannot be used, AutoTalk keeps the documented fallback and reports one warning line per
rejected field when the session starts, naming the field, the value that was read and the fallback
in use:

```text
AutoTalk used fallbacks for persisted settings:
intervalSec: expected an integer from 5 to 120 seconds, got 3; using 10
```

A missing file is the normal first-run state and stays silent, and a file that does not parse is
reported the same way, so a damaged settings file is distinguishable from an absent one.

AutoTalk writes this file atomically: the settings go to a sibling temporary file that is renamed
over `settings.json`, so an interrupted session (a kill, a crash or a full disk) leaves either the
previous file or the new one. The interval and delivery mode you chose survive, and a failed save
reports `Could not save AutoTalk settings. No changes applied.` instead of changing the file.

## Install

### From npm

```bash
pi install npm:pi-autotalk
```

To pin a version you have tested, pass it exactly. Pi does not re-check an
exact pinned version against the registry on start or `/reload`:

```bash
pi install npm:pi-autotalk@0.4.4
```

`0.4.4` is the version npm publishes today; `npm view pi-autotalk version`
prints the current one. Pin a published version, not the version in
`package.json`: a version merged to `main` is not published by that merge.
Releasing is a manual maintainer step that dispatches
`.github/workflows/auto-release.yml` on `main`, so this repository can be ahead
of npm.

### From GitHub

```bash
pi install git:github.com/eiei114/pi-autotalk
```

### Local development install

Clone this repository next to your Pi project (or anywhere on disk), then add a
relative path to that checkout in your project `.pi/settings.json`:

```json
{
  "packages": [
    "../pi-autotalk"
  ]
}
```

Adjust the relative path to match where you cloned the repo.

After editing settings, reload Pi:

```text
/reload
```

## Quick start

```text
/autotalk:on
```

Type a thought into the editor and stop typing. After the configured interval, Pi will receive it as an AutoTalk thought memo.

Useful commands:

```text
/autotalk:settings
/autotalk:mode
/autotalk:confirm
/autotalk:pause
/autotalk:resume
/autotalk:off
```

## Package contents

| Path | Purpose |
|---|---|
| `extensions/index.ts` | Pi extension entrypoint and command/tool/timer wiring. |
| `lib/autotalk.ts` | Settings validation, persistence, and message/buffer-read helpers. |
| `docs/` | Release and publishing docs. |
| `README.md`, `LICENSE`, `CHANGELOG.md`, `SECURITY.md` | Package documentation, licence, changelog and security policy. |

`npm run pack:check` (`npm pack --dry-run`) prints the published tarball: these
paths plus `package.json`. `tests/`, `scripts/` and `.github/` stay in the
repository and are not published.

## Development

```bash
npm install
npm run ci
```

`npm run ci` runs five steps in this order:

1. `npm run typecheck` — `tsc --noEmit`
2. `npm test` — `node --test tests/*.test.mjs`
3. `npm run smoke:pi` — `node scripts/pi-sdk-smoke.mjs`, which spawns the real Pi
   CLI pinned in `devDependencies`, drives AutoTalk through it and asserts the
   behaviour; add `--update-curated-report` to refresh the committed
   `docs/verification/pi-sdk-smoke.json`
4. `npm run pack:check` — `npm pack --dry-run`, printing the tarball contents the
   Package contents table above lists
5. `npm run publish:guard` — `node scripts/check-no-npm-token.mjs`, which fails
   when any workflow in `.github/workflows/` references `NPM_TOKEN` or
   `NODE_AUTH_TOKEN`. Publishing uses npm Trusted Publishing (OIDC) and takes no
   long-lived token; see `docs/release.md`.

On pull requests, CI also runs `npm run version:check` to validate optional version bumps (semver must increase; `CHANGELOG.md` is required when the version changes). Before opening a PR that bumps `package.json#version`, run:

```bash
BASE_REF=origin/main npm run version:check
```

On PowerShell:

```powershell
$env:BASE_REF = "origin/main"; npm run version:check
```

## Security and privacy

AutoTalk intentionally sends editor contents to the active Pi agent. Treat it like an auto-submit feature.

Safety choices in the MVP:

- starts disabled on every launch;
- requires explicit `/autotalk:on`;
- never persists enabled state or the pause;
- skips a tick while the editor begins with `/`;
- skips a memo shorter than the configured `minWords` (default `1`);
- does not clear the editor if new text appeared during send;
- frames messages as thought memos, not direct execution requests;
- accepts no free-form prompt text: `memoTemplate` is a closed three-value choice, so a memo can
  never become an arbitrary instruction to the agent;
- asks the agent not to edit files, run commands, or send external requests unless explicitly requested;
- exposes the buffer to the agent only through the read-only `autotalk_read_buffer` tool, which
  never clears, edits or sends the buffer and works whether or not AutoTalk is on.

Pi packages can execute code with your local permissions. Review extensions before installing third-party packages.

For vulnerability reporting, see [`SECURITY.md`](SECURITY.md).

## Release

This package uses npm Trusted Publishing (OIDC). No `NPM_TOKEN` is required.

Releasing is manual and maintainer-dispatched. `.github/workflows/auto-release.yml` runs on `workflow_dispatch` on `main`: for a `package.json` version that has no `v*` tag yet it creates the tag and GitHub release, then dispatches `.github/workflows/publish.yml` to publish to npm.

Maintainer flow:

```bash
npm version patch   # or minor/major — updates package.json, package-lock.json (if present), creates a git commit and tag by default
git push origin main
```

You can also bump `version` in `package.json` in a PR; the merge does not publish it — after merge, dispatch the Release (manual) workflow to tag and publish.

After merge, run the [post-release verification checklist](docs/release.md#post-release-verification-checklist) in `docs/release.md` to confirm the GitHub tag/release, Publish Package workflow, and npm `latest` all match the new version. A green auto-release run alone is not proof npm received the package.

See [`docs/release.md`](docs/release.md) for setup, recovery, and verification details.

## Links

- npm: https://www.npmjs.com/package/pi-autotalk
- GitHub: https://github.com/eiei114/pi-autotalk
- Issues: https://github.com/eiei114/pi-autotalk/issues

## License

MIT
[![Join dotfield.xyz on Discord](https://img.shields.io/badge/Join%20dotfield.xyz%20on%20Discord-5865F2?logo=discord&logoColor=white)](https://discord.gg/4945dXZVW5)