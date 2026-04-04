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

type UsageResult = {
  session?: string;
  weekly?: string;
  sessionResetIn?: string;
  weeklyResetIn?: string;
};

class OllamaCloudUsageExtension {
  private statusBarItem!: vscode.StatusBarItem;
  private refreshTimer: NodeJS.Timeout | undefined;
  private hasPromptedForRefreshIntervalThisSession = false;

  constructor(private readonly context: vscode.ExtensionContext) {}

  public async activate(): Promise<void> {
    await this.migrateLegacyRefreshIntervalSetting();
    this.createStatusBar();
    this.registerCommands();
    await this.ensureRefreshIntervalPreference();
    this.registerConfigWatcher();
    await this.refresh();
    this.startTimer();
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
        this.startTimer();
      })
    );
  }

  private stopTimer(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  private startTimer(): void {
    this.stopTimer();

    const minutes = this.getRefreshIntervalMinutes();
    if (minutes <= MANUAL_REFRESH_INTERVAL_MINUTES) {
      return;
    }

    this.refreshTimer = setInterval(() => {
      void this.refresh();
    }, minutes * 60 * 1000);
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
    this.startTimer();
  }

  private async clearCookie(): Promise<void> {
    await this.context.secrets.delete(SECRET_KEY);
    this.setMissingCookieStatusBar();
    vscode.window.showInformationMessage("Ollama session cookie cleared.");
  }

  private async getCookie(): Promise<string | undefined> {
    return this.context.secrets.get(SECRET_KEY);
  }

  private setMissingCookieStatusBar(): void {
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
      const cookie = await this.getCookie();
      if (!cookie) {
        this.setMissingCookieStatusBar();
        return;
      }

      this.statusBarItem.text = "$(sync~spin) Ollama...";
      this.statusBarItem.tooltip = this.createTooltip([
        "**Ollama Cloud Usage**",
        "",
        "Refreshing Ollama Cloud usage...",
        "",
        this.getRefreshBehaviorMessage()
      ]);

      const result = await this.fetchUsage(cookie);
      this.updateStatusBar(result);

      if (showMessages) {
        vscode.window.showInformationMessage(
          `Ollama usage refreshed${result.session || result.weekly ? "" : " (no usage values found)"}.`
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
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

      if (showMessages) {
        vscode.window.showErrorMessage(`Ollama Cloud Usage refresh failed: ${message}`);
      }
    }
  }

  private updateStatusBar(result: UsageResult): void {
    const showText = this.config.get<string>("showText", "both");
    const session = this.formatUsagePercent(result.session);
    const weekly = this.formatUsagePercent(result.weekly);
    const sessionResetIn = result.sessionResetIn;
    const weeklyResetIn = result.weeklyResetIn;
    const warnAtPercent = this.config.get<number>("warnAtPercent", 80);

    const sessionValue = Number.parseFloat(result.session ?? "");
    const weeklyValue = Number.parseFloat(result.weekly ?? "");
    const shouldWarn = [sessionValue, weeklyValue].some((value) => Number.isFinite(value) && value >= warnAtPercent);
    const icon = "$(robot)";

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
        this.formatResetSummary(sessionResetIn, weeklyResetIn),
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
      sessionResetIn: this.extractResetDuration(html, "Session usage"),
      weeklyResetIn: this.extractResetDuration(html, "Weekly usage")
    };
  }

  private formatResetSummary(sessionResetIn?: string, weeklyResetIn?: string): string | undefined {
    const parts: string[] = [];

    if (sessionResetIn) {
      parts.push(`Session resets in ${sessionResetIn}.`);
    }

    if (weeklyResetIn) {
      parts.push(`Week resets in ${weeklyResetIn}.`);
    }

    return parts.length > 0 ? `- ${parts.join(" ")}` : undefined;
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

  private extractResetDuration(html: string, label: string): string | undefined {
    const nearby = this.getNearbySection(html, label);
    if (!nearby) {
      return undefined;
    }

    const localTimeMatch = nearby.match(/<div[^>]*class="[^"]*\blocal-time\b[^"]*"[^>]*>\s*([^<]+?)\s*<\/div>/i);
    const resetText = localTimeMatch?.[1]?.replace(/\s+/g, " ").trim();
    if (!resetText) {
      return undefined;
    }

    return resetText.replace(/^Resets in\s+/i, "").trim() || undefined;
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
