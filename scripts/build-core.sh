#!/usr/bin/env bash
# 与 Windows 共用项目根目录的 WASM 构建命令。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export PATH="$HOME/.cargo/bin:$PATH"
npm run build:core
