# Vmux 0.1.3 Windows preview

The Windows x64 installer is named `Vmux_0.1.3_x64-setup.exe`. The app appears as **Vmux** in Windows.

1. Run the installer, then open Vmux from the Start menu.
2. For Claude Code or Codex, install the corresponding CLI and make sure its command is on PATH. In PowerShell, run `claude --version` or `codex --version` to check that Windows can find it. Restart Vmux after changing PATH.
3. On the Vmux home screen, select **Sign in to Claude** or **Sign in to Codex**, then finish in the browser window that opens. If no window appears, select **Open sign-in page** or **Copy link**. The button appears when that login is missing. It is also under **Settings > Agents**.
4. Open a folder and choose a model from the provider you signed into. Start with **Ask for approval** to review requests before allowing them.
5. Install Git for Windows and make `git` available on PATH if you use the Source Control panel.

The preview installer is unsigned. TypeScript and JavaScript editor services are available for workspace files. Use an external editor for projects that need dependency types or project references. Terminal ANSI colors still use the existing palette.

## Provider profiles and agent browsing

Vmux runs its engine, workers, and browser and delegation MCP tools in Rust.

Vmux uses `%USERPROFILE%\.vmux\.codex` and `%USERPROFILE%\.vmux\.claude` for provider settings and history. The sign-in buttons run the provider's own command, `claude auth login` or `codex login`, against these folders. The provider's CLI stores the login there. Vmux does not read it, and your terminal login stays as it is.

If Claude shows a code, paste it into the code field in Vmux. If the sign-in still does not finish, sign in from a temporary PowerShell window instead. Run the first line, then the line for your provider. Close that window when you finish.

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.vmux\.codex", "$env:USERPROFILE\.vmux\.claude" | Out-Null
$env:CODEX_HOME = "$env:USERPROFILE\.vmux\.codex"; codex login
$env:CLAUDE_CONFIG_DIR = "$env:USERPROFILE\.vmux\.claude"; claude auth login
```

When you resume a saved Vmux task from an earlier build, Vmux copies the matching provider transcript into its profile if the old transcript is still available. The task's displayed history stays in Vmux. Configure any provider-specific settings you need in the Vmux profile.

The first time an agent opens a page, Vmux downloads Chrome headless shell from Google (about 130 MB). Agent pages display inside Vmux with their own browser profile. Agents navigate with numbered text controls, search, and paged results. Manual tabs remain embedded.

## Preview limits

Cross-origin frames and sites that require visual challenges can require manual interaction. NVDA speech was not verified. The installer does not include Git or either provider CLI.
