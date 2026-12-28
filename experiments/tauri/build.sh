#!/usr/bin/env bash
# Build EdgePrompter (Tauri v2 + Rust + system WebView2) in release mode.
#
# Requirements on Windows:
#   - Rust toolchain via rustup (MSVC host is the standard choice; the original
#     experiment machine had no MSVC Build Tools, so it used the GNU host
#     stable-x86_64-pc-windows-gnu).
#   - WebView2 Runtime (ships with Windows 11; Evergreen runtime on Windows 10).
#   - For the GNU host: mingw-w64 binutils (dlltool / windres / as) and a `gcc`
#     preprocessing shim for windres on PATH. In the original workspace they live
#     in ../_tools/mingw64/mingw64/bin (local only, not committed to git).
set -euo pipefail
cd "$(dirname "$0")"
TOOLS_DIR="$(cd "$(dirname "$0")/.." 2>/dev/null && pwd)/_tools/mingw64/mingw64/bin"
if [ -d "$TOOLS_DIR" ]; then
  export PATH="$TOOLS_DIR:$PATH"
fi
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --release "$@"
ls -la target/release/edge-prompter.exe
