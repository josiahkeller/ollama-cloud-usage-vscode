import * as vscode from "vscode";

const SECRET_KEY = "ollamaCloudUsage.sessionCookie";
const COMMAND_REFRESH = "ollamaCloudUsage.refresh";
const COMMAND_SET_COOKIE = "ollamaCloudUsage.setCookie";
const COMMAND_CLEAR_COOKIE = "ollamaCloudUsage.clearCookie";
const COMMAND_OPEN_SETTINGS = "ollamaCloudUsage.openSettings";
const EXTENSION_SETTINGS_QUERY = "@ext:local-dev.ollama-cloud-usage";

type UsageResult = {
  session?: string;
  weekly?: string;
};

class OllamaCloudUsageExtension {
  private statusBarItem!: vscode.StatusBarItem;
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  public async activate(): Promise<void> {
    this.createStatusBar();
    this.registerCommands();
    this.registerConfigWatcher();
    await this.refresh();
    this.startTimer();
  }

  public dispose(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.statusBarItem?.dispose();
  }

  private get config() {
    return vscode.workspace.getConfiguration("ollamaCloudUsage");
  }

  private createStatusBar(): void {
    const alignmentSetting = this.config.get<string>("statusBarAlignment", "left");
    const priority = this.config.get<number>("statusBarPriority", 100);
    const alignment =
      alignmentSetting === "right"
        ? vscode.StatusBarAlignment.Right
        : vscode.StatusBarAlignment.Left;

    this.statusBarItem = vscode.window.createStatusBarItem(alignment, priority);
    this.statusBarItem.name = "Ollama Cloud Usage";
    this.statusBarItem.command = COMMAND_REFRESH;
    this.statusBarItem.text = "$(sync~spin) Ollama...";
    this.statusBarItem.tooltip = new vscode.MarkdownString(
      [
        "**Ollama Cloud Usage**",
        "",
        "Click to refresh.",
        "",
        "Commands:",
        "- `Ollama Cloud Usage: Set Session Cookie`",
        "- `Ollama Cloud Usage: Clear Session Cookie`",
        "- `Ollama Cloud Usage: Open Settings`"
      ].join("\n")
    );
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
        this.startTimer();
        await this.refresh();
      })
    );
  }

  private startTimer(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
    }

    const seconds = this.config.get<number>("refreshIntervalSeconds", 60);
    this.refreshTimer = setInterval(() => {
      void this.refresh();
    }, seconds * 1000);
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
    await this.refresh(true);
  }

  private async clearCookie(): Promise<void> {
    await this.context.secrets.delete(SECRET_KEY);
    this.statusBarItem.text = "$(key) Ollama: set cookie";
    this.statusBarItem.tooltip = "No Ollama session cookie saved. Run 'Ollama Cloud Usage: Set Session Cookie'.";
    vscode.window.showInformationMessage("Ollama session cookie cleared.");
  }

  private async getCookie(): Promise<string | undefined> {
    return this.context.secrets.get(SECRET_KEY);
  }

  private async refresh(showMessages = false): Promise<void> {
    try {
      const cookie = await this.getCookie();
      if (!cookie) {
        this.statusBarItem.text = "$(key) Ollama: set cookie";
        this.statusBarItem.tooltip = new vscode.MarkdownString(
          [
            "**Ollama Cloud Usage**",
            "",
            "No saved session cookie found.",
            "",
            "Run **Ollama Cloud Usage: Set Session Cookie** from the Command Palette."
          ].join("\n")
        );
        return;
      }

      this.statusBarItem.text = "$(sync~spin) Ollama...";
      this.statusBarItem.tooltip = "Refreshing Ollama Cloud usage...";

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
      this.statusBarItem.tooltip = new vscode.MarkdownString(
        [
          "**Ollama Cloud Usage Error**",
          "",
          "```",
          message,
          "```",
          "",
          "Common causes:",
          "- Expired session cookie",
          "- Ollama page layout changed",
          "- Network issue"
        ].join("\n")
      );

      if (showMessages) {
        vscode.window.showErrorMessage(`Ollama Cloud Usage refresh failed: ${message}`);
      }
    }
  }

  private updateStatusBar(result: UsageResult): void {
    const showText = this.config.get<string>("showText", "both");
    const session = result.session ?? "?";
    const weekly = result.weekly ?? "?";
    const warnAtPercent = this.config.get<number>("warnAtPercent", 80);

    const sessionValue = Number.parseFloat(session);
    const weeklyValue = Number.parseFloat(weekly);
    const shouldWarn = [sessionValue, weeklyValue].some((value) => Number.isFinite(value) && value >= warnAtPercent);
    const icon = shouldWarn ? "$(warning)" : "$(cloud)";

    switch (showText) {
      case "session":
        this.statusBarItem.text = `${icon} Ollama S:${session}`;
        break;
      case "weekly":
        this.statusBarItem.text = `${icon} Ollama W:${weekly}`;
        break;
      case "compact":
        this.statusBarItem.text = `${icon} ${session} · ${weekly}`;
        break;
      case "both":
      default:
        this.statusBarItem.text = `${icon} Ollama S:${session} W:${weekly}`;
        break;
    }

    const tooltip = new vscode.MarkdownString(
      [
        "**Ollama Cloud Usage**",
        "",
        `- Session usage: **${session}**`,
        `- Weekly usage: **${weekly}**`,
        shouldWarn ? `- Warning threshold reached: **${warnAtPercent}%**` : "",
        "",
        "Click to refresh.",
        "",
        "If the values look wrong, your cookie may be expired or the page structure may have changed."
      ]
        .filter(Boolean)
        .join("\n")
    );
    tooltip.isTrusted = false;
    this.statusBarItem.tooltip = tooltip;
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
      weekly: this.extractUsagePercent(html, "Weekly usage")
    };
  }

  private extractUsagePercent(html: string, label: string): string | undefined {
    const labelIndex = html.indexOf(label);
    if (labelIndex === -1) {
      return undefined;
    }

    const nearby = html.slice(labelIndex, labelIndex + 5000);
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
