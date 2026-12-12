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
#   --latest (update-aimaestro.sh, every deploy): the newest tmux. macOS: Homebrew's. Linux: the release pinned in
#   agent-container/Dockerfile (TMUX_VERSION + TMUX_SHA256; scripts/release.mjs warns when it is behind), built into
#   /usr/local/lib/aimaestro-tmux/<v>. With a tmux server running it upgrades only within the installed client's
#   major.minor (3.8 -> 3.8a; 3.8 -> 3.9 waits for an update with no server), and tmux on PATH moves to the new program
#   only after that program, run by its path, reaches the same server (list-sessions, same pid). On macOS bin/tmux
#   first moves to a copy of the current program, because Homebrew's upgrade unlinks and relinks it. If the new client
#   cannot reach the server, PATH stays as it was and ~/.aimaestro/tmux-upgrade-pending holds that server until it is
#   gone. A socket whose server answers in any way counts as running. Old programs stay for attachClient (Cellar kegs,
#   ~/.aimaestro/bin/tmux-*). Never stops or kills a tmux server and never deletes a socket.
set -euo pipefail
TMUX_MIN=${TMUX_MIN:-3.8}
TMUX_BUILD=${TMUX_BUILD:-3.8}

ver() { tmux -V 2>/dev/null | sed -E 's/^tmux (next-)?([0-9]+\.[0-9]+).*/\2/'; }
# true when $1 >= $2 (numbers like 3.6, 3.10)
at_least() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]; }

mm() { echo "$1" | sed -E 's/^(next-)?([0-9]+\.[0-9]+).*/\2/'; }
resolve() { realpath "$1" 2>/dev/null || readlink -f "$1" 2>/dev/null || echo "$1"; }

# The pinned release (Linux --latest): "<version> <sha256>" from agent-container/Dockerfile
pinned() {
  local f=${TMUX_DOCKERFILE:-agent-container/Dockerfile}
  echo "$(sed -nE 's/^ARG TMUX_VERSION=(.+)$/\1/p' "$f" 2>/dev/null) $(sed -nE 's/^ARG TMUX_SHA256=([0-9a-f]{64})$/\1/p' "$f" 2>/dev/null)"
}
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]; } # $1 > $2

