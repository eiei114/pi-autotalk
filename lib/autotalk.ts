import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export type DeliveryMode = "followUp" | "steer";

/** The instruction set AutoTalk asks the agent to follow for a thought memo. */
export type MemoTemplate = "expand" | "summarise" | "japanese";

export const DELIVERY_MODE_OPTIONS: readonly DeliveryMode[] = ["followUp", "steer"];
export const MEMO_TEMPLATE_OPTIONS: readonly MemoTemplate[] = ["expand", "summarise", "japanese"];
export const DEFAULT_MEMO_TEMPLATE: MemoTemplate = "expand";
export const AUTOTALK_PREFIX = "[AutoTalk]";
/** The marker line every memo carries, so the memo body stays recognisable in a transcript. */
export const THOUGHT_MEMO_MARKER = "--- Thought memo ---";

export interface AutoTalkSettings {
  intervalSec: number;
  deliveryMode: DeliveryMode;
  /** Ask for a confirmation before a timed send; off by default so nothing changes until opted in. */
  confirmBeforeSend: boolean;
  /**
   * Smallest number of whitespace-separated words a due memo needs before it is sent.
   * `1` (the default) keeps the original behaviour: any non-empty editor text is sent.
   */
  minWords: number;
  /**
   * Which instruction set a thought memo carries. `expand` (the default) keeps the original
   * wording, so a settings file written before this setting still sends the same memo.
   */
  memoTemplate: MemoTemplate;
}

export const DEFAULT_INTERVAL_SEC = 10;
export const MIN_INTERVAL_SEC = 5;
export const MAX_INTERVAL_SEC = 120;
export const DEFAULT_MIN_WORDS = 1;
export const MIN_WORDS = 1;
export const MAX_WORDS = 50;
export const IDLE_BEFORE_SEND_MS = 2_000;
export const WATCH_EDITOR_MS = 250;

export const DEFAULT_SETTINGS: AutoTalkSettings = {
  intervalSec: DEFAULT_INTERVAL_SEC,
  deliveryMode: "followUp",
  confirmBeforeSend: false,
  minWords: DEFAULT_MIN_WORDS,
  memoTemplate: DEFAULT_MEMO_TEMPLATE,
};

/** Longest preview the send confirmation dialog shows for one memo. */
export const MEMO_PREVIEW_MAX_LENGTH = 80;

/** The warning AutoTalk shows when a failed send reports no usable cause. */
export const DELIVERY_FAILURE_FALLBACK = "AutoTalk could not send the message.";

/** Fixed prefix of the cause-bearing warning, so the line stays recognisable. */
export const DELIVERY_FAILURE_PREFIX = "AutoTalk could not send the message:";

/**
 * Longest delivery-failure warning AutoTalk shows, prefix included.
 * The bound covers the whole line so one notification never wraps or floods the transcript.
 */
export const DELIVERY_FAILURE_MAX_LENGTH = 200;

/** Path to the global AutoTalk settings JSON file under `~/.pi`. */
export function getSettingsPath(): string {
  return join(homedir(), ".pi", "agent", "extensions", "autotalk", "settings.json");
}

/** Returns true when `value` is a supported AutoTalk delivery mode. */
export function isDeliveryMode(value: unknown): value is DeliveryMode {
  return value === "followUp" || value === "steer";
}

/** Returns true when `value` is a supported auto-talk memo template. */
export function isMemoTemplate(value: unknown): value is MemoTemplate {
  return value === "expand" || value === "summarise" || value === "japanese";
}

/**
 * Normalized settings plus one human-readable line per persisted value that was rejected.
 * Every warning names the field path, the value that was read and the fallback that is used,
 * so a hand-edited settings file is reported instead of silently replaced.
 */
export interface AutoTalkSettingsReport {
  settings: AutoTalkSettings;
  warnings: string[];
}

/** Renders a rejected persisted value the way it appeared in the file. */
function formatRejectedValue(value: unknown): string {
  let rendered: string;
  try {
    rendered = JSON.stringify(value) ?? String(value);
  } catch {
    rendered = String(value);
  }
  return rendered.length > 80 ? `${rendered.slice(0, 80)}...` : rendered;
}

