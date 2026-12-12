#!/usr/bin/env bash
# Brings tmux to at least TMUX_MIN (default 3.8). macOS: Homebrew, or the release built from source where Homebrew
# no longer serves (Intel Macs). Linux: the package when it is new enough, otherwise
# the release built from source into /usr/local. Never touches a running tmux server: it keeps running on its old
# program until every session on the machine has ended. A 3.8 client can attach to a 3.6a server but NOT to 3.4 or
# 3.5a ("open terminal failed: not a terminal"; found 2026-12-08 on mac-mini and mini-lola), so AI Maestro attaches with
# an installed program that matches the running server (lib/tmux-runtime.mjs attachClient): /usr/bin/tmux, Homebrew's
# Cellar, or the copy this script saves in ~/.aimaestro/bin before it replaces /usr/local/bin/tmux. New features (OSC
# 7501 status, tmux 3.9) arrive when a new server starts.
# Usage: scripts/install-tmux.sh [--check|--latest]   (--check: only says whether an update is needed; exit 1 if it is)
#   --latest (update-aimaestro.sh, every deploy): on macOS, Homebrew's newest tmux, but only when the running server
#   speaks the same client protocol (PROTOCOL_VERSION) as the new release; otherwise it waits for a tmux restart.
#   Never stops or kills a tmux server. On Linux it only reports (the newest release is not packaged there).
set -euo pipefail
TMUX_MIN=${TMUX_MIN:-3.8}
TMUX_BUILD=${TMUX_BUILD:-3.8}

ver() { tmux -V 2>/dev/null | sed -E 's/^tmux (next-)?([0-9]+\.[0-9]+).*/\2/'; }
# true when $1 >= $2 (numbers like 3.6, 3.10)
at_least() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]; }

# PROTOCOL_VERSION of a tmux release tag (tmux-protocol.h since 3.3, tmux.h before); empty when unknown
protocol_of() {
  local base="https://raw.githubusercontent.com/tmux/tmux/$1"
  { curl -fsSL --max-time 10 "$base/tmux-protocol.h" || curl -fsSL --max-time 10 "$base/tmux.h"; } 2>/dev/null |
    sed -nE 's/^#define PROTOCOL_VERSION ([0-9]+).*/\1/p' | head -1 || true
}

latest() {
  case "${TMUX_OS:-$(uname -s)}" in
    Darwin) ;;
    Linux) echo "tmux $(tmux -V 2>/dev/null || echo missing): Linux hosts keep tmux >= $TMUX_MIN (this script); a newer release is up to you"; return 0 ;;
    *) return 0 ;;
  esac
  command -v brew >/dev/null && brew list tmux >/dev/null 2>&1 || { echo "tmux is not from Homebrew: not upgraded"; return 0; }
  local line new server a b
  line=$(brew outdated --verbose tmux 2>/dev/null || true) # "tmux (3.8) < 3.8a"
  [ -n "$line" ] || { echo "tmux $(tmux -V | sed 's/^tmux //') is Homebrew's newest"; return 0; }
  new=$(echo "$line" | sed -E 's/.*< *//; s/_[0-9]+$//')
  # What must keep working is the server already running (it keeps its program), not the installed one
  server=$(tmux display-message -p '#{version}' 2>/dev/null || true)
  if [ -n "$server" ]; then
    a=$(protocol_of "$server"); b=$(protocol_of "$new")
    if [ -z "$a" ] || [ "$a" != "$b" ]; then
      echo "tmux $new waits: the running tmux server ($server, protocol ${a:-unknown}) may not take a $new client (protocol ${b:-unknown})."
      echo "  It upgrades on the first update after tmux restarts (next reboot). Nothing was stopped."
      return 0
    fi
  fi
  # Keep the old version in the Cellar: lib/tmux-runtime.mjs attaches with it if the new client cannot attach
  HOMEBREW_NO_INSTALL_CLEANUP=1 brew upgrade tmux || { echo "brew upgrade tmux failed" >&2; return 1; }
  hash -r
  if [ -n "$server" ] && ! tmux list-sessions >/dev/null 2>&1; then
    echo "!!!!! WARNING: the running tmux server ($server) does not answer the new tmux $new client. !!!!!" >&2
    echo "!!!!! Your sessions were not touched. AI Maestro attaches with the kept $server program; restart tmux when you can. !!!!!" >&2
    return 1
  fi
  echo "tmux now: $(tmux -V)${server:+ (running server stays on $server until tmux restarts)}"
}
[ "${1:-}" = "--latest" ] && { latest; exit; }