latest() {
  local os=${TMUX_OS:-$(uname -s)} keep="$HOME/.aimaestro/bin" marker="$HOME/.aimaestro/tmux-upgrade-pending"
  local prefix link sudo="" cur ob server pid now sock out before old_ver old_bin tmp nb new
  case "$os" in Darwin|Linux) ;; *) return 0 ;; esac
  # Point the tmux on PATH somewhere in one rename, so it is never missing
  swap() {
    # rename(2) replaces a link to a file; refuse a link to a folder, where mv would move into it
    [ ! -d "$link" ] || { echo "!!!!! $link is a folder or a link to one: not touched. !!!!!" >&2; return 1; }
    $sudo ln -sfn "$1" "$link.aim-new" && $sudo mv -f "$link.aim-new" "$link" ||
      { echo "!!!!! could not point $link at $1; it is unchanged. !!!!!" >&2; return 1; }
    hash -r
  }
  talks() { "$1" list-sessions >/dev/null 2>&1 && [ "$("$1" display-message -p '#{pid}' 2>/dev/null)" = "$pid" ]; }
  # Keep the current program for attachClient (and, on macOS, as PATH's tmux during the upgrade); temp file + mv,
  # because cp over a signed binary gets it killed on Apple Silicon
  keep_copy() { # $1: the program to keep
    old_bin="$keep/tmux-$("$1" -V | sed -E 's/^tmux (next-)?//')"; mkdir -p "$keep"; tmp=$(mktemp "$keep/.tmux-XXXXXX")
    { cp -L "$1" "$tmp" && chmod 755 "$tmp" && mv -f "$tmp" "$old_bin" && "$old_bin" -V >/dev/null 2>&1; } || { rm -f "$tmp"; return 1; }
  }

  if [ "$os" = Darwin ]; then
    command -v brew >/dev/null && brew list tmux >/dev/null 2>&1 || { echo "tmux is not from Homebrew: not upgraded"; return 0; }
    prefix=$(brew --prefix); link="$prefix/bin/tmux"
    # bin/tmux on a kept copy that no longer runs: back to that version's keg (cleanup is off, so it is still there)
    cur=$(resolve "$link")
    case "$cur" in "$(resolve "$keep")"/*)
      if ! "$cur" -V >/dev/null 2>&1; then
        ob="$prefix/Cellar/tmux/${cur##*/tmux-}/bin/tmux"
        "$ob" -V >/dev/null 2>&1 || { echo "!!!!! WARNING: the kept tmux $cur does not run and $ob is gone. Point $link at a working tmux by hand. !!!!!" >&2; return 1; }
        swap "$ob"
        echo "!!!!! The kept tmux $cur does not run; $link points at $ob again. !!!!!" >&2
      fi ;;
    esac
  else
    link=${TMUX_LINK:-/usr/local/bin/tmux}; prefix=${TMUX_PREFIX:-/usr/local/lib/aimaestro-tmux}
  fi

  # What must keep working is the server already running (it keeps its program), not the installed one
  server=$(tmux display-message -p '#{version}' 2>/dev/null || true)
  pid=$(tmux display-message -p '#{pid}' 2>/dev/null || true)
  now="$server $pid"
  if [ -z "$server" ]; then # a server this client cannot reach is not "no server"; list-sessions never starts one
    for sock in "${TMUX_TMPDIR:-/tmp}/tmux-$(id -u)"/*; do
      [ -S "$sock" ] || continue
      out=$(tmux -S "$sock" list-sessions 2>&1 || true)
      case "$out" in *"no server running"*|*"Connection refused"*|*"No such file"*) continue ;; esac # stale
      echo "tmux waits: the tmux server at $sock does not answer this tmux client ($out). Nothing was changed."
      return 0
    done
  fi
  if [ -f "$marker" ] && [ "$(cat "$marker")" = "$now" ]; then
    echo "tmux waits: the newest tmux could not reach the running tmux server ($server) last time. Nothing was changed."
    return 0
  fi
  if [ "$os" = Darwin ]; then latest_mac; else latest_linux; fi
}

# The new program is installed and runs; PATH moves to it only if it reaches the running server (or none runs)
adopt() {
  if [ -z "$server" ] || talks "$nb"; then
    [ "$(readlink "$link")" = "$nb" ] || swap "$nb" # a link through opt/ resolves the same but conflicts later
    rm -f "$marker"
    if [ "$("$nb" -V)" = "$before" ]; then echo "tmux stays $old_ver"
    else echo "tmux now: $("$nb" -V | sed 's/^tmux //') ($link)${server:+; the running server stays on $server until tmux restarts}"; fi
    return 0
  fi
  echo "$now" > "$marker"
  echo "!!!!! tmux $new could not reach the running tmux server ($server, pid $pid). tmux on PATH stays $(tmux -V 2>&1). !!!!!" >&2
  echo "Sessions were not touched. tmux $new lands on an update where no tmux server runs (a tmux restart starts the" >&2
  echo "new server from the tmux on PATH)." >&2
  return 1
}

latest_mac() {
  local line deps
  keg_bin() { echo "$(resolve "$prefix/opt/tmux")/bin/tmux"; } # the real keg path: a link to opt/ conflicts later
  # An earlier rollback protected a server that is gone now: Homebrew's keg if it reaches the new one
  case "$(resolve "$link")" in "$(resolve "$keep")"/*)
    nb=$(keg_bin); before=$(tmux -V); old_ver=${before#tmux }; new=$("$nb" -V 2>/dev/null | sed 's/^tmux //')
    "$nb" -V >/dev/null 2>&1 && adopt || return 0 ;;
  esac
  rm -f "$marker"
  brew update >/dev/null 2>&1 || true # once, so the version checked is the version installed (upgrade does not update)
  line=$(brew outdated --verbose tmux 2>/dev/null || true) # "tmux (3.8) < 3.8a"
  [ -n "$line" ] || { echo "tmux $(tmux -V | sed 's/^tmux //') is Homebrew's newest"; return 0; }
  new=$(echo "$line" | sed -E 's/.*< *//; s/_[0-9]+$//')
  # Same libraries before and after, so the copy below keeps running
  deps=$(brew deps tmux 2>/dev/null | tr '\n' ' ' || true)
  [ -z "${deps// /}" ] || deps=$(brew outdated --quiet $deps 2>/dev/null | tr '\n' ' ' || true) # no args = every formula
  if [ -n "${deps// /}" ]; then echo "tmux $new waits: its dependencies are outdated too ($deps); run brew upgrade, then update again."; return 0; fi
  before=$(tmux -V); old_ver=$(echo "$before" | sed -E 's/^tmux (next-)?//')
  if [ -n "$server" ]; then
    if [ "$(mm "$old_ver")" != "$(mm "$new")" ]; then
      echo "tmux $new waits: a new major.minor (installed $old_ver) lands on an update where no tmux server runs. Nothing was stopped."
      return 0
    fi
    [ -n "$pid" ] && keep_copy "$link" || { echo "tmux $new waits: could not keep a working copy of the current tmux. Nothing was changed."; return 0; }
    swap "$old_bin" # Homebrew's unlink leaves a link that is not its own: tmux never goes missing or untested
  fi
  # With bin/tmux on the copy, Homebrew's link step reports a conflict for it and exits 1: expected, checked below
  HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1 brew upgrade tmux ||
    echo "brew upgrade tmux exited with an error; checking tmux by path" >&2
  hash -r
  nb=$(keg_bin)
  if ! "$nb" -V >/dev/null 2>&1; then
    tmux -V >/dev/null 2>&1 || { ob="$prefix/Cellar/tmux/$old_ver/bin/tmux"; "$ob" -V >/dev/null 2>&1 && swap "$ob"; }
    echo "!!!!! WARNING: Homebrew's tmux $nb does not run after the upgrade. tmux on PATH: $(tmux -V 2>&1). !!!!!" >&2
    return 1
  fi
  adopt
}

