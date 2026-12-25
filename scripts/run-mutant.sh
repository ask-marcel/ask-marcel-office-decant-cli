#!/usr/bin/env bash
#
# The test command of Stryker (stryker.conf.json), run in its sandbox for each mutant: first the tests that
# reach the mutated file through imports, and then, only when these pass, all tests of src. So a mutant that
# they catch ends early, and one that lives has passed all of src, as with `bun test src` alone.
#
# The first tests are only a way to end early. Whenever they are not known, all of src decides alone:
# when the list cannot be made, when no test reaches the file, when its tests do not pass by themselves
# without a mutant, and when the file of the mutant is not found.
#
# Stryker gives the number of the mutant and not its file, but the number stands in the sandbox copy of that file.
# Its first run has no mutant. That run makes the list and tries each line of it, so the list is new in each run
# of Stryker, and the time limit of a mutant, which Stryker takes from the first run, holds for both steps.
set -uo pipefail

near=.near-tests
number=${__STRYKER_ACTIVE_MUTANT__:-}

# Every run has the same options. --bail: one failed test is enough. --timeout: a slow computer kills no mutant.
# Only the end of what they print goes on. Stryker takes 1 MiB of it at most: over that it stops the command and counts the
# mutant as killed. On CI, bun prints a line for each test that passed, some 750 KB for src (2026-12-25).
tests() { bun test "$@" --preload ./src/test-helpers/no-token-preload.ts --bail --timeout 600000 2>&1 | tail -c 100000; }

# The files of the sandbox with this text in them, one a line, in the same order on each computer.
holding() { grep -rlF --include='*.ts' -- "$1" src | LC_ALL=C sort; }

# Two tries, since a test that fails by chance would only make the run slow.
passes() { tests "$@" || tests "$@"; }

if [ -z "$number" ]; then
  rm -f "$near" "$near.made"
  if holding 'stryMutAct_9fa48("' | xargs bun run ../../scripts/near-tests.ts >"$near.made"; then
    while IFS=$'\t' read -r file reaching; do
      # shellcheck disable=SC2086 # one path a word; a path with a space fails here, and then src decides alone
      if passes $reaching </dev/null >/dev/null; then printf '%s\t%s\n' "$file" "$reaching" >>"$near"; fi
    done <"$near.made"
  fi
  tests src
  exit
fi

# With no such file, or with two, no line of the list has this text as its path.
file=$(holding "stryMutAct_9fa48(\"${number}\")")
reaching=$(awk -F'\t' -v file="$file" '$1 == file { print $2 }' "$near" 2>/dev/null)
# shellcheck disable=SC2086
if [ -n "$reaching" ]; then tests $reaching || exit 1; fi
tests src
