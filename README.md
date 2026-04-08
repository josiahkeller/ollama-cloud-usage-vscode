# Ollama Cloud Usage

A VS Code extension that shows current Ollama Cloud session and weekly usage in the status bar.

![Screenshot](screenshot.png)

## What it does

- Adds a status bar item in VS Code, defaulting to the right side
- Refreshes usage automatically on an interval in minutes, or manually when the interval is set to `0`
- Can minimize to only the icon when usage reaches 100%
- Lets you refresh manually
- Prompts the first time you add a cookie so you can choose manual or scheduled refresh
- Stores your `__Secure-session` cookie in VS Code SecretStorage
- Warns when usage crosses a configurable percentage threshold

## Commands

- `Ollama Cloud Usage: Refresh`
- `Ollama Cloud Usage: Set Session Cookie`
- `Ollama Cloud Usage: Clear Session Cookie`
- `Ollama Cloud Usage: Open Settings`

## Quick start

1. Open this folder in VS Code.
2. Run `npm install`.
3. Press `F5` to open the Extension Development Host.
4. In the new window, open the Command Palette.
5. Run `Ollama Cloud Usage: Set Session Cookie`.
6. Paste the value of your `__Secure-session` cookie from `ollama.com`.
7. Choose `Manual` or `Scheduled` when prompted for refresh behavior.
8. The status bar should update after a refresh.

## Settings notes

- `ollamaCloudUsage.refreshIntervalMinutes`
  Defaults to `5`. Set this to `0` to disable automatic refresh and require a click to update usage.
- `ollamaCloudUsage.minimizeWhenAtUsageLimit`
  When enabled, shows only the status bar icon when session or weekly usage is at `100%`.
- `ollamaCloudUsage.statusBarAlignment`
  Defaults to `right`.
- `ollamaCloudUsage.statusBarPriority`
  Defaults to a low value so the item sits far to the right by default.

When session or weekly usage is at `100%`, automatic refresh switches to the matching reset timestamp for that capped metric:

- hourly while reset is more than 1 hour away
- every 10 minutes once reset is less than 1 hour away
- one refresh at 5 seconds after reset

After reset, automatic refresh returns to the normal configured interval.

Tooltip reset countdowns are generated locally from the exact reset timestamp and use full words such as `2 days 3 hours`, `5 hours`, or `20 minutes`.

The extension also shows an information notification when capped session and/or weekly usage resets.

## Install as a local extension

```bash
npm install
npm run package
npx @vscode/vsce package
```

Then in VS Code, use `Extensions: Install from VSIX...` and select the generated `.vsix` file.

## Notes

This extension scrapes the HTML from `https://ollama.com/settings`.
If Ollama changes that page structure, parsing may fail and the extension will need an update.

## To do

- [ ] Add coloredIcon setting that shows only an icon and turns yellow at 50%, orange at 70%, and red at 90%.
- [ ] Auto-spaced refresh that triggers more frequently when numbers are changing, and backs off when they aren't.

## Wishlist

- [ ] Show in the chat sidebar instead of the status bar. GPT-5.4 doesn't think it's possible.
- [ ] Auto-refresh after every Ollama response. GPT-5.4 doesn't think it's possible.
