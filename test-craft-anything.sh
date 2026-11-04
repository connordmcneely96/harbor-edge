#!/usr/bin/env bash
# Runs the Craft Anything CLI tests (GOAL #45) offline: help, study (stubbed fetch), refusals,
# and the /_intake/craft route for GET ?cmd= and MCP-style POST {"command": "…"}.
# Also part of `npm test`. Usage: ./test-craft-anything.sh
set -euo pipefail
cd "$(dirname "$0")"
exec node --import ./test/hooks.mjs --test test/craft-anything.test.mjs
