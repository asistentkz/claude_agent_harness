#!/bin/sh
# agent-harness installer bootstrap for macOS and Linux.
# Checks Node.js >= 20, then runs scripts/install.mjs with the same arguments.
set -eu

DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)

hint() {
  case "$(uname -s)" in
    Darwin) echo "  brew install node" ;;
    *) echo "  sudo apt-get install -y nodejs   (or the package manager of your distribution)" ;;
  esac
}

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 20+ not found. Install it:"
  hint
  echo "Then run ./install.sh again."
  exit 1
fi

major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$major" -lt 20 ]; then
  echo "Node.js $(node --version) is too old: version 20 or newer is required."
  hint
  exit 1
fi

# Dependencies exactly as in package-lock.json (npm ci); reinstalled when the lock is newer than node_modules.
LOCK="$DIR/scripts/package-lock.json"
MARK="$DIR/scripts/node_modules/.package-lock.json"
need=0
if [ ! -f "$MARK" ]; then
  need=1
elif [ -f "$LOCK" ] && [ -n "$(find "$LOCK" -newer "$MARK")" ]; then
  need=1
fi
if [ "$need" -eq 1 ]; then
  if [ -f "$LOCK" ]; then
    npm_cmd=ci
  else
    npm_cmd=install
  fi
  if ! (cd "$DIR/scripts" && npm "$npm_cmd" --no-audit --no-fund --loglevel=error); then
    echo "npm $npm_cmd failed in $DIR/scripts: see the output above, fix it and run ./install.sh again."
    exit 1
  fi
fi

exec node "$DIR/scripts/install.mjs" "$@"
