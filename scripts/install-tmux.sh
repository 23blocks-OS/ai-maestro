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
#   --latest (update-aimaestro.sh, every deploy): on macOS, Homebrew's newest tmux. With a tmux server running it
#   upgrades only within the server's major.minor (3.8 -> 3.8a; 3.8 -> 3.9 waits for a tmux restart) and only when no
#   tmux dependency is outdated. If the new client cannot reach the running server, it relinks a copy of the old
#   program and leaves ~/.aimaestro/tmux-upgrade-pending; bin/tmux points at Homebrew's again once that server is gone.
#   A server this client cannot reach (a socket that does not answer) counts as running.
#   Never stops or kills a tmux server. On Linux it only reports (the newest release is not packaged there).
set -euo pipefail
TMUX_MIN=${TMUX_MIN:-3.8}
TMUX_BUILD=${TMUX_BUILD:-3.8}

ver() { tmux -V 2>/dev/null | sed -E 's/^tmux (next-)?([0-9]+\.[0-9]+).*/\2/'; }
# true when $1 >= $2 (numbers like 3.6, 3.10)
at_least() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]; }

mm() { echo "$1" | sed -E 's/^(next-)?([0-9]+\.[0-9]+).*/\2/'; }
resolve() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || echo "$1"; }

latest() {
  case "${TMUX_OS:-$(uname -s)}" in
    Darwin) ;;
    Linux) echo "tmux $(tmux -V 2>/dev/null || echo missing): Linux hosts keep tmux >= $TMUX_MIN (this script); a newer release is up to you"; return 0 ;;
    *) return 0 ;;
  esac
  command -v brew >/dev/null && brew list tmux >/dev/null 2>&1 || { echo "tmux is not from Homebrew: not upgraded"; return 0; }
  local prefix link keep marker server pid now line new deps old_bin tmp sock
  prefix=$(brew --prefix); link="$prefix/bin/tmux"; keep="$HOME/.aimaestro/bin"; marker="$HOME/.aimaestro/tmux-upgrade-pending"
  # What must keep working is the server already running (it keeps its program), not the installed one
  server=$(tmux display-message -p '#{version}' 2>/dev/null || true)
  pid=$(tmux display-message -p '#{pid}' 2>/dev/null || true)
  now="$server $pid"
  if [ -z "$server" ]; then # a server this client cannot reach is not "no server"
    for sock in "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)"/*; do
      [ -S "$sock" ] && { echo "tmux waits: a tmux server at $sock does not answer this tmux client (version unknown). Nothing was changed."; return 0; }
    done
  fi
  talks() { tmux list-sessions >/dev/null 2>&1 && [ "$(tmux display-message -p '#{pid}' 2>/dev/null)" = "$pid" ]; }
  # Point bin/tmux somewhere in one rename, so tmux is never missing from PATH
  swap() {
    ln -sfn "$1" "$link.aim-new"
    if [ "$(uname -s)" = Darwin ]; then mv -fh "$link.aim-new" "$link"; else mv -fT "$link.aim-new" "$link"; fi
    hash -r
  }
  # Back to old_bin after the new tmux could not reach the running server; false when old_bin itself no longer runs
  rollback() {
    if ! "$old_bin" -V >/dev/null 2>&1; then
      echo "!!!!! WARNING: tmux could not reach the running server ($server, pid $pid) and the old copy $old_bin does not run. Kept the new tmux; nothing was stopped. Check tmux by hand. !!!!!" >&2
      return 1
    fi
    swap "$old_bin"
    echo "$now" > "$marker"
    if talks; then
      echo "tmux is $server again ($link -> $old_bin) and talks to the running server. Sessions were not touched." >&2
      echo "Homebrew's newest tmux stays installed. A tmux restart now starts the new server from $old_bin too, so the" >&2
      echo "upgrade lands on an update where no tmux server runs (or where the newest tmux can reach the running one)." >&2
    else
      echo "!!!!! WARNING: even tmux $server does not answer the running server now. Nothing was stopped; check tmux by hand. !!!!!" >&2
    fi
  }

  if [ -f "$marker" ] && [ "$(cat "$marker")" = "$now" ]; then
    echo "tmux waits: Homebrew's newest could not talk to the running tmux server ($server) last time. Nothing was changed."
    return 0
  fi
  # An earlier rollback protected a server that is gone now: point bin/tmux back at Homebrew's linked version (opt/)
  old_bin=$(resolve "$link")
  case "$old_bin" in "$(resolve "$keep")"/*)
    swap "$prefix/opt/tmux/bin/tmux"
    if tmux -V >/dev/null 2>&1 && { [ -z "$server" ] || talks; }; then
      rm -f "$marker"
      echo "tmux: Homebrew's $(tmux -V) is linked again (the earlier rollback is over)"
    else
      rollback; return 1
    fi ;;
  esac
  rm -f "$marker"

  brew update >/dev/null 2>&1 || true # once, so the version checked is the version installed (upgrade does not update)
  line=$(brew outdated --verbose tmux 2>/dev/null || true) # "tmux (3.8) < 3.8a"
  [ -n "$line" ] || { echo "tmux $(tmux -V | sed 's/^tmux //') is Homebrew's newest"; return 0; }
  new=$(echo "$line" | sed -E 's/.*< *//; s/_[0-9]+$//')
  # Same libraries before and after, so the rollback copy below still runs
  deps=$(brew deps tmux 2>/dev/null | tr '\n' ' ' || true)
  [ -z "${deps// /}" ] || deps=$(brew outdated --quiet $deps 2>/dev/null | tr '\n' ' ' || true) # no args = every formula
  if [ -n "${deps// /}" ]; then echo "tmux $new waits: its dependencies are outdated too ($deps); run brew upgrade, then update again."; return 0; fi
  upgrade() { HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1 brew upgrade tmux; }
  [ -n "$server" ] || { upgrade; hash -r; echo "tmux now: $(tmux -V)"; return 0; }

  if [ "$(mm "$server")" != "$(mm "$new")" ]; then
    echo "tmux $new waits: the running tmux server is $server; a new major.minor upgrades on an update where no tmux server runs. Nothing was stopped."
    return 0
  fi
  # The rollback copy: written to a temp file and moved into place (cp over a signed binary gets it killed on Apple Silicon)
  old_bin="$keep/tmux-$(tmux -V | sed -E 's/^tmux (next-)?//')"
  mkdir -p "$keep"
  tmp=$(mktemp "$keep/.tmux-XXXXXX")
  if [ -z "$pid" ] || ! { cp -L "$link" "$tmp" && chmod 755 "$tmp" && mv -f "$tmp" "$old_bin"; }; then
    rm -f "$tmp"
    echo "tmux $new waits: could not keep a copy of the current tmux for a rollback. Nothing was changed."
    return 0
  fi
  upgrade || echo "brew upgrade tmux exited with an error; checking tmux anyway" >&2 # brew can fail after relinking
  hash -r
  if talks; then echo "tmux now: $(tmux -V) (the running server stays on $server until tmux restarts)"; return 0; fi
  echo "!!!!! tmux $new could not talk to the running tmux server ($server, pid $pid). Putting tmux $server back. !!!!!" >&2
  rollback
  return 1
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