latest_linux() {
  local v sha cur_ver work
  read -r v sha <<<"$(pinned)"
  before=$(tmux -V 2>/dev/null || echo "tmux missing"); old_ver=$(echo "$before" | sed -E 's/^tmux (next-)?//')
  [ -n "$v" ] && [ -n "$sha" ] || { echo "$before: no tmux pin found in agent-container/Dockerfile; not upgraded"; return 0; }
  newer "$v" "$old_ver" || { echo "$before is at least the pinned release ($v)"; rm -f "$marker"; return 0; }
  new=$v; nb="$prefix/$v/bin/tmux"
  if [ -n "$server" ] && [ "$(mm "$old_ver")" != "$(mm "$v")" ]; then
    echo "tmux $v waits: a new major.minor (installed $old_ver) lands on an update where no tmux server runs. Nothing was stopped."
    return 0
  fi
  mkdir -p "$prefix" 2>/dev/null || true
  if ! { [ -w "$prefix" ] && [ -w "$(dirname "$link")" ]; }; then
    sudo -n true 2>/dev/null || { echo "tmux $v waits: installing into $prefix needs sudo without a password; run scripts/install-tmux.sh --latest yourself."; return 0; }
    sudo="sudo"; $sudo mkdir -p "$prefix"
  fi
  if ! "$nb" -V >/dev/null 2>&1; then
    if ! { command -v cc && command -v make && command -v pkg-config && { command -v bison || command -v yacc; } &&
           pkg-config --exists libevent_core ncurses; } >/dev/null 2>&1; then
      local ok=false
      if command -v apt-get >/dev/null; then sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential pkg-config libevent-dev libncurses-dev bison && ok=true
      elif command -v dnf >/dev/null; then sudo -n dnf install -y gcc make pkgconf-pkg-config libevent-devel ncurses-devel bison && ok=true
      elif command -v pacman >/dev/null; then sudo -n pacman -S --needed --noconfirm base-devel libevent ncurses bison && ok=true; fi
      $ok || { echo "tmux $v waits: could not install the build tools (needs a package manager and sudo without a password)"; return 0; }
    fi
    work=$(mktemp -d); AIM_TMUX_WORK=$work; trap 'rm -rf "${AIM_TMUX_WORK:-}"' EXIT # a failure partway leaves nothing behind
    curl -fsSL --proto '=https' --proto-redir '=https' --max-time 120 -o "$work/tmux.tar.gz" "https://github.com/tmux/tmux/releases/download/$v/tmux-$v.tar.gz" ||
      { rm -rf "$work"; echo "tmux $v waits: download failed"; return 0; }
    if [ "$(sha256 "$work/tmux.tar.gz")" != "$sha" ]; then
      rm -rf "$work"; echo "!!!!! tmux $v: the download does not match the pinned sha256. Nothing was installed. !!!!!" >&2; return 1
    fi
    tar -xzf "$work/tmux.tar.gz" -C "$work"
    if ! (cd "$work/tmux-$v" && ./configure --prefix="$prefix/$v" >/dev/null && make -j4 >/dev/null 2>&1 && $sudo make install >/dev/null); then
      rm -rf "$work"; echo "!!!!! tmux $v: the build failed. Nothing changed on PATH. !!!!!" >&2; return 1
    fi
    rm -rf "$work"
    "$nb" -V >/dev/null 2>&1 || { echo "!!!!! tmux $v was built but does not run. Nothing changed on PATH. !!!!!" >&2; return 1; }
  fi
  # A program (not a link) at $link is about to be replaced: keep it for attachClient (a running server may be on it)
  if [ -f "$link" ] && [ ! -L "$link" ] && ! keep_copy "$link"; then
    echo "tmux $v waits: could not keep a copy of $link. Nothing changed on PATH."; return 0
  fi
  adopt || return 1
  [ "$(command -v tmux)" = "$link" ] || echo "Note: tmux on PATH is $(command -v tmux), not $link: put $(dirname "$link") first in PATH (pm2 too)."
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
