# Ollama Cloud Usage

A VS Code extension that shows current Ollama Cloud session and weekly usage in the status bar.

## What it does

- Adds a status bar item in VS Code
- Refreshes usage automatically on an interval
- Lets you refresh manually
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
7. The status bar should update after a refresh.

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

## Updating from Codex in VS Code

Open this extension folder in VS Code and ask Codex to make changes such as:

- "Add an output channel for debug logs"
- "Add a command to open ollama.com/settings in the browser"
- "Replace the HTML parser with a more robust parser"
- "Add tests for the usage extraction regex"

Because the extension is a normal TypeScript project, Codex can edit the files directly and help you iterate on it.
