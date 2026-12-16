# Contributing to Vmux

For bugs, include the Vmux version, Windows version, steps to reproduce, and what you expected to happen. For agent or browser issues, include the provider or Brave version. Remove private paths, chat content, and credentials before posting logs.

Follow the [source build instructions](README.md#build-from-source). Run `cargo test --manifest-path engine/Cargo.toml`, `npm --prefix web run build`, and `cargo test --manifest-path src-tauri/Cargo.toml` before submitting changes. Include a description of the affected workflow and the checks you ran.

Build release installers with `src-tauri/build-release.ps1`. It keeps your Windows user folder out of the executable.
