import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  countWords,
  DEFAULT_MEMO_TEMPLATE,
  DEFAULT_SETTINGS,
  DELIVERY_MODE_OPTIONS,
  formatDeliveryFailure,
  formatEmptyPrompt,
  formatMemoPreview,
  formatThoughtMemo,
  IDLE_BEFORE_SEND_MS,
  isDeliveryMode,
  isMemoTemplate,
  loadSettingsWithReport,
  MAX_WORDS,
  MEMO_TEMPLATE_OPTIONS,
  MIN_WORDS,
  normalizeInterval,
  normalizeMinWords,
  saveSettings,
  WATCH_EDITOR_MS,
  type AutoTalkSettings,
  type DeliveryMode,
  type MemoTemplate,
} from "../lib/autotalk.ts";

type Timer = ReturnType<typeof setInterval>;

// One stable widget key for every state: a per-state key would leave the earlier line behind, and
// the state itself lives in the line instead.
const WIDGET_KEY = "autotalk";
const WIDGET_PLACEMENT = "aboveEditor" as const;

export default function (pi: ExtensionAPI) {
  let settings: AutoTalkSettings = { ...DEFAULT_SETTINGS };
  let enabled = false;
  let paused = false;
  let tickTimer: Timer | undefined;
  let editorWatcher: Timer | undefined;
  let latestContext: ExtensionContext | undefined;
  let lastObservedEditorText = "";
  let lastInputChangeAt = Date.now();
  let emptyFollowUpPending = false;
  let sending = false;

  /**
   * Composes the single line both visible surfaces render, so the footer and the editor widget
   * never disagree on wording or colour.
   */
  function statusLine(ctx: ExtensionContext): string {
    const theme = ctx.ui.theme;

    // Pause keeps the interval and delivery mode in effect, so the pause is stated instead of the
    // line those settings would normally render.
    if (paused) return theme.fg("accent", "AutoTalk") + theme.fg("dim", " paused");

    return (
      theme.fg("accent", "AutoTalk") +
      theme.fg("dim", ` on ${settings.intervalSec}s ${settings.deliveryMode}`)
    );
  }

  /**
   * The one place both surfaces are updated from: the footer status line and the widget above the
   * editor. The widget is display-only string content, so it takes no focus and intercepts no keys.
   */
  function updateStatus(ctx = latestContext): void {
    if (!ctx?.hasUI) return;

    // A session boundary or `/autotalk:off` clears both, so neither surface can survive it.
    if (!enabled) {
      ctx.ui.setStatus("autotalk", undefined);
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }

    const line = statusLine(ctx);
    ctx.ui.setStatus("autotalk", line);
    ctx.ui.setWidget(WIDGET_KEY, [line], { placement: WIDGET_PLACEMENT });
  }

  function clearTimers(): void {
    if (tickTimer) clearInterval(tickTimer);
    if (editorWatcher) clearInterval(editorWatcher);
    tickTimer = undefined;
    editorWatcher = undefined;
  }

  function observeEditor(ctx = latestContext): string | undefined {
    if (!ctx?.hasUI) return undefined;

    const current = ctx.ui.getEditorText();
    if (current !== lastObservedEditorText) {
      lastObservedEditorText = current;
      lastInputChangeAt = Date.now();
    }

    return current;
  }

  function trySendUserMessage(ctx: ExtensionContext, text: string): boolean {
    const idle = ctx.isIdle();
    try {
      if (idle) pi.sendUserMessage(text);
      else pi.sendUserMessage(text, { deliverAs: settings.deliveryMode });
      return true;
    } catch (error) {
      // The cause is reported, not swallowed: a rejected delivery mode, a session without a UI
      // and a refused queue are different problems, and only one of them is permanent.
      ctx.ui.notify(formatDeliveryFailure(error), "warning");
      return false;
    }
  }

  function startTimers(ctx: ExtensionContext): void {
    clearTimers();
    latestContext = ctx;
    lastObservedEditorText = ctx.hasUI ? ctx.ui.getEditorText() : "";
    lastInputChangeAt = Date.now();

    editorWatcher = setInterval(() => observeEditor(), WATCH_EDITOR_MS);
    tickTimer = setInterval(() => {
      void tick();
    }, settings.intervalSec * 1_000);
  }

  async function tick(): Promise<void> {
    const ctx = latestContext;
    // A paused tick returns before observing the editor, so a memo typed during the pause is
    // neither sent nor cleared, and the timer itself keeps running.
    if (!enabled || paused || sending || !ctx?.hasUI) return;

    const editorText = observeEditor(ctx);
    if (editorText === undefined) return;

    if (Date.now() - lastInputChangeAt < IDLE_BEFORE_SEND_MS) return;

    if (editorText.startsWith("/")) return;

    if (editorText.trim() === "") {
      if (!emptyFollowUpPending) return;

      try {
        sending = true;
        if (trySendUserMessage(ctx, formatEmptyPrompt())) emptyFollowUpPending = false;
      } finally {
        sending = false;
      }
      return;
    }

    const textToSend = editorText;

    // A fragment below the configured word count is a trivial draft, not a memo: it is skipped
    // before anything else happens, so the text stays in the editor, the pending follow-up is not
    // armed and the next interval can still send it once it has grown.
    if (countWords(textToSend) < settings.minWords) return;

    try {
      sending = true;

      // The confirmation belongs to this tick only: a cancellation returns before the send, the
      // editor clear and the pending follow-up, so the memo stays in the editor and the next
      // interval asks again. The empty-editor continuation is never confirmed.
      if (settings.confirmBeforeSend) {
        const confirmed = await ctx.ui.confirm(
          "Send this AutoTalk memo?",
          formatMemoPreview(textToSend),
        );
        if (!confirmed) return;
      }

      if (!trySendUserMessage(ctx, formatThoughtMemo(textToSend, settings.memoTemplate))) return;
      emptyFollowUpPending = true;

      if (ctx.ui.getEditorText() === textToSend) {
        ctx.ui.setEditorText("");
        lastObservedEditorText = "";
        lastInputChangeAt = Date.now();
      } else {
        observeEditor(ctx);
      }
    } finally {
      sending = false;
    }
  }

  function requireUi(ctx: ExtensionCommandContext): boolean {
    if (ctx.hasUI) return true;
    ctx.ui.notify("AutoTalk requires Pi interactive UI.", "warning");
    return false;
  }

  async function promptDeliveryMode(
    ctx: ExtensionCommandContext,
  ): Promise<DeliveryMode | undefined> {
    const choice = await ctx.ui.select("AutoTalk delivery mode:", [...DELIVERY_MODE_OPTIONS]);
    return isDeliveryMode(choice) ? choice : undefined;
  }

  /**
   * Asks which memo template to send. A cancelled select returns `undefined`, and so does an
   * answer outside the closed enum, so the previous template stays active either way.
   */
  async function promptMemoTemplate(
    ctx: ExtensionCommandContext,
  ): Promise<MemoTemplate | undefined> {
    const choice = await ctx.ui.select("AutoTalk memo template:", [...MEMO_TEMPLATE_OPTIONS]);
    return isMemoTemplate(choice) ? choice : undefined;
  }

  /**
   * Saves settings, optionally restarts active timers, and refreshes the footer.
   * Returns true only when the settings were persisted and applied; a failed save keeps the active
   * settings exactly as they were.
   */
  async function applySettings(
    nextSettings: AutoTalkSettings,
    ctx: ExtensionCommandContext,
    restartTimers = false,
  ): Promise<boolean> {
    try {
      await saveSettings(nextSettings);
    } catch {
      ctx.ui.notify("Could not save AutoTalk settings. No changes applied.", "warning");
      return false;
    }

    settings = nextSettings;
    if (restartTimers && enabled) startTimers(ctx);
    updateStatus(ctx);
    return true;
  }

  /**
   * Turns sending on, clearing a pause the way `disable` does, since `/autotalk:on` is the other
   * side of `/autotalk:off`. An already-on run is reported instead of restarted, so a repeated
   * command never spends the idle window the user is waiting out.
   */
  function enable(ctx: ExtensionCommandContext): void {
    if (!requireUi(ctx)) return;

    if (enabled && !paused) {
      ctx.ui.notify("AutoTalk is already on.", "info");
      return;
    }

    const wasPaused = paused;
    enabled = true;
    paused = false;
    emptyFollowUpPending = false;
    startTimers(ctx);
    updateStatus(ctx);

    // The pause is session-scoped state, so the notice says the pause ended rather than reading
    // like an ordinary start.
    if (wasPaused) ctx.ui.notify("AutoTalk is on. The pause is cleared.", "info");
  }

  function disable(ctx = latestContext): void {
    enabled = false;
    paused = false;
    clearTimers();
    updateStatus(ctx);
  }

  /** Suspends sending while keeping `enabled`, the interval, the mode and the timers. */
  function pause(ctx: ExtensionCommandContext): void {
    if (paused) {
      ctx.ui.notify("AutoTalk is already paused.", "info");
      return;
    }

    if (!enabled) {
      ctx.ui.notify("AutoTalk is off. Use /autotalk:on to start it.", "info");
      return;
    }

    paused = true;
    updateStatus(ctx);
  }

  /** Clears the pause and restarts the timers from a fresh idle window. */
  function resume(ctx: ExtensionCommandContext): void {
    if (!paused) {
      ctx.ui.notify("AutoTalk is not paused.", "info");
      return;
    }

    paused = false;
    if (enabled) startTimers(ctx);
    updateStatus(ctx);
  }

  async function setMode(ctx: ExtensionCommandContext): Promise<void> {
    if (!requireUi(ctx)) return;

    const deliveryMode = await promptDeliveryMode(ctx);
    if (!deliveryMode) return;

    await applySettings({ ...settings, deliveryMode }, ctx);
  }

  /** Toggles the opt-in send confirmation, keeping the interval, mode and timers in effect. */
  async function toggleConfirmBeforeSend(ctx: ExtensionCommandContext): Promise<void> {
    if (!requireUi(ctx)) return;

    const confirmBeforeSend = !settings.confirmBeforeSend;
    if (!(await applySettings({ ...settings, confirmBeforeSend }, ctx))) return;

    ctx.ui.notify(
      confirmBeforeSend
        ? "AutoTalk asks before each memo send."
        : "AutoTalk sends without asking.",
      "info",
    );
  }

  async function openSettings(ctx: ExtensionCommandContext): Promise<void> {
    if (!requireUi(ctx)) return;

    const intervalInput = await ctx.ui.input(
      "AutoTalk interval seconds (5-120):",
      String(settings.intervalSec),
    );
    if (intervalInput === undefined) return;

    const intervalSec = normalizeInterval(intervalInput.trim());
    if (intervalSec === undefined) {
      ctx.ui.notify("Interval must be an integer from 5 to 120 seconds.", "warning");
      return;
    }

    const deliveryMode = await promptDeliveryMode(ctx);
    if (!deliveryMode) return;

    const minWordsInput = await ctx.ui.input(
      `AutoTalk minimum words (${MIN_WORDS}-${MAX_WORDS}):`,
      String(settings.minWords),
    );
    if (minWordsInput === undefined) return;

    const minWords = normalizeMinWords(minWordsInput.trim());
    if (minWords === undefined) {
      ctx.ui.notify(
        `Minimum words must be an integer from ${MIN_WORDS} to ${MAX_WORDS}.`,
        "warning",
      );
      return;
    }

    const memoTemplate = await promptMemoTemplate(ctx);
    if (!memoTemplate) return;

    const applied = await applySettings(
      {
        intervalSec,
        deliveryMode,
        confirmBeforeSend: settings.confirmBeforeSend,
        minWords,
        memoTemplate,
      },
      ctx,
      true,
    );
    // The confirmation restates the whole saved setting, so the template that is now in effect is
    // named instead of implied by the prompt that was answered.
    if (applied) {
      ctx.ui.notify(
        `AutoTalk settings saved: interval ${intervalSec}s, ${deliveryMode}, minimum ${minWords} words, ${memoTemplate} memo template.`,
        "info",
      );
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    latestContext = ctx;
    const loaded = await loadSettingsWithReport();
    settings = loaded.settings;
    enabled = false;
    paused = false;
    clearTimers();
    updateStatus(ctx);

    // The settings file exists but something in it could not be used: say what was replaced,
    // once per session. A missing file is the normal first-run state and stays silent.
    if (loaded.warnings.length > 0 && ctx.hasUI) {
      ctx.ui.notify(
        [
          "AutoTalk used fallbacks for persisted settings:",
          ...loaded.warnings,
        ].join("\n"),
        "warning",
      );
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    enabled = false;
    paused = false;
    clearTimers();
    updateStatus(ctx);
  });

  pi.registerCommand("autotalk:on", {
    description: "Start AutoTalk timed editor sending",
    handler: async (_args, ctx) => {
      enable(ctx);
    },
  });

  pi.registerCommand("autotalk:off", {
    description: "Stop AutoTalk timed editor sending",
    handler: async (_args, ctx) => {
      disable(ctx);
    },
  });

  pi.registerCommand("autotalk:pause", {
    description: "Pause AutoTalk sending without changing interval or mode",
    handler: async (_args, ctx) => {
      pause(ctx);
    },
  });

  pi.registerCommand("autotalk:resume", {
    description: "Resume AutoTalk sending after a pause",
    handler: async (_args, ctx) => {
      resume(ctx);
    },
  });

  pi.registerCommand("autotalk:mode", {
    description: "Choose AutoTalk busy-agent delivery mode",
    handler: async (_args, ctx) => {
      await setMode(ctx);
    },
  });

  pi.registerCommand("autotalk:settings", {
    description: "Configure interval, delivery mode, minimum words and memo template",
    handler: async (_args, ctx) => {
      await openSettings(ctx);
    },
  });

  pi.registerCommand("autotalk:confirm", {
    description: "Toggle the confirmation before each AutoTalk memo send",
    handler: async (_args, ctx) => {
      await toggleConfirmBeforeSend(ctx);
    },
  });
}