/** Coerces unknown persisted settings into a valid `AutoTalkSettings` object. */
export function normalizeSettings(value: unknown): AutoTalkSettings {
  return normalizeSettingsWithReport(value).settings;
}

/** Coerces persisted settings and reports every value that was replaced by a fallback. */
export function normalizeSettingsWithReport(value: unknown): AutoTalkSettingsReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {
      settings: { ...DEFAULT_SETTINGS },
      warnings: [
        `settings: expected a JSON object, got ${formatRejectedValue(value)}; using defaults`,
      ],
    };
  }

  const candidate = value as {
    intervalSec?: unknown;
    deliveryMode?: unknown;
    confirmBeforeSend?: unknown;
    minWords?: unknown;
    memoTemplate?: unknown;
  };
  const warnings: string[] = [];

  const intervalSec = normalizeInterval(candidate.intervalSec);
  if (intervalSec === undefined && "intervalSec" in candidate) {
    warnings.push(
      `intervalSec: expected an integer from ${MIN_INTERVAL_SEC} to ${MAX_INTERVAL_SEC} seconds, ` +
        `got ${formatRejectedValue(candidate.intervalSec)}; using ${DEFAULT_SETTINGS.intervalSec}`,
    );
  }

  const deliveryMode = isDeliveryMode(candidate.deliveryMode)
    ? candidate.deliveryMode
    : DEFAULT_SETTINGS.deliveryMode;
  if (!isDeliveryMode(candidate.deliveryMode) && "deliveryMode" in candidate) {
    warnings.push(
      `deliveryMode: expected ${DELIVERY_MODE_OPTIONS.map((mode) => `"${mode}"`).join(" or ")}, ` +
        `got ${formatRejectedValue(candidate.deliveryMode)}; ` +
        `using "${DEFAULT_SETTINGS.deliveryMode}"`,
    );
  }

  const confirmBeforeSend =
    typeof candidate.confirmBeforeSend === "boolean"
      ? candidate.confirmBeforeSend
      : DEFAULT_SETTINGS.confirmBeforeSend;
  if (typeof candidate.confirmBeforeSend !== "boolean" && "confirmBeforeSend" in candidate) {
    warnings.push(
      `confirmBeforeSend: expected true or false, ` +
        `got ${formatRejectedValue(candidate.confirmBeforeSend)}; ` +
        `using ${DEFAULT_SETTINGS.confirmBeforeSend}`,
    );
  }

  const minWords = normalizeMinWords(candidate.minWords);
  if (minWords === undefined && "minWords" in candidate) {
    warnings.push(
      `minWords: expected an integer from ${MIN_WORDS} to ${MAX_WORDS} words, ` +
        `got ${formatRejectedValue(candidate.minWords)}; using ${DEFAULT_SETTINGS.minWords}`,
    );
  }

  const memoTemplate = isMemoTemplate(candidate.memoTemplate)
    ? candidate.memoTemplate
    : DEFAULT_SETTINGS.memoTemplate;
  if (!isMemoTemplate(candidate.memoTemplate) && "memoTemplate" in candidate) {
    warnings.push(
      `memoTemplate: expected ${MEMO_TEMPLATE_OPTIONS.map((template) => `"${template}"`).join(", ")}, ` +
        `got ${formatRejectedValue(candidate.memoTemplate)}; ` +
        `using "${DEFAULT_SETTINGS.memoTemplate}"`,
    );
  }

  return {
    settings: {
      intervalSec: intervalSec ?? DEFAULT_SETTINGS.intervalSec,
      deliveryMode,
      confirmBeforeSend,
      minWords: minWords ?? DEFAULT_SETTINGS.minWords,
      memoTemplate,
    },
    warnings,
  };
}

/**
 * Plain decimal digits, the only string form the settings prompt accepts.
 * `Number()` is deliberately not used as the string parser: it also accepts `0x10`, `1e1`,
 * `+10` and `10.0`, which would silently apply an unexpected number of seconds.
 */
const DECIMAL_INTEGER_PATTERN = /^[0-9]+$/;

