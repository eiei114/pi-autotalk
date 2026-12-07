import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_SETTINGS,
  DELIVERY_MODE_OPTIONS,
  formatEmptyPrompt,
  formatThoughtMemo,
  IDLE_BEFORE_SEND_MS,
  isDeliveryMode,
  loadSettingsWithReport,
  normalizeInterval,
  saveSettings,
  WATCH_EDITOR_MS,
  type AutoTalkSettings,
  type DeliveryMode,
} from "../lib/autotalk.ts";

type Timer = ReturnType<typeof setInterval>;

export default function (pi: ExtensionAPI) {
  let settings: AutoTalkSettings = { ...DEFAULT_SETTINGS };
  let enabled = false;
  let tickTimer: Timer | undefined;
  let editorWatcher: Timer | undefined;
  let latestContext: ExtensionContext | undefined;
  let lastObservedEditorText = "";
  let lastInputChangeAt = Date.now();
  let emptyFollowUpPending = false;
  let sending = false;

  function updateStatus(ctx = latestContext): void {
    if (!ctx?.hasUI) return;

    if (!enabled) {
      ctx.ui.setStatus("autotalk", undefined);
      return;
    }

    ctx.ui.setStatus(
      "autotalk",
      ctx.ui.theme.fg("accent", "AutoTalk") +
        ctx.ui.theme.fg("dim", ` on ${settings.intervalSec}s ${settings.deliveryMode}`),
    );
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
    } catch {
      ctx.ui.notify("AutoTalk could not send the message.", "warning");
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
    if (!enabled || sending || !ctx?.hasUI) return;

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

    try {
      sending = true;
      if (!trySendUserMessage(ctx, formatThoughtMemo(textToSend))) return;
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

  /** Saves settings, optionally restarts active timers, and refreshes the footer. */
  async function applySettings(
    nextSettings: AutoTalkSettings,
    ctx: ExtensionCommandContext,
    restartTimers = false,
  ): Promise<void> {
    try {
      await saveSettings(nextSettings);
    } catch {
      ctx.ui.notify("Could not save AutoTalk settings. No changes applied.", "warning");
      return;
    }

    settings = nextSettings;
    if (restartTimers && enabled) startTimers(ctx);
    updateStatus(ctx);
  }

  function enable(ctx: ExtensionCommandContext): void {
    if (!requireUi(ctx)) return;

    enabled = true;
    emptyFollowUpPending = false;
    startTimers(ctx);
    updateStatus(ctx);
  }

  function disable(ctx = latestContext): void {
    enabled = false;
    clearTimers();
    updateStatus(ctx);
  }

  async function setMode(ctx: ExtensionCommandContext): Promise<void> {
    if (!requireUi(ctx)) return;

    const deliveryMode = await promptDeliveryMode(ctx);
    if (!deliveryMode) return;

    await applySettings({ ...settings, deliveryMode }, ctx);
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

    await applySettings({ intervalSec, deliveryMode }, ctx, true);
  }

  pi.on("session_start", async (_event, ctx) => {
    latestContext = ctx;
    const loaded = await loadSettingsWithReport();
    settings = loaded.settings;
    enabled = false;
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

  pi.on("session_shutdown", () => {
    enabled = false;
    clearTimers();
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

  pi.registerCommand("autotalk:mode", {
    description: "Choose AutoTalk busy-agent delivery mode",
    handler: async (_args, ctx) => {
      await setMode(ctx);
    },
  });

  pi.registerCommand("autotalk:settings", {
    description: "Configure AutoTalk interval and delivery mode",
    handler: async (_args, ctx) => {
      await openSettings(ctx);
    },
  });
}
