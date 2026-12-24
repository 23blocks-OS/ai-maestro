#!/bin/bash
# AI Maestro - Full Update Script
# Updates AI Maestro to the latest version including code, scripts, and skills

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

# Icons
CHECK="✅"
CROSS="❌"
INFO="ℹ️ "
WARN="⚠️ "
ROCKET="🚀"
DOWNLOAD="📥"
BUILD="🔨"
RESTART="🔄"

# Parse command line arguments
# Kept so the script can restart itself after a pull that changed it (see below).
ORIG_ARGS=("$@")
SELF_PATH="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
NON_INTERACTIVE=false
SKIP_MEMORY=false
SKIP_GRAPH=false
SKIP_DOCS=false
SKIP_HOOKS=false
SKIP_AGENT_CLI=false
while [[ $# -gt 0 ]]; do
    case $1 in
        -y|--yes|--non-interactive)
            NON_INTERACTIVE=true
            shift
            ;;
        -h|--help)
            echo "Usage: ./update-aimaestro.sh [OPTIONS]"
            echo ""
            echo "Options:"
            echo "  -y, --yes, --non-interactive  Run without prompts (auto-accept all)"
            echo "  -h, --help                    Show this help message"
            exit 0
            ;;
        --skip-memory)
            SKIP_MEMORY=true
            shift
            ;;
        --skip-graph)
            SKIP_GRAPH=true
            shift
            ;;
        --skip-docs)
            SKIP_DOCS=true
            shift
            ;;
        --skip-hooks)
            SKIP_HOOKS=true
            shift
            ;;
        --skip-agent-cli)
            SKIP_AGENT_CLI=true
            shift
            ;;
        *)
            echo "Unknown option: $1"
            echo "Use --help for usage information"
            exit 1
            ;;
    esac
done

echo ""
echo "╔════════════════════════════════════════════════════════════════╗"
echo "║                                                                ║"
echo "║                 AI Maestro - Full Updater                      ║"
echo "║                                                                ║"
echo "╚════════════════════════════════════════════════════════════════╝"
echo ""

# Function to print colored messages
print_success() {
    echo -e "${GREEN}${CHECK} $1${NC}"
}

print_error() {
    echo -e "${RED}${CROSS} $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}${WARN} $1${NC}"
}

print_info() {
    echo -e "${BLUE}${INFO}$1${NC}"
}

print_step() {
    echo -e "${CYAN}${1} ${2}${NC}"
}

# Check if we're in the right directory
if [ ! -f "package.json" ] || [ ! -f "server.mjs" ]; then
    print_error "Error: This script must be run from the AI Maestro root directory"
    echo ""
    echo "Usage:"
    echo "  cd /path/to/ai-maestro"
    echo "  ./update-aimaestro.sh"
    exit 1
fi

# Native Windows (Git Bash, F041): no pm2; the server runs as the "AI Maestro" scheduled task (scripts/windows)
IS_WINDOWS=false
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) IS_WINDOWS=true ;; esac
aim_windows() { powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$(pwd)/scripts/windows/$1")" "${@:2}"; }

# Get current version
CURRENT_VERSION=$(grep '"version"' package.json | head -1 | sed 's/.*"version": "\([^"]*\)".*/\1/')
echo "Current version: ${CYAN}${CURRENT_VERSION}${NC}"
echo ""

# Check for uncommitted changes
if [ -n "$(git status --porcelain)" ]; then
    print_warning "You have uncommitted changes in your working directory"
    echo ""
    echo "Options:"
    echo "  1) Stash changes and continue (git stash)"
    echo "  2) Abort update"
    echo ""

    if [ "$NON_INTERACTIVE" = true ]; then
        print_info "Non-interactive mode: auto-stashing changes..."
        STASH_CHOICE="1"
    else
        read -p "Choose option (1/2): " STASH_CHOICE
    fi

    if [ "$STASH_CHOICE" = "1" ]; then
        print_info "Stashing changes..."
        git stash push -m "ai-maestro-update-$(date +%Y%m%d-%H%M%S)"
        print_success "Changes stashed (use 'git stash pop' to restore)"
    else
        print_warning "Update cancelled"
        exit 0
    fi
