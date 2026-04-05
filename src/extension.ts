import * as vscode from "vscode";

const SECRET_KEY = "ollamaCloudUsage.sessionCookie";
const COMMAND_REFRESH = "ollamaCloudUsage.refresh";
const COMMAND_SET_COOKIE = "ollamaCloudUsage.setCookie";
const COMMAND_CLEAR_COOKIE = "ollamaCloudUsage.clearCookie";
const COMMAND_OPEN_SETTINGS = "ollamaCloudUsage.openSettings";
const EXTENSION_SETTINGS_QUERY = "@ext:local-dev.ollama-cloud-usage";
const REFRESH_INTERVAL_MINUTES_SETTING = "refreshIntervalMinutes";
const LEGACY_REFRESH_INTERVAL_SECONDS_SETTING = "refreshIntervalSeconds";
const DEFAULT_REFRESH_INTERVAL_MINUTES = 5;
const MANUAL_REFRESH_INTERVAL_MINUTES = 0;
const DEFAULT_STATUS_BAR_PRIORITY = 0;
const REFRESH_PROMPT_MANUAL = "Manual";
const REFRESH_PROMPT_SCHEDULED = "Scheduled";
const CRITICAL_USAGE_PERCENT = 95;
const WARNING_STATUS_COLOR = "#ff9500";
const CRITICAL_STATUS_COLOR = "#ff3b30";
const MINUTE_MS = 60 * 1000;
const TEN_MINUTES_MS = 10 * MINUTE_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_HOURS = 24;
const RESET_REFRESH_DELAY_MS = 5 * 1000;

type UsageResult = {
  session?: string;
  weekly?: string;
  sessionResetAt?: number;
  weeklyResetAt?: number;
};

type LimitMetricState = {
  atLimit: boolean;
  resetAt?: number;
};

type LimitStateSnapshot = {
  session: LimitMetricState;
  weekly: LimitMetricState;
};

class OllamaCloudUsageExtension {
  private statusBarItem!: vscode.StatusBarItem;
  private refreshTimer: NodeJS.Timeout | undefined;
  private hasPromptedForRefreshIntervalThisSession = false;
  private previousLimitState: LimitStateSnapshot | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  public async activate(): Promise<void> {
    await this.migrateLegacyRefreshIntervalSetting();
    this.createStatusBar();
    this.registerCommands();
    await this.ensureRefreshIntervalPreference();
    this.registerConfigWatcher();
    await this.refresh();
  }

  public dispose(): void {
    this.stopTimer();
    this.statusBarItem?.dispose();
  }

  private get config() {
    return vscode.workspace.getConfiguration("ollamaCloudUsage");
  }

  private createStatusBar(): void {
    const alignmentSetting = this.config.get<string>("statusBarAlignment", "right");
    const priority = this.config.get<number>("statusBarPriority", DEFAULT_STATUS_BAR_PRIORITY);
    const alignment =
      alignmentSetting === "right"
        ? vscode.StatusBarAlignment.Right
        : vscode.StatusBarAlignment.Left;

    this.statusBarItem = vscode.window.createStatusBarItem(alignment, priority);
    this.statusBarItem.name = "Ollama Cloud Usage";
    this.statusBarItem.command = COMMAND_REFRESH;
    this.statusBarItem.text = "$(sync~spin) Ollama...";
    this.statusBarItem.tooltip = this.createTooltip([
      "**Ollama Cloud Usage**",
      "",
      this.getRefreshBehaviorMessage(),
      "",
      "Commands:",
      "- `Ollama Cloud Usage: Set Session Cookie`",
      "- `Ollama Cloud Usage: Clear Session Cookie`",
      "- `Ollama Cloud Usage: Open Settings`"
    ]);
    this.statusBarItem.show();
  }