/** Parses an interval in seconds; returns `undefined` when out of range or invalid. */
export function normalizeInterval(value: unknown): number | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!DECIMAL_INTEGER_PATTERN.test(trimmed)) return undefined;
    return normalizeInterval(Number(trimmed));
  }

  if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
  if (value < MIN_INTERVAL_SEC || value > MAX_INTERVAL_SEC) return undefined;
  return value;
}

/**
 * Parses a minimum word count; returns `undefined` when out of range or invalid.
 * It reads string input exactly like `normalizeInterval`, so the settings prompt accepts only
 * plain decimal digits and a persisted value must survive the same range check.
 */
export function normalizeMinWords(value: unknown): number | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!DECIMAL_INTEGER_PATTERN.test(trimmed)) return undefined;
    return normalizeMinWords(Number(trimmed));
  }

  if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
  if (value < MIN_WORDS || value > MAX_WORDS) return undefined;
  return value;
}

/**
 * Counts whitespace-separated words in editor text, the unit `minWords` is measured in.
 * Text that is empty or only whitespace counts as `0`, so a blank buffer is never above a
 * threshold of `1`.
 */
export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/).length;
}

/** Loads settings from disk, falling back to defaults when the file is missing or invalid. */
export async function loadSettings(path = getSettingsPath()): Promise<AutoTalkSettings> {
  return (await loadSettingsWithReport(path)).settings;
}

/**
 * Loads settings from disk and reports what could not be used.
 * A missing file is the normal first-run state and stays silent; an unreadable, truncated or
 * rejected-persisted-value file produces one warning line per problem.
 */
export async function loadSettingsWithReport(
  path = getSettingsPath(),
): Promise<AutoTalkSettingsReport> {
  const file = basename(path);
  let text: string;

  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { settings: { ...DEFAULT_SETTINGS }, warnings: [] };
    }
    const code = (error as NodeJS.ErrnoException)?.code ?? "an unreadable file";
    return {
      settings: { ...DEFAULT_SETTINGS },
      warnings: [`${file}: expected a readable file, got ${code}; using defaults`],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      settings: { ...DEFAULT_SETTINGS },
      warnings: [`${file}: expected valid JSON, got a file that does not parse; using defaults`],
    };
  }

  return normalizeSettingsWithReport(parsed);
}

/**
 * The file operations `saveSettings` needs. They are injectable so a test can interrupt the
 * replace step and prove the settings already on disk survive; production always uses the real
 * `node:fs/promises` functions.
 */