fi

echo ""
print_step "$DOWNLOAD" "Fetching latest changes from GitHub..."
echo ""

# Fetch and show what's new
# The plugin submodule is fetched later by `git submodule update`, for the one commit
# the final pointer names. Letting fetch recurse checks every commit in between, and
# one stray pointer to an unpushed plugin commit aborts the whole update (0.60.0).
git fetch --no-recurse-submodules origin main

COMMITS_BEHIND=$(git rev-list HEAD..origin/main --count 2>/dev/null || echo "0")

if [ "$COMMITS_BEHIND" = "0" ]; then
    print_success "You're already on the latest version!"
    echo ""

    # Ask if user wants to reinstall scripts/skills anyway
    if [ "$NON_INTERACTIVE" = true ] || [ -n "${AIM_UPDATER_REEXEC:-}" ]; then
        print_info "Non-interactive mode: reinstalling scripts and skills..."
        REINSTALL="y"
    else
        read -p "Would you like to reinstall scripts and skills anyway? (y/n): " REINSTALL
    fi
    if [[ ! "$REINSTALL" =~ ^[Yy]$ ]]; then
        exit 0
    fi
else
    echo "New commits available: ${GREEN}${COMMITS_BEHIND}${NC}"
    echo ""
    echo "Recent changes:"
    git log HEAD..origin/main --oneline | head -10
    echo ""

    if [ "$NON_INTERACTIVE" = true ]; then
        print_info "Non-interactive mode: proceeding with update..."
        CONFIRM="y"
    else
        read -p "Continue with update? (y/n): " CONFIRM
    fi
    if [[ ! "$CONFIRM" =~ ^[Yy]$ ]]; then
        print_warning "Update cancelled"
        exit 0
    fi

    echo ""
    print_step "$DOWNLOAD" "Pulling latest changes..."
    BEFORE_SHA=$(git rev-parse HEAD)
    git pull --no-recurse-submodules origin main
    print_success "Code updated"

    # This script may have changed in the pull. Bash goes on running the copy it already
    # loaded, so a new step added here would be skipped on this update (0.60.5: the log
    # rotation step ran on the host that had pulled first, and not on the two that updated
    # themselves). Continue once with the new copy; the guard prevents a loop.
    if [ -z "${AIM_UPDATER_REEXEC:-}" ] && ! git diff --quiet "$BEFORE_SHA" HEAD -- update-aimaestro.sh 2>/dev/null; then
        print_info "The update script changed in this update; continuing with the new version..."
        AIM_UPDATER_REEXEC=1 exec bash "$SELF_PATH" "${ORIG_ARGS[@]}"
    fi

    # Detect ecosystem.config.js changes that require PM2 config reload
    if ! git diff --quiet "$BEFORE_SHA" HEAD -- ecosystem.config.js ecosystem.config.cjs 2>/dev/null; then
        ECOSYSTEM_CHANGED=true
    fi
fi

# Get new version
NEW_VERSION=$(grep '"version"' package.json | head -1 | sed 's/.*"version": "\([^"]*\)".*/\1/')

echo ""
print_step "$BUILD" "Installing dependencies..."
# Install and build with the Node the server will run on
if [ -f scripts/use-project-node.sh ]; then . scripts/use-project-node.sh; fi
# node-pty has no Linux prebuilds and runs `node-gyp rebuild` from yarn, which (unlike npm)
# does not put node-gyp on PATH. Borrow the copy bundled with npm (#740).
_npm_gyp_dir="$(dirname "$(readlink -f "$(command -v npm)" 2>/dev/null)" 2>/dev/null)/node-gyp-bin"
if ! command -v node-gyp >/dev/null 2>&1 && [ -x "$_npm_gyp_dir/node-gyp" ]; then export PATH="$_npm_gyp_dir:$PATH"; fi
# Windows will not replace files a running program has open (node-pty, .next): stop the server first.
# The agents keep running in psmux.
if [ "$IS_WINDOWS" = true ]; then
    print_info "Stopping AI Maestro for the update (your agents keep running)..."
    aim_windows ai-maestro.ps1 stop || true