  private registerCommands(): void {
    this.context.subscriptions.push(
      vscode.commands.registerCommand(COMMAND_REFRESH, async () => {
        await this.refresh(true);
      }),
      vscode.commands.registerCommand(COMMAND_SET_COOKIE, async () => {
        await this.setCookieInteractively();
      }),
      vscode.commands.registerCommand(COMMAND_CLEAR_COOKIE, async () => {
        await this.clearCookie();
      }),
      vscode.commands.registerCommand(COMMAND_OPEN_SETTINGS, async () => {
        await vscode.commands.executeCommand("workbench.action.openSettings", EXTENSION_SETTINGS_QUERY);
      })
    );
  }

  private registerConfigWatcher(): void {
    this.context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(async (event) => {
        if (!event.affectsConfiguration("ollamaCloudUsage")) {
          return;
        }

        this.statusBarItem.dispose();
        this.createStatusBar();

        const didPersistChoice = await this.ensureRefreshIntervalPreference();
        if (didPersistChoice) {
          return;
        }

        await this.refresh();
      })
    );
  }

  private stopTimer(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  private getBaseRefreshIntervalMs(): number {
    const minutes = this.getRefreshIntervalMinutes();
    if (minutes <= MANUAL_REFRESH_INTERVAL_MINUTES) {
      return 0;
    }

    return minutes * MINUTE_MS;
  }

  private scheduleNextRefresh(delayMs = this.getBaseRefreshIntervalMs()): void {
    this.stopTimer();
    if (delayMs <= 0) {
      return;
    }

    this.refreshTimer = setTimeout(() => {
      void this.refresh();
    }, delayMs);
  }

  private getRefreshIntervalMinutes(): number {
    const configured = this.config.get<number>(REFRESH_INTERVAL_MINUTES_SETTING, DEFAULT_REFRESH_INTERVAL_MINUTES);
    return Number.isFinite(configured) ? configured : DEFAULT_REFRESH_INTERVAL_MINUTES;
  }

  private getRefreshBehaviorMessage(): string {
    const minutes = this.getRefreshIntervalMinutes();
    if (minutes <= MANUAL_REFRESH_INTERVAL_MINUTES) {
      return "Auto-refresh disabled. Click to refresh.";
    }

    return `Auto-refresh every ${minutes} minute${minutes === 1 ? "" : "s"}. Click to refresh now.`;
  }

  private hasExplicitRefreshIntervalSetting(): boolean {
    const inspected = this.config.inspect<number>(REFRESH_INTERVAL_MINUTES_SETTING);
    if (!inspected) {
      return false;
    }

    return [
      inspected.globalValue,
      inspected.workspaceValue,
      inspected.workspaceFolderValue,
      inspected.globalLanguageValue,
      inspected.workspaceLanguageValue,
      inspected.workspaceFolderLanguageValue
    ].some((value) => value !== undefined);
  }

  private convertLegacySecondsToMinutes(seconds: number): number {
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return MANUAL_REFRESH_INTERVAL_MINUTES;
    }

    return Math.max(1, Math.ceil(seconds / 60));
  }

  private async migrateLegacyRefreshIntervalSetting(): Promise<void> {
    if (this.hasExplicitRefreshIntervalSetting()) {
      return;
    }

    const legacySetting = this.config.inspect<number>(LEGACY_REFRESH_INTERVAL_SECONDS_SETTING);
    if (!legacySetting) {
      return;
    }

    if (legacySetting.globalValue !== undefined) {
      await this.config.update(
        REFRESH_INTERVAL_MINUTES_SETTING,
        this.convertLegacySecondsToMinutes(legacySetting.globalValue),
        vscode.ConfigurationTarget.Global
      );
      return;
    }

    if (legacySetting.workspaceValue !== undefined) {
      await this.config.update(
        REFRESH_INTERVAL_MINUTES_SETTING,
        this.convertLegacySecondsToMinutes(legacySetting.workspaceValue),
        vscode.ConfigurationTarget.Workspace
      );
    }
  }

  private async ensureRefreshIntervalPreference(): Promise<boolean> {
    if (this.hasPromptedForRefreshIntervalThisSession) {
      return false;
    }

    const cookie = await this.getCookie();
    if (!cookie || this.hasExplicitRefreshIntervalSetting()) {
      return false;
    }

    this.hasPromptedForRefreshIntervalThisSession = true;

    const selection = await vscode.window.showInformationMessage(
      "Choose how Ollama Cloud Usage should refresh by default.",
      REFRESH_PROMPT_MANUAL,
      REFRESH_PROMPT_SCHEDULED
    );

    if (selection === REFRESH_PROMPT_MANUAL) {
      await this.config.update(
        REFRESH_INTERVAL_MINUTES_SETTING,
        MANUAL_REFRESH_INTERVAL_MINUTES,
        vscode.ConfigurationTarget.Global
      );
      return true;
    }

    if (selection === REFRESH_PROMPT_SCHEDULED) {
      await this.config.update(
        REFRESH_INTERVAL_MINUTES_SETTING,
        DEFAULT_REFRESH_INTERVAL_MINUTES,
        vscode.ConfigurationTarget.Global
      );
      return true;
    }

    return false;
  }

  private async setCookieInteractively(): Promise<void> {
    const value = await vscode.window.showInputBox({
      title: "Set Ollama Session Cookie",
      prompt: "Paste only the value of the __Secure-session cookie",
      placeHolder: "Paste cookie value here",
      password: true,
      ignoreFocusOut: true,
      validateInput: (input) => {
        return input.trim() ? null : "Cookie value cannot be empty.";
      }
    });

    if (!value) {
      return;
    }

    await this.context.secrets.store(SECRET_KEY, value.trim());
    vscode.window.showInformationMessage("Ollama session cookie saved securely.");

    const didPersistChoice = await this.ensureRefreshIntervalPreference();
    if (didPersistChoice) {
      return;
    }

    await this.refresh(true);
  }

  private async clearCookie(): Promise<void> {
    await this.context.secrets.delete(SECRET_KEY);
    this.stopTimer();
    this.previousLimitState = undefined;
    this.setMissingCookieStatusBar();
    vscode.window.showInformationMessage("Ollama session cookie cleared.");
  }

  private async getCookie(): Promise<string | undefined> {
    return this.context.secrets.get(SECRET_KEY);
  }

  private setMissingCookieStatusBar(): void {
    this.previousLimitState = undefined;
    this.statusBarItem.color = undefined;
    this.statusBarItem.text = "$(key) Ollama: set cookie";
    this.statusBarItem.tooltip = this.createTooltip([
      "**Ollama Cloud Usage**",
      "",
      "No saved session cookie found.",
      "",
      this.getRefreshBehaviorMessage(),
      "",
      "Run **Ollama Cloud Usage: Set Session Cookie** from the Command Palette."
    ]);
  }

  private createTooltip(lines: string[]): vscode.MarkdownString {
    const tooltip = new vscode.MarkdownString(lines.join("\n"));
    tooltip.isTrusted = false;
    return tooltip;
  }

  private async refresh(showMessages = false): Promise<void> {
    try {
      this.stopTimer();
      const cookie = await this.getCookie();
      if (!cookie) {
        this.setMissingCookieStatusBar();
        return;
      }

      this.statusBarItem.color = undefined;
      this.statusBarItem.text = "$(sync~spin) Ollama...";
      this.statusBarItem.tooltip = this.createTooltip([
        "**Ollama Cloud Usage**",
        "",
        "Refreshing Ollama Cloud usage...",
        "",
        this.getRefreshBehaviorMessage()
      ]);

      const result = await this.fetchUsage(cookie);
      const now = Date.now();
      const resetNotificationMessage = this.getResetNotificationMessage(result, now);

      this.updateStatusBar(result, now);
      this.scheduleNextRefresh(this.getRefreshDelayMs(result, now));

      if (resetNotificationMessage) {
        vscode.window.showInformationMessage(resetNotificationMessage);
      }

      if (showMessages) {
        vscode.window.showInformationMessage(
          `Ollama usage refreshed${result.session || result.weekly ? "" : " (no usage values found)"}.`
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.statusBarItem.color = undefined;
      this.statusBarItem.text = "$(warning) Ollama error";
      this.statusBarItem.tooltip = this.createTooltip([
        "**Ollama Cloud Usage Error**",
        "",
        "```",
        message,
        "```",
        "",
        this.getRefreshBehaviorMessage(),
        "",
        "Common causes:",
        "- Expired session cookie",
        "- Ollama page layout changed",
        "- Network issue"
      ]);
      this.scheduleNextRefresh();

      if (showMessages) {
        vscode.window.showErrorMessage(`Ollama Cloud Usage refresh failed: ${message}`);
      }
    }
  }

  private updateStatusBar(result: UsageResult, now = Date.now()): void {
    const showText = this.config.get<string>("showText", "both");
    const session = this.formatUsagePercent(result.session);
    const weekly = this.formatUsagePercent(result.weekly);
    const warnAtPercent = this.config.get<number>("warnAtPercent", 80);
    const shouldMinimizeWhenAtUsageLimit = this.config.get<boolean>("minimizeWhenAtUsageLimit", false);

    const sessionValue = Number.parseFloat(result.session ?? "");
    const weeklyValue = Number.parseFloat(result.weekly ?? "");
    const usageValues = [sessionValue, weeklyValue];
    const shouldWarn = usageValues.some((value) => Number.isFinite(value) && value >= warnAtPercent);
    const shouldShowCritical = usageValues.some(
      (value) => Number.isFinite(value) && value >= CRITICAL_USAGE_PERCENT && value < 100
    );
    const isAtUsageLimit = usageValues.some((value) => Number.isFinite(value) && value >= 100);
    const icon = "$(robot)";

    this.statusBarItem.color = isAtUsageLimit
      ? undefined
      : this.getUsageStatusColor(shouldWarn, shouldShowCritical);

    if (shouldMinimizeWhenAtUsageLimit && isAtUsageLimit) {
      this.statusBarItem.text = icon;
      this.statusBarItem.tooltip = this.createTooltip(
        [
          "**Ollama Cloud Usage**",
          "",
          `- Session usage: **${session}**`,
          `- Weekly usage: **${weekly}**`,
          this.formatResetSummary(result.sessionResetAt, result.weeklyResetAt, now),
          shouldWarn ? `- Warning threshold reached: **${warnAtPercent}%**` : undefined,
          "",
          this.getRefreshBehaviorMessage(),
          "",
          "If the values look wrong, your cookie may be expired or the page structure may have changed."
        ].filter((line): line is string => line !== undefined)
      );
      return;
    }

    switch (showText) {
      case "session":
        this.statusBarItem.text = `${icon} S:${session}`;
        break;
      case "weekly":
        this.statusBarItem.text = `${icon} W:${weekly}`;
        break;
      case "compact":
        this.statusBarItem.text = `${icon} ${session} · ${weekly}`;
        break;
      case "both":
      default:
        this.statusBarItem.text = `${icon} S:${session} W:${weekly}`;
        break;
    }

    this.statusBarItem.tooltip = this.createTooltip(
      [
        "**Ollama Cloud Usage**",
        "",
        `- Session usage: **${session}**`,
        `- Weekly usage: **${weekly}**`,
        this.formatResetSummary(result.sessionResetAt, result.weeklyResetAt, now),
        shouldWarn ? `- Warning threshold reached: **${warnAtPercent}%**` : undefined,
        "",
        this.getRefreshBehaviorMessage(),
        "",
        "If the values look wrong, your cookie may be expired or the page structure may have changed."
      ].filter((line): line is string => line !== undefined)
    );
  }

  private async fetchUsage(cookie: string): Promise<UsageResult> {
    const settingsUrl = this.config.get<string>("settingsUrl", "https://ollama.com/settings");
    const timeoutMs = this.config.get<number>("requestTimeoutMs", 15000);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(settingsUrl, {
        method: "GET",
        headers: {
          Cookie: `__Secure-session=${cookie}`,
          "User-Agent": "VSCode-Ollama-Cloud-Usage-Extension"
        },
        signal: controller.signal
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      const html = await response.text();
      const parsed = this.parseUsageFromHtml(html);

      if (!parsed.session && !parsed.weekly) {
        throw new Error("Could not parse Session usage or Weekly usage from the Ollama settings page.");
      }

      return parsed;
    } finally {
      clearTimeout(timeout);
    }
  }

  private parseUsageFromHtml(html: string): UsageResult {
    return {
      session: this.extractUsagePercent(html, "Session usage"),
      weekly: this.extractUsagePercent(html, "Weekly usage"),
      sessionResetAt: this.extractResetTimestamp(html, "Session usage"),
      weeklyResetAt: this.extractResetTimestamp(html, "Weekly usage")
    };
  }

  private getRefreshDelayMs(result: UsageResult, now = Date.now()): number {
    const baseRefreshIntervalMs = this.getBaseRefreshIntervalMs();
    if (baseRefreshIntervalMs <= 0) {
      return 0;
    }

    const nextLimitRefreshAt = this.getNextLimitRefreshAt(result, now);
    if (nextLimitRefreshAt === undefined) {
      return baseRefreshIntervalMs;
    }

    return Math.max(0, nextLimitRefreshAt - now);
  }

  private getNextLimitRefreshAt(result: UsageResult, now: number): number | undefined {
    const nextRefreshCandidates = [
      this.getNextMetricLimitRefreshAt(result.session, result.sessionResetAt, now),
      this.getNextMetricLimitRefreshAt(result.weekly, result.weeklyResetAt, now)
    ].filter((value): value is number => value !== undefined);

    if (nextRefreshCandidates.length === 0) {
      return undefined;
    }

    return Math.min(...nextRefreshCandidates);
  }

  private getNextMetricLimitRefreshAt(usage: string | undefined, resetAt: number | undefined, now: number): number | undefined {
    const usageValue = Number.parseFloat(usage ?? "");
    if (!Number.isFinite(usageValue) || usageValue < 100 || resetAt === undefined || resetAt <= now) {
      return undefined;
    }

    const remainingMs = resetAt - now;
    const unitMs = remainingMs > HOUR_MS ? HOUR_MS : TEN_MINUTES_MS;
    const nextBoundaryAt = this.getNextCountdownBoundaryAt(resetAt, now, unitMs);

    return nextBoundaryAt >= resetAt ? resetAt + RESET_REFRESH_DELAY_MS : nextBoundaryAt;
  }

  private getNextCountdownBoundaryAt(resetAt: number, now: number, unitMs: number): number {
    const remainingMs = resetAt - now;
    if (remainingMs <= unitMs) {
      return resetAt;
    }

    const boundaryCount = Math.ceil(remainingMs / unitMs) - 1;
    return resetAt - boundaryCount * unitMs;
  }

  private formatResetSummary(sessionResetAt?: number, weeklyResetAt?: number, now = Date.now()): string | undefined {
    const parts: string[] = [];

    const sessionCountdown = this.formatRemainingTime(sessionResetAt, now);
    if (sessionCountdown) {
      parts.push(`Session resets in ${sessionCountdown}.`);
    }

    const weeklyCountdown = this.formatRemainingTime(weeklyResetAt, now);
    if (weeklyCountdown) {
      parts.push(`Week resets in ${weeklyCountdown}.`);
    }

    return parts.length > 0 ? `- ${parts.join(" ")}` : undefined;
  }

  private formatRemainingTime(resetAt: number | undefined, now: number): string | undefined {
    if (resetAt === undefined || resetAt <= now) {
      return undefined;
    }

    const roundedMinutes = Math.max(1, Math.ceil((resetAt - now) / MINUTE_MS));
    if (roundedMinutes > DAY_HOURS * 60) {
      const roundedHours = Math.ceil(roundedMinutes / 60);
      const days = Math.floor(roundedHours / DAY_HOURS);
      const hours = roundedHours % DAY_HOURS;

      if (hours === 0) {
        return `${days} ${this.pluralize(days, "day")}`;
      }

      return `${days} ${this.pluralize(days, "day")} ${hours} ${this.pluralize(hours, "hour")}`;
    }

    if (roundedMinutes > 60) {
      const roundedHours = Math.ceil(roundedMinutes / 60);
      return `${roundedHours} ${this.pluralize(roundedHours, "hour")}`;
    }

    return `${roundedMinutes} ${this.pluralize(roundedMinutes, "minute")}`;
  }

  private formatUsagePercent(value?: string): string {
    if (!value) {
      return "?";
    }

    const numericValue = Number.parseFloat(value);
    if (!Number.isFinite(numericValue)) {
      return value;
    }

    return `${Math.ceil(numericValue)}%`;
  }

  private getUsageStatusColor(shouldWarn: boolean, shouldShowCritical: boolean): string | undefined {
    if (shouldShowCritical) {
      return CRITICAL_STATUS_COLOR;
    }

    if (shouldWarn) {
      return WARNING_STATUS_COLOR;
    }

    return undefined;
  }

  private pluralize(count: number, singular: string): string {
    return count === 1 ? singular : `${singular}s`;
  }

  private getResetNotificationMessage(result: UsageResult, now: number): string | undefined {
    const currentLimitState = this.buildLimitStateSnapshot(result);
    const sessionReset = this.didMetricReset(this.previousLimitState?.session, currentLimitState.session, now);
    const weeklyReset = this.didMetricReset(this.previousLimitState?.weekly, currentLimitState.weekly, now);

    this.previousLimitState = currentLimitState;

    if (sessionReset && weeklyReset) {
      return "Ollama usage reset: session and weekly.";
    }

    if (sessionReset) {
      return "Ollama usage reset: session.";
    }

    if (weeklyReset) {
      return "Ollama usage reset: weekly.";
    }

    return undefined;
  }

  private buildLimitStateSnapshot(result: UsageResult): LimitStateSnapshot {
    return {
      session: this.buildLimitMetricState(result.session, result.sessionResetAt),
      weekly: this.buildLimitMetricState(result.weekly, result.weeklyResetAt)
    };
  }

  private buildLimitMetricState(usage: string | undefined, resetAt: number | undefined): LimitMetricState {
    const usageValue = Number.parseFloat(usage ?? "");
    return {
      atLimit: Number.isFinite(usageValue) && usageValue >= 100,
      resetAt
    };
  }

  private didMetricReset(previous: LimitMetricState | undefined, current: LimitMetricState, now: number): boolean {
    if (!previous?.atLimit || previous.resetAt === undefined || previous.resetAt > now) {
      return false;
    }

    if (!current.atLimit) {
      return true;
    }

    return current.resetAt !== undefined && current.resetAt > previous.resetAt;
  }

  private extractUsagePercent(html: string, label: string): string | undefined {
    const nearby = this.getNearbySection(html, label);
    if (!nearby) {
      return undefined;
    }

    const patterns = [
      /width:\s*([0-9.]+%)/i,
      /width:\s*calc\(\s*([0-9.]+%)\s*\)/i,
      /style="[^"]*width:\s*([0-9.]+%)[^"]*"/i
    ];

    for (const pattern of patterns) {
      const match = nearby.match(pattern);
      if (match?.[1]) {
        return match[1];
      }
    }

    return undefined;
  }

  private extractResetTimestamp(html: string, label: string): number | undefined {
    const nearby = this.getNearbySection(html, label);
    if (!nearby) {
      return undefined;
    }

    const timestampMatch = nearby.match(/<div[^>]*class="[^"]*\blocal-time\b[^"]*"[^>]*data-time="([^"]+)"/i);
    const parsedTimestamp = timestampMatch?.[1] ? Date.parse(timestampMatch[1]) : Number.NaN;

    return Number.isFinite(parsedTimestamp) ? parsedTimestamp : undefined;
  }

  private getNearbySection(html: string, label: string): string | undefined {
    const labelIndex = html.indexOf(label);
    if (labelIndex === -1) {
      return undefined;
    }

    return html.slice(labelIndex, labelIndex + 5000);
  }
}

let app: OllamaCloudUsageExtension | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  app = new OllamaCloudUsageExtension(context);
  context.subscriptions.push({
    dispose: () => app?.dispose()
  });

  await app.activate();
}

export function deactivate(): void {
  app?.dispose();
}
