# Vmux

**A Windows code editor built with Rust, with Claude Code and Codex beside your code.**

Edit files, stage Git changes, run terminals, and review agent work in one Windows desktop app. Vmux pairs a Rust engine and Tauri desktop shell with a React editor interface.

[Download the Windows preview](https://github.com/hitraj2003/vmux/releases) | [Installation](docs/windows-preview.md) | [Build from source](#build-from-source) | [Report an issue](https://github.com/hitraj2003/vmux/issues)

![Vmux editing a Rust file, with workspaces on the left and the file tree on the right](docs/assets/editor.png)

![Vmux home screen, with the workspace picker and agent composer](docs/assets/vmux.png)

## What you can do

| Workflow | In Vmux |
| --- | --- |
| Edit | Split editor panes, search files, and review diffs. |
| Work with agents | Use Claude Code or Codex, follow up on tasks, and review changes and approvals. |
| Use Git and terminals | Stage and unstage files, inspect history, and run your shell in the workspace. |
| Browse with an agent | View a Brave page inside Vmux while the agent navigates with searchable text controls. |
| Keep workspaces separate | Switch among folders and keep Vmux provider history in separate Claude Code and Codex profiles. |

## Install

Download `Vmux_0.1.0_x64-setup.exe` from [Releases](https://github.com/hitraj2003/vmux/releases). This is an unsigned Windows x64 preview. Install Git for Source Control, Brave for agent browsing, and the Claude Code or Codex CLI for the agent you use. [Installation and provider sign-in](docs/windows-preview.md)

## Build from source

Use Windows x64 with Rust, Node.js and npm, and the [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/#windows).

```powershell
npm --prefix web ci
cargo install tauri-cli --version 2.12.4 --locked
cargo tauri build --bundles nsis
```

The installer is written under `src-tauri/target/release/bundle/nsis/`. Run `cargo tauri dev` from the repository root for development. The checked-in stylesheet lets the web build run in a standalone checkout.

| Path | Contents |
| --- | --- |
| `engine/` | Rust provider, worker, and MCP engine |
| `src-tauri/` | Windows desktop host and NSIS packaging |
| `web/` | React interface and editor |
| `docs/` | Setup notes and project site |

[Contributing](CONTRIBUTING.md) | [Privacy](PRIVACY.md) | [Security](SECURITY.md) | [MIT license](LICENSE)