export interface AutoTalkSettingsWriter {
  writeFile(path: string, data: string, encoding: "utf8"): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

const defaultSettingsWriter: AutoTalkSettingsWriter = { writeFile, rename, unlink };

/**
 * Persists settings as formatted JSON, creating parent directories when needed.
 *
 * The live file is never written in place: the bytes go to a sibling temporary file that is
 * renamed over `settings.json`, so an interrupted save (kill, crash, full disk) leaves either the
 * previous file or the new one, never a truncated file that the next launch would silently
 * replace with the defaults. The temporary file is removed when the replace fails, and the
 * existing `settings.json` is never deleted as a fallback.
 */
export async function saveSettings(
  settings: AutoTalkSettings,
  path = getSettingsPath(),
  writer: AutoTalkSettingsWriter = defaultSettingsWriter,
): Promise<void> {
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;

  await mkdir(dirname(path), { recursive: true });
  try {
    await writer.writeFile(tempPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
    await writer.rename(tempPath, path);
  } catch (error) {
    try {
      await writer.unlink(tempPath);
    } catch {
      // The temporary file was never created or is already gone; the save error is the one to report.
    }
    throw error;
  }
}

/** Prefixes AutoTalk prompt bodies with the shared `[AutoTalk]` tag line. */
export function withAutoTalkPrefix(body: string): string {
  return `${AUTOTALK_PREFIX}
${body}`;
}

/**
 * The instruction sentences each memo template sends.
 * `expand` is the original wording and is never reworded; the alternates change what the agent is
 * asked to do and nothing else, so the `[AutoTalk]` tag, the memo marker and the editor text stay
 * byte-identical across all three.
 */
const MEMO_TEMPLATE_BODIES: Record<MemoTemplate, string> = {
  expand: `This is an automatically sent user thought memo.
Expand the ideas, organize the key points, and ask one follow-up question.
Unless explicitly requested, do not edit files, run commands, or send external messages.`,
  summarise: `This is an automatically sent user thought memo.
Summarise the ideas into the key points, and ask one follow-up question.
Unless explicitly requested, do not edit files, run commands, or send external messages.`,
  japanese: `これは自動送信されたユーザーの思考メモです。
アイデアを広げ、要点を整理して、フォローアップの質問を1つしてください。
明示的に指示されない限り、ファイルの編集、コマンドの実行、外部へのメッセージ送信は行わないでください。`,
};

/**
 * Wraps editor text in the AutoTalk thought-memo prompt sent to the agent.
 * `template` selects the instruction sentences; an unexpected value at runtime falls back to the
 * default template instead of sending a memo without instructions.
 */
export function formatThoughtMemo(
  text: string,
  template: MemoTemplate = DEFAULT_MEMO_TEMPLATE,
): string {
  const body = MEMO_TEMPLATE_BODIES[template] ?? MEMO_TEMPLATE_BODIES[DEFAULT_MEMO_TEMPLATE];
  return withAutoTalkPrefix(`${body}

${THOUGHT_MEMO_MARKER}
${text}`);
}

/**
 * Collapses editor text into the one-line preview the send confirmation shows.
 * Line breaks (`\r\n`, `\n`, a lone `\r`, U+2028 and U+2029) become single spaces. Text longer than
 * `MEMO_PREVIEW_MAX_LENGTH` is cut to that length including a trailing `…`, so a multi-line draft
 * still fits one dialog line and a shortened preview is visibly not the whole memo. The cut goes
 * through `cutCodePoints`, so an emoji at the bound is dropped whole instead of leaving a lone
 * surrogate for the dialog to render.
 */
export function formatMemoPreview(text: string): string {
  const singleLine = text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ").trim();
  return cutCodePoints(singleLine, MEMO_PREVIEW_MAX_LENGTH);
}

/**
 * Collapses every whitespace run, line breaks included, into one space and trims the ends.
 * A host error message may span lines; a notification line cannot.
 */
export function toSingleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Cuts `text` to at most `maxLength` UTF-16 units without splitting a surrogate pair, and marks a
 * shortened text with a trailing `…`.
 * `slice()` is deliberately not used here: a cut between an emoji's two units leaves a lone
 * surrogate, which no renderer can draw.
 */
export function cutCodePoints(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;

  // One unit is kept for the trailing `…`.
  let cut = text.slice(0, Math.max(0, maxLength - 1));
  const lastUnit = cut.charCodeAt(cut.length - 1);
  // A high surrogate left at the end has lost its partner, so it is dropped with the cut.
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/**
 * Reads the cause a thrown value reports: its `message`, prefixed by its `code` when the error
 * carries one as a string.
 * Any other thrown value (a string, a number, `null`, a bare object) reports no cause, so the
 * caller falls back to the unchanged warning text.
 */
function readFailureCause(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;

  const record = error as { message?: unknown; code?: unknown };
  const message = typeof record.message === "string" ? toSingleLine(record.message) : "";
  const code = typeof record.code === "string" ? toSingleLine(record.code) : "";
  if (message === "") return code === "" ? undefined : code;
  return code === "" ? message : `${code}: ${message}`;
}

/**
 * Builds the one-line warning for a failed timer send.
 * With a readable cause the line keeps the fixed prefix and appends it, collapsed to one line and
 * cut inside `DELIVERY_FAILURE_MAX_LENGTH`; with no readable cause the original warning text is
 * returned unchanged. The sent text is never folded in: the editor contents are the user's and the
 * warning goes to the UI transcript.
 */
export function formatDeliveryFailure(error: unknown): string {
  const cause = readFailureCause(error);
  if (cause === undefined) return DELIVERY_FAILURE_FALLBACK;
  return cutCodePoints(`${DELIVERY_FAILURE_PREFIX} ${cause}`, DELIVERY_FAILURE_MAX_LENGTH);
}

/** Returns the one-shot empty-editor continuation prompt. */
export function formatEmptyPrompt(): string {
  return withAutoTalkPrefix(
    "The editor is empty. From the conversation so far, ask one question to think about next.",
  );
}

/** Stable name of the tool the agent calls to pull the current editor buffer. */
export const BUFFER_TOOL_NAME = "autotalk_read_buffer";

/**
 * Longest buffer text the read tool returns, counted in code points.
 * The bound keeps one pull inside a single tool result: a longer buffer is cut and flagged, never
 * sent whole.
 */
export const BUFFER_TEXT_MAX_LENGTH = 8_000;

/** Longest one-line reason the read tool reports when the buffer is unavailable. */
export const BUFFER_REASON_MAX_LENGTH = 200;

/** The reason reported when the session has no interactive editor to read. */
export const BUFFER_NO_UI_REASON =
  "This session has no Pi interactive UI, so there is no editor buffer to read.";

/** The reason reported when the editor read fails and the error carries no usable cause. */
export const BUFFER_READ_FAILED_FALLBACK = "The editor buffer could not be read.";

/** Fixed prefix of the cause-bearing unavailable reason, so the line stays recognisable. */
export const BUFFER_READ_FAILED_PREFIX = "The editor buffer could not be read:";

/**
 * What one `autotalk_read_buffer` call returns.
 * `available: false` with an empty `text` and a one-line `reason` is the outcome for a session
 * without a UI, an editor that cannot be read or a read that threw; it is never a thrown error.
 */
export interface EditorBufferRead {
  text: string;
  /** Code-point length of `text`, not UTF-16 units. */
  length: number;
  available: boolean;
  /** True only when the buffer was longer than `BUFFER_TEXT_MAX_LENGTH` and was cut. */
  truncated: boolean;
  /** One-line reason, present only when `available` is `false`. */
  reason?: string;
}

/**
 * Takes at most `maxLength` code points from `text` and reports whether anything was dropped.
 * The cut walks code points with `for...of`, so an astral character such as an emoji is never split
 * into a lone surrogate, and no marker is appended: the returned text stays an exact prefix of the
 * buffer and `truncated` carries the signal.
 */
export function takeCodePoints(
  text: string,
  maxLength: number,
): { text: string; truncated: boolean } {
  const limit = Number.isFinite(maxLength) ? Math.max(0, Math.floor(maxLength)) : 0;
  // A string never holds more code points than UTF-16 units, so this needs no walk at all.
  if (text.length <= limit) return { text, truncated: false };

  let counted = 0;
  let end = 0;
  for (const character of text) {
    if (counted === limit) return { text: text.slice(0, end), truncated: true };
    counted += 1;
    end += character.length;
  }

  return { text, truncated: false };
}

/** Builds the successful read of an editor buffer at the documented bound. */
export function buildEditorBufferRead(
  text: string,
  maxLength = BUFFER_TEXT_MAX_LENGTH,
): EditorBufferRead {
  const bounded = takeCodePoints(text, maxLength);
  return {
    text: bounded.text,
    length: Array.from(bounded.text).length,
    available: true,
    truncated: bounded.truncated,
  };
}

/** Builds the unavailable outcome: empty text and a one-line reason, never a thrown error. */
export function unavailableEditorBufferRead(reason: string): EditorBufferRead {
  return { text: "", length: 0, available: false, truncated: false, reason };
}

/**
 * Builds the one-line reason for an editor read that threw.
 * It reads the cause exactly like a failed send does, so a permanent problem and a transient one
 * stay distinguishable, and it is cut inside `BUFFER_REASON_MAX_LENGTH` on a code-point boundary.
 */
export function formatBufferReadFailure(error: unknown): string {
  const cause = readFailureCause(error);
  if (cause === undefined) return BUFFER_READ_FAILED_FALLBACK;
  return cutCodePoints(`${BUFFER_READ_FAILED_PREFIX} ${cause}`, BUFFER_REASON_MAX_LENGTH);
}