current=$(ver || true)
if [ -n "$current" ] && at_least "$current" "$TMUX_MIN"; then echo "tmux $current is new enough (>= $TMUX_MIN)"; exit 0; fi
[ "${1:-}" = "--check" ] && { echo "tmux ${current:-missing}: update to $TMUX_MIN or newer (scripts/install-tmux.sh)"; exit 1; }

# Keep the old program: a running server stays on it, and AI Maestro attaches with it (a newer client cannot always attach)
if [ -n "$current" ]; then
  mkdir -p "$HOME/.aimaestro/bin"
  old_full=$(tmux -V | sed -E 's/^tmux (next-)?//')
  cp -L "$(command -v tmux)" "$HOME/.aimaestro/bin/tmux-$old_full" 2>/dev/null && echo "Kept tmux $old_full as ~/.aimaestro/bin/tmux-$old_full for the running server" || true
fi

# The release, built into /usr/local (Linux, or a Mac Homebrew no longer serves, such as Intel since 2026-09)
build() {
  work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
  curl -fsSL "https://github.com/tmux/tmux/releases/download/$TMUX_BUILD/tmux-$TMUX_BUILD.tar.gz" | tar -xz -C "$work"
  (cd "$work/tmux-$TMUX_BUILD" && ./configure --prefix=/usr/local >/dev/null && make -j4 >/dev/null 2>&1 &&
    { make install >/dev/null 2>&1 || sudo make install >/dev/null; })
  hash -r
}

if [ "$(uname -s)" = "Darwin" ]; then
  command -v brew >/dev/null || { echo "Homebrew is needed: https://brew.sh" >&2; exit 1; }
  if brew list tmux >/dev/null 2>&1; then brew upgrade tmux || true; else brew install tmux || true; fi
  hash -r
  if ! at_least "$(ver)" "$TMUX_MIN"; then
    brew install libevent pkg-config >/dev/null 2>&1 || true
    export PKG_CONFIG_PATH="$(brew --prefix)/opt/libevent/lib/pkgconfig:$(brew --prefix)/opt/ncurses/lib/pkgconfig"
    brew unlink tmux >/dev/null 2>&1 || true
    build
  fi
else
  sudo -n true 2>/dev/null || [ -t 0 ] || { echo "tmux ${current:-missing} < $TMUX_MIN: needs sudo to build; run scripts/install-tmux.sh yourself" >&2; exit 1; }
  if command -v apt-get >/dev/null; then sudo apt-get install -y -qq build-essential pkg-config libevent-dev libncurses-dev bison curl
  elif command -v dnf >/dev/null; then sudo dnf install -y gcc make pkgconf-pkg-config libevent-devel ncurses-devel bison curl
  elif command -v pacman >/dev/null; then sudo pacman -S --needed --noconfirm base-devel libevent ncurses bison curl
  else echo "No supported package manager: build tmux $TMUX_BUILD yourself" >&2; exit 1; fi
  build
fi
echo "tmux now: $(tmux -V) at $(command -v tmux)"
at_least "$(ver)" "$TMUX_MIN" || { echo "tmux on PATH is still older than $TMUX_MIN: put /usr/local/bin before /usr/bin" >&2; exit 1; }
