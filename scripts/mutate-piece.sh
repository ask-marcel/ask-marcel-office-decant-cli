#!/usr/bin/env bash
#
# One piece of the mutation gate of .github/workflows/ci.yml: Stryker over the files that
# scripts/mutation-plan.ts gave this job in MUTATE_FILES, joined by commas, with the break for the
# piece and for each of its files. It fails on a piece without files, and when Stryker did not take
# each file it was given: a path that matches nothing is left out by Stryker without an error.
set -euo pipefail

if [ -z "${MUTATE_FILES:-}" ]; then
  echo "mutate-piece: this piece has no file, and the plan never makes such a piece" >&2
  exit 1
fi

given=$(tr ',' '\n' <<<"$MUTATE_FILES" | wc -l | tr -d ' ')
echo "mutate-piece: testing ${given} file(s)"
tr ',' '\n' <<<"$MUTATE_FILES" | sed 's/^/  /'

rm -f reports/mutation/file-scores.json
log=$(mktemp)
trap 'rm -f "$log"' EXIT

# Without the html reporter, as in the daily sweep: nobody reads that report on CI, and it is one
# string of all mutants.
bunx stryker run --mutate "$MUTATE_FILES" --reporters clear-text,progress,file-scores | tee "$log"

taken=$(sed -nE 's/.*Instrumented ([0-9]+) source file\(s\).*/\1/p' "$log" | head -n 1)
if [ "$taken" != "$given" ]; then
  echo "mutate-piece: Stryker took ${taken:-no} file(s) of the ${given} it was given" >&2
  exit 1
fi

bun run scripts/check-mutation-files.ts