fi
# An odd Node release (23, 25) runs AI Maestro but fails the engine check of its test tools (vitest)
YARN_ENGINES=""
case "$(node -v 2>/dev/null)" in v2[3579].*|v3[13579].*) YARN_ENGINES="--ignore-engines" ;; esac
# Issue 7.1: Don't let yarn install failure abort the entire update under set -e
yarn install --frozen-lockfile $YARN_ENGINES 2>/dev/null || yarn install $YARN_ENGINES || { print_warning "yarn install had warnings but continuing..."; }
print_success "Dependencies installed"

# Issue 7.2: Track build failure so tool reinstallation still proceeds under set -e
BUILD_FAILED=false
# A failed node-pty compile stops yarn before the postinstall runs; restarting then crash-loops (#740)
if ! node scripts/postinstall-node-pty.js --strict; then
    print_error "node-pty (the terminal module) does not load; not restarting, the running version stays up"
    BUILD_FAILED=true
fi
VERIFICATION_WARNINGS=false
ECOSYSTEM_CHANGED=${ECOSYSTEM_CHANGED:-false}

echo ""
print_step "$BUILD" "Building application..."
# Not enough RAM + swap kills the build with no word about memory: say so first, with the fix
if [ "$BUILD_FAILED" = true ]; then
    print_warning "Skipping the build: node-pty does not load (the running version stays as it is)"
elif [ -f scripts/check-build-memory.sh ] && ! bash scripts/check-build-memory.sh; then
    print_warning "Skipping the build: not enough memory (the running version stays as it is)"
    BUILD_FAILED=true
elif AIM_NEXT_DIST_DIR=.next-build yarn build; then
    # Built aside: swap it in only now, so a failed build leaves the running UI's .next untouched
    rm -rf .next.prev && { [ ! -d .next ] || mv .next .next.prev; } && mv .next-build .next && rm -rf .next.prev
    print_success "Build complete"
else
    build_rc=$?
    rm -rf .next-build
    print_warning "Build failed - the running version stays as it is; continuing with tool reinstallation"
    if [ "$build_rc" -eq 137 ]; then
        echo "         The build was KILLED (exit 137): the machine ran out of memory."
        echo "         Add swap or free memory (it needs about 4 GB), then run this again. See docs/LINUX-DEPLOYMENT.md"
    fi
    BUILD_FAILED=true
fi

echo ""
# tmux 3.8 or newer. Safe with sessions running: the running server keeps its program; new clients talk to it
if [ -x scripts/install-tmux.sh ] && ! scripts/install-tmux.sh --check >/dev/null 2>&1; then
    print_step "$BUILD" "Updating tmux..."
    scripts/install-tmux.sh </dev/null || print_warning "tmux not updated (run scripts/install-tmux.sh yourself)"
fi
# Then the newest tmux (macOS: Homebrew; Linux: the release pinned in agent-container/Dockerfile, built from source).
# PATH moves to it only after it reaches the running tmux server; a server is never stopped
if [ -x scripts/install-tmux.sh ] && [ "$IS_WINDOWS" != true ]; then
    node scripts/check-tmux-latest.mjs 2>/dev/null | grep -v 'agent-container' || true
    scripts/install-tmux.sh --latest </dev/null || print_warning "tmux: see the message above (no tmux server was stopped)"
fi

print_step "$ROCKET" "Reinstalling scripts and skills..."

