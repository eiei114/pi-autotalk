import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export type DeliveryMode = "followUp" | "steer";

export const DELIVERY_MODE_OPTIONS: readonly DeliveryMode[] = ["followUp", "steer"];
export const AUTOTALK_PREFIX = "[AutoTalk]";

export interface AutoTalkSettings {
  intervalSec: number;
  deliveryMode: DeliveryMode;
}

export const DEFAULT_INTERVAL_SEC = 10;
export const MIN_INTERVAL_SEC = 5;
export const MAX_INTERVAL_SEC = 120;
export const IDLE_BEFORE_SEND_MS = 2_000;
export const WATCH_EDITOR_MS = 250;

export const DEFAULT_SETTINGS: AutoTalkSettings = {
  intervalSec: DEFAULT_INTERVAL_SEC,
  deliveryMode: "followUp",
};

/** Path to the global AutoTalk settings JSON file under `~/.pi`. */
export function getSettingsPath(): string {
  return join(homedir(), ".pi", "agent", "extensions", "autotalk", "settings.json");
}

/** Returns true when `value` is a supported AutoTalk delivery mode. */
export function isDeliveryMode(value: unknown): value is DeliveryMode {
  return value === "followUp" || value === "steer";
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

  const candidate = value as { intervalSec?: unknown; deliveryMode?: unknown };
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

  return {
    settings: {
      intervalSec: intervalSec ?? DEFAULT_SETTINGS.intervalSec,
      deliveryMode,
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

/** Persists settings as formatted JSON, creating parent directories when needed. */
export async function saveSettings(
  settings: AutoTalkSettings,
  path = getSettingsPath(),
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(settings, null, 2)}
`, "utf8");
}

/** Prefixes AutoTalk prompt bodies with the shared `[AutoTalk]` tag line. */
export function withAutoTalkPrefix(body: string): string {
  return `${AUTOTALK_PREFIX}
${body}`;
}

/** Wraps editor text in the AutoTalk thought-memo prompt sent to the agent. */
export function formatThoughtMemo(text: string): string {
  return withAutoTalkPrefix(`This is an automatically sent user thought memo.
Expand the ideas, organize the key points, and ask one follow-up question.
Unless explicitly requested, do not edit files, run commands, or send external messages.

--- Thought memo ---
${text}`);
}

/** Returns the one-shot empty-editor continuation prompt. */
export function formatEmptyPrompt(): string {
  return withAutoTalkPrefix(
    "The editor is empty. From the conversation so far, ask one question to think about next.",
  );
}
