#!/usr/bin/env bash
# Many random rounds of the promise "nothing that was chosen gets lost" (src/test-helpers/first-copy-rounds.ts).
# The tests run a few of them. Run many after each change of how the chosen sources are kept.
# Usage: bash scripts/first-copy-random.sh [rounds, 3000] [first round, 0]
set -euo pipefail

FIRST_COPY_ROUNDS="${1:-3000}" FIRST_COPY_FROM="${2:-0}" ASKMARCEL_TOKEN_COMMAND=/bin/false bun test src/composition/first-copy-random.test.ts