# Check out the submodule content the recorded pointer references, on EVERY
# path — not only when the parent had new commits.
#
# `git pull` moves the gitlink but does NOT update the submodule working tree,
# so install-plugin.sh below would reinstall STALE scripts (old
# statusline/hook/amp-*, old skill descriptions) from the previous submodule
# commit.
#
# This used to live inside the "new commits available" branch. That made
# submodule freshness conditional on PARENT freshness, which are independent:
# if the parent is already current but the submodule drifted — an interrupted
# earlier run, a manual `git pull` beforehand, a failed fetch — the script
# printed "You're already on the latest version!" and skipped the sync
# entirely, leaving stale scripts installed with no warning. Observed on
# mini-lola after v0.36.46: parent at the right commit, submodule 3 commits
# behind, old skill descriptions still installed.
#
# --force overrides local drift; sync first in case .gitmodules moved.
print_step "$DOWNLOAD" "Syncing plugin submodule..."
git submodule sync --recursive >/dev/null 2>&1
if git submodule update --init --recursive --force >/dev/null 2>&1; then
    print_success "Plugin submodule at $(git submodule status plugin 2>/dev/null | awk '{print substr($1,1,8)}')"
else
    print_warning "Submodule update had issues (plugin scripts may be stale)"
fi
echo ""

