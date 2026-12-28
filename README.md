<div align="center">

<img src="docs/assets/logo.png" width="72" alt="Vmux logo">

# Vmux

**A Windows code editor with Claude Code and Codex built in.**

Chat with an agent, watch it work, review every change, and edit the code yourself,
all in one small desktop app.

[![Latest release](https://img.shields.io/github/v/release/hitraj2003/vmux?label=download&color=f5c842)](https://github.com/hitraj2003/vmux/releases/latest)
[![Windows 11](https://img.shields.io/badge/Windows-11-0a84ff)](#install)
[![Built with Rust](https://img.shields.io/badge/built%20with-Rust-b7410e)](#build-from-source)
[![MIT license](https://img.shields.io/badge/license-MIT-34c759)](LICENSE)

[**Download for Windows**](https://github.com/hitraj2003/vmux/releases/latest) |
[What it does](#what-it-does) |
[Questions](#questions) |
[Report a problem](https://github.com/hitraj2003/vmux/issues)

<img src="docs/assets/hero.png" width="820" alt="Vmux with a Claude Code chat on the left and the file it changed open on the right">

</div>

## What is Vmux?

Vmux is a free, open-source Windows app for people who write code with **Claude Code** or
**Codex CLI**. The agent, your files, Git and terminals share one window. Vmux uses the agent
programs you already have, with your own account.

It is an early preview. Expect rough edges, and please report them.

## What it does

### Work with agents beside your code

Give a task, answer approvals, and accept or reject changes file by file. Run several chats at
once: when two Claude chats want the same file, the second one waits for the first.

### Pick up any old chat

Open a folder to see its earlier Claude Code and Codex chats, also the ones from your terminal.
Search them, read them and carry on. Vmux works on a copy, so the original stays as it was.

<img src="docs/assets/chats.png" width="720" alt="List of old Claude Code and Codex chats of a folder in Vmux, with a search box">

### Go back when it went wrong

Press `Esc` twice to return to an earlier message. Take back the chat, the files or both, and undo
it if you change your mind.

### Let an agent use a browser

The agent opens a page, clicks and types, and you watch it in a tab. Press Stop, or just click in
the page, to take over. It uses its own browser profile, not yours.

### Edit like in a real editor

Split panes, search and replace across a folder, Git changes and history, terminals, and
suggestions, errors and go to definition. TypeScript works right away. Other languages use their
language server, such as rust-analyzer.

<img src="docs/assets/editor.png" width="720" alt="Vmux editor with a TypeScript file and the file tree">

### Your rules are followed

Agents read the `CLAUDE.md` and `AGENTS.md` files of your project, and of folders you add to a chat.

## Install

1. Download `Vmux_<version>_x64-setup.exe` from the
   [latest release](https://github.com/hitraj2003/vmux/releases/latest) and run it.
2. The installer is not code-signed yet, so Windows SmartScreen may stop it. Choose
   **More info**, then **Run anyway**.
3. Install [Claude Code](https://docs.claude.com/en/docs/claude-code) or the Codex CLI, whichever
   you use, and Git for the Git panel.
4. Open Vmux, sign in on the home screen and open a folder. Start with **Ask for approval**.

From 0.1.2 on, Vmux looks for new versions by itself and asks before it installs one. You can turn
that off in Settings. More help: [setup guide](docs/windows-preview.md).

## Shortcuts

| Keys | What happens |
|---|---|
| `Ctrl+T` | New task |
| `Ctrl+F` | Find in the chat or file |
| `Ctrl+Alt+O` | Find a symbol in the folder |
| `Esc` twice | Go back to an earlier message |

## Questions

### Do I need a Claude or OpenAI account?

Yes, for the agent you use. Vmux has no account of its own.

### Does Vmux send my code anywhere?

Vmux itself does not. The agent you use sends prompts and code to its provider, like it does in a
terminal. Vmux goes online to look for updates on GitHub, and once to get the agent browser from
Google. See [Privacy](PRIVACY.md).

### What does it download for the agent browser?

Chrome headless shell, about 130 MB, the first time an agent opens a page. Your own browser is
not touched.

### Why does my terminal's sign-in not work in Vmux?

Vmux keeps its own sign-in and settings in `%USERPROFILE%\.vmux`, so signing out in one place does
not affect the other.

### Is it tested with Codex?

Less than with Claude Code. The changes in 0.1.3 were not tried with a real Codex account.

### Is there a macOS or Linux version?

No. Vmux is built and tested on Windows 11.

## Build from source

You need Rust, Node.js with npm, and the
[Tauri prerequisites for Windows](https://v2.tauri.app/start/prerequisites/#windows).

```powershell
npm --prefix web ci
cargo install tauri-cli --version 2.12.4 --locked
cargo tauri dev                    # development copy
cargo tauri build --bundles nsis   # installer in src-tauri/target/release/bundle/nsis/
```

Building the installer also signs the update files, which needs your own Tauri updater key.

| Folder | What is in it |
|---|---|
| `engine` | Runs the agents, reviews and old chats (Rust) |
| `src-tauri` | The Windows app: files, Git, terminals, agent browser (Rust) |
| `web` | The interface and editor (React) |
| `docs` | Setup guide and project page |

[Contributing](CONTRIBUTING.md) | [Privacy](PRIVACY.md) | [Security](SECURITY.md)

## License

Vmux is [MIT licensed](LICENSE). Claude is a trademark of Anthropic, and Codex and OpenAI are
trademarks of OpenAI. Vmux is an independent project and is not made or endorsed by them.
