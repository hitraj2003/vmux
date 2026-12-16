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

## Performance

Vmux opened in about 60% of the time VS Code took, and used about one sixth of the memory with the same file open.

| | Vmux | VS Code |
| --- | ---: | ---: |
| Time to open | **0.63 seconds** | 1.06 seconds |
| Memory with one small file open | **217 MB** | 1,258 MB |
| Installer download | **6 MB** | 262 MB |

Vmux is small because it uses the WebView2 browser engine that comes with Windows 11, with a Rust engine behind it. VS Code ships its own copy of Chromium and does far more: extensions, debugging, and language support for many languages. Vmux has no extension system and offers language services only for TypeScript and JavaScript.

<details>
<summary>How this was measured</summary>

Measured on 16 December 2026 on one laptop (Ryzen 7 6800H, 16 GB RAM, Windows 11) with Vmux 0.1.0 and VS Code 1.149.0. Both used separate test profiles, and VS Code ran with user extensions off. Opening time is the median of 10 launches after a first warm-up launch, until the Vmux home screen or the VS Code window was ready. Memory is the median of 3 runs, 20 seconds after opening the file, adding up the private working set of every process the app started. The VS Code total includes its built-in Copilot process. No agent was running in Vmux; Claude Code, Codex and Brave use extra memory when you use them. The VS Code download size is for version 1.151.0. Your results will vary.

</details>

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