# Optional modules, when this host has them (each a folder in ~/.aimaestro/modules/).
# Fast-forward only; a host without one, or without access to it, runs without that part. A module with its own
# packages gets them installed (a host that receives the module by copy, without git access, still gets them).
for MODULE_DIR in "$HOME"/.aimaestro/modules/*/; do
    MODULE_DIR="${MODULE_DIR%/}"
    [ -d "$MODULE_DIR" ] || continue
    MODULE_NAME="$(basename "$MODULE_DIR")"
    if [ -d "$MODULE_DIR/.git" ] && ! git -C "$MODULE_DIR" symbolic-ref -q HEAD >/dev/null 2>&1; then
        # Pinned to a commit (added with module add): only the operator moves it, in Settings or with module update
        print_info "Module $MODULE_NAME pinned at $(git -C "$MODULE_DIR" rev-parse --short HEAD)"
    elif [ -d "$MODULE_DIR/.git" ]; then
        if git -C "$MODULE_DIR" pull -q --ff-only origin main >/dev/null 2>&1; then
            print_success "Module $MODULE_NAME at $(git -C "$MODULE_DIR" rev-parse --short HEAD)"
        else
            print_warning "Module $MODULE_NAME did not update (local changes, or no access): $MODULE_DIR"
        fi
    fi
    if [ -f "$MODULE_DIR/package.json" ] && [ -f "$MODULE_DIR/yarn.lock" ]; then
        if (cd "$MODULE_DIR" && yarn install --frozen-lockfile --silent >/dev/null 2>&1); then
            print_success "Module $MODULE_NAME packages installed"
        else
            print_warning "Module $MODULE_NAME packages did not install: run yarn install in $MODULE_DIR"
        fi
    fi
    echo ""
done

# ── v0.21.26 fix: delegate to component installers ──────────────────────
# Previously this section iterated separate script directories.
# Scripts now live in plugin/plugins/ai-maestro/scripts/ (submodule).
# The component installers are the single source of truth for each tool category.
# ─────────────────────────────────────────────────────────────────────────

# 1. AMP messaging scripts + all plugin/scripts/* tools + skills
if [ -f "install-plugin.sh" ]; then
    print_info "Reinstalling AMP messaging & CLI tools..."
    ./install-plugin.sh -y
    print_success "Messaging & CLI tools reinstalled"
else
    print_warning "install-plugin.sh not found - skipping messaging tools"
fi

# 2. Memory tools (optional — skip with --skip-memory)
if [ "$SKIP_MEMORY" != true ] && [ -f "install-memory-tools.sh" ]; then
    print_info "Reinstalling memory tools..."
    ./install-memory-tools.sh -y
    print_success "Memory tools reinstalled"
fi

# 3. Graph tools (optional — skip with --skip-graph)
if [ "$SKIP_GRAPH" != true ] && [ -f "install-graph-tools.sh" ]; then
    print_info "Reinstalling graph tools..."
    ./install-graph-tools.sh -y
    print_success "Graph tools reinstalled"
fi

# 4. Doc tools (optional — skip with --skip-docs)
if [ "$SKIP_DOCS" != true ] && [ -f "install-doc-tools.sh" ]; then
    print_info "Reinstalling doc tools..."
    ./install-doc-tools.sh -y
    print_success "Doc tools reinstalled"
fi

# 5. Agent CLI (optional — skip with --skip-agent-cli)
if [ "$SKIP_AGENT_CLI" != true ] && [ -f "install-agent-cli.sh" ]; then
    print_info "Reinstalling agent management CLI..."
    ./install-agent-cli.sh -y
    print_success "Agent CLI reinstalled"
fi

# 6. Claude Code hooks (optional — skip with --skip-hooks)
if [ "$SKIP_HOOKS" != true ] && [ -f "scripts/claude-hooks/install-hooks.sh" ]; then
    print_info "Reinstalling Claude Code hooks..."
    ./scripts/claude-hooks/install-hooks.sh -y
    print_success "Claude Code hooks reinstalled"
fi

# aim-secret (agents use credentials without seeing them) on the PATH
if [ -x "./scripts/install-aim-secret.sh" ]; then
    ./scripts/install-aim-secret.sh || print_warning "Could not install aim-secret on the PATH"
fi

# The way back in: the `ai-maestro` command, the AI Maestro app (macOS) or menu entry (Linux desktop).
# Refreshes what is there; never turns start-at-login on by itself (see scripts/install-launcher.sh).
if [ "${AIM_NO_LAUNCHER:-}" != "1" ] && [ -x "./scripts/install-launcher.sh" ]; then
    ./scripts/install-launcher.sh </dev/null || print_warning "Could not install the AI Maestro launcher (AIM_NO_LAUNCHER=1 skips it)"
fi

# safe-psql (the agentic-sql skill's SQL gate) on the PATH, in a private Python environment
if [ -x "./scripts/install-safe-psql.sh" ]; then
    ./scripts/install-safe-psql.sh || print_warning "Could not set up safe-psql (the agentic-sql skill will say so and stop)"
fi

# 7. Marketplace plugin auto-updates via Claude Code /install update
# No manual sync needed — the ai-maestro-plugins repo is the single source

# Issue 7.12: Capture verification exit code instead of piping to || true
if [ -f "verify-installation.sh" ]; then
    echo ""
    print_info "Running installation verification..."
    if ! ./verify-installation.sh; then
        print_warning "Some verification checks failed. Review the output above."
        VERIFICATION_WARNINGS=true
    fi
fi

# Log rotation (B013): cap the pm2 and hook logs at 50 MB, trim any already past the cap.
# Idempotent, and it never fails the update.
echo ""
if [ "$IS_WINDOWS" = true ]; then
    : # scripts/windows/service.mjs caps its own log at 50 MB
else
    print_step "$BUILD" "Setting up log rotation..."
    bash "$(pwd)/scripts/setup-log-rotation.sh" "$(pwd)" || print_warning "Log rotation setup failed (not fatal)"
fi

# Check if PM2 is managing ai-maestro
echo ""
if [ "$IS_WINDOWS" = true ]; then
    # Started again even after a failed build: it was stopped above, and the last good build may still be there
    print_step "$RESTART" "Starting AI Maestro..."
    if aim_windows ai-maestro.ps1 start; then print_success "AI Maestro is running"
    else print_warning "AI Maestro did not start; look at: ai-maestro logs"; fi
elif command -v pm2 &> /dev/null; then
    if pm2 list | grep -q "ai-maestro"; then
        if [[ "$BUILD_FAILED" != "true" ]]; then
            if [ "$ECOSYSTEM_CHANGED" = true ]; then
                print_warning "ecosystem.config.js changed — reloading PM2 config..."
                pm2 delete ai-maestro 2>/dev/null || true
                pm2 start ecosystem.config.js 2>/dev/null || pm2 start ecosystem.config.cjs 2>/dev/null || {
                    print_error "Failed to start with ecosystem config — falling back to pm2 restart"
                    pm2 start "yarn start" --name ai-maestro
                }
            else
                print_step "$RESTART" "Restarting AI Maestro via PM2..."
                # pm2 has answered "Process N not found" for a process it lists (2026-10-31): retry once
                pm2 restart ai-maestro || { sleep 3; pm2 restart ai-maestro; } || print_warning "pm2 restart reported an error"
            fi
            print_success "AI Maestro restarted"

            # Wait a moment for startup
            sleep 2

            # Check status
            if pm2 list | grep "ai-maestro" | grep -q "online"; then
                print_success "AI Maestro is running"
            else
                print_warning "AI Maestro may not have started correctly"
                echo "         Check logs with: pm2 logs ai-maestro"
            fi
        else
            print_warning "Skipping PM2 restart due to build failure"
            echo "         Fix the build errors and run: pm2 restart ai-maestro"
        fi
    else
        print_info "AI Maestro not found in PM2 process list"
        echo "         Start it with: pm2 start ecosystem.config.js"
    fi
else
    print_info "PM2 not installed - skipping automatic restart"
    echo "         Start manually with: yarn start"
fi

# A system-level boot entry from 2025 (com.aimaestro.pm2) starts pm2 before anyone logs in, where AI Maestro cannot
# read the Keychain: after a restart every vault secret looks missing (2026-11-30). The installer now uses a login item.
LEGACY_BOOT_PLIST="${AIM_LEGACY_BOOT_PLIST:-/Library/LaunchDaemons/com.aimaestro.pm2.plist}"
if [ "$(uname -s)" = "Darwin" ] && [ -f "$LEGACY_BOOT_PLIST" ]; then
    echo ""
    print_warning "An old boot entry starts AI Maestro before you log in, where it cannot read your Keychain: $LEGACY_BOOT_PLIST"
    echo "         Remove it in a Terminal window (it asks for your password):"
    echo "         sudo launchctl bootout system/com.aimaestro.pm2; sudo rm $LEGACY_BOOT_PLIST"
    VERIFICATION_WARNINGS=true
fi

# Report accumulated warnings from verification, then the result
if [ "$VERIFICATION_WARNINGS" = true ]; then
    echo ""
    print_warning "Installation verification reported issues - review the warnings above"
fi

# A failed build must not look like a good update: whoever runs this checks the exit code (2026-12-23)
if [ "$BUILD_FAILED" = true ]; then
    echo ""
    print_error "Update FAILED: the app was not built, so this computer still has the old version of it"
    echo "         The reason is above, at \"Building application\". Fix it and run this again."
    echo "         If it gives no reason, the machine may have run out of memory: see docs/LINUX-DEPLOYMENT.md"
    exit 1
fi

echo ""
echo "╔════════════════════════════════════════════════════════════════╗"
if [ "$VERIFICATION_WARNINGS" = true ]; then
echo "║               Update Complete (with warnings)                  ║"
else
echo "║                     Update Complete!                           ║"
fi
echo "╚════════════════════════════════════════════════════════════════╝"
echo ""

if [ "$CURRENT_VERSION" != "$NEW_VERSION" ]; then
    echo "Updated: ${YELLOW}${CURRENT_VERSION}${NC} → ${GREEN}${NEW_VERSION}${NC}"
else
    echo "Version: ${GREEN}${NEW_VERSION}${NC} (reinstalled)"
fi

echo ""
print_info "What's updated:"
echo "   • Application code and dependencies (git pull + yarn build)"
echo "   • AMP messaging scripts (amp-*.sh)"
echo "   • Agent files scripts (afp-*.sh)"
echo "   • Agent CLI (aimaestro-agent.sh, agent-helper.sh)"
echo "   • Memory, graph, and docs CLI tools"
echo "   • Claude Code skills and hooks"
echo ""

print_warning "IMPORTANT: Restart your Claude Code sessions to reload updated skills"
echo "           In each tmux session:"
echo "           1. Exit Claude Code (type 'exit' or Ctrl+D)"
echo "           2. Restart Claude Code (type 'claude')"
echo ""
