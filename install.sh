#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${OMO_V2_REPO:-https://github.com/zynoliu/omo-research.git}"
REPO_REF="${OMO_V2_REF:-main}"
INSTALL_DIR="${OPENCODE_TLDR_HOME:-${OMO_V2_HOME:-$HOME/.local/share/opencode-tldr}}"

log() { printf "[opencode-tldr] %s\n" "$*"; }
err() { printf "[opencode-tldr] ERROR: %s\n" "$*" >&2; }

if ! command -v git >/dev/null 2>&1; then
  err "git is required. Please install git and re-run."
  exit 1
fi

if ! command -v bun >/dev/null 2>&1; then
  log "bun not found; installing bun..."
  curl -fsSL https://bun.sh/install | bash
  export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
  export PATH="$BUN_INSTALL/bin:$PATH"
fi

if ! command -v bun >/dev/null 2>&1; then
  err "bun installation failed or not in PATH."
  exit 1
fi

# Check if running from an existing checkout of the repo
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
if [[ -f "$SCRIPT_DIR/packages/omo-v2/bin/omo-v2.ts" ]]; then
  TARGET_DIR="$SCRIPT_DIR"
else
  mkdir -p "$(dirname "$INSTALL_DIR")"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    log "Updating existing checkout in $INSTALL_DIR ($REPO_REF)..."
    git -C "$INSTALL_DIR" fetch --depth 1 origin "$REPO_REF"
    git -C "$INSTALL_DIR" checkout -q FETCH_HEAD
  else
    log "Cloning opencode-tldr into $INSTALL_DIR..."
    rm -rf "$INSTALL_DIR"
    git clone --depth 1 --branch "$REPO_REF" "$REPO_URL" "$INSTALL_DIR"
  fi
  TARGET_DIR="$INSTALL_DIR"
fi

CLI_BIN="$TARGET_DIR/packages/omo-v2/bin/omo-v2.ts"

if [[ -t 1 && -r /dev/tty && ! " $* " =~ " --yes " && ! " $* " =~ " -y " ]]; then
  exec bun "$CLI_BIN" "$@" </dev/tty
else
  exec bun "$CLI_BIN" "$@"
fi
