#!/usr/bin/env bash
#
# Run Stryker mutation testing on the files that changed, plus any uncommitted edits and untracked
# files: an optional check while iterating. The CI gate (.github/workflows/ci.yml, every pull
# request and push) takes the changed lines from here and tests only these, in parallel pieces and for
# a limited time. The full sweep is .github/workflows/mutation.yml, started by hand.
#
# The base ref: BASE= wins; under GitHub Actions the range is the pull request's base branch or, on
# a push, github.event.before..HEAD (ci.yml exports it as GITHUB_EVENT_BEFORE; the zero SHA of a new
# branch falls back to HEAD~1 with one line that says so, and a SHA that is not a commit in the clone
# fails the run, since the files the push changed cannot be known). A repository's first push has
# neither a before nor a HEAD~1: every file in scope is new, so all of them are mutated, against the
# empty tree. Without this a push to main has HEAD == origin/main and the run would test nothing.
#
# Locally the default is the branch's push ref (`@{push}`): the files changed since your last push.
# A branch never pushed falls back to origin/main. Skip the ref refresh with MUTATE_NO_FETCH=1:
#
#   BASE=HEAD~3 bun run mutate:changed
#
# `--list` prints the files it would mutate, one a line, and runs nothing. `--lines` does the same with the
# changed lines of each file (scripts/changed-lines.ts), without a file that has none, as one that only
# moved: scripts/mutation-plan.ts divides them into the parallel jobs of ci.yml. What it says for a person
# then goes to stderr.
#
# See skills/atelier/references/workflow.md (Mutation testing). Its cases are pinned by
# scripts/mutate-changed.test.ts.

set -euo pipefail

list=""
if [ "${1:-}" = "--list" ] || [ "${1:-}" = "--lines" ]; then
  list=$1
  exec 3>&1 1>&2
fi

zero_sha=0000000000000000000000000000000000000000
first_push=""
if [ -n "${BASE:-}" ]; then
  :
elif [ -n "${GITHUB_BASE_REF:-}" ]; then
  BASE="origin/${GITHUB_BASE_REF}"
elif [ "${GITHUB_EVENT_NAME:-}" = "push" ]; then
  before="${GITHUB_EVENT_BEFORE:-}"
  if [ -n "$before" ] && [ "$before" != "$zero_sha" ] && git rev-parse --quiet --verify "${before}^{commit}" >/dev/null 2>&1; then
    BASE="$before"
  elif [ -n "$before" ] && [ "$before" != "$zero_sha" ]; then
    echo "mutate:changed: the push's earlier tip $before is not a commit in this clone (the history is not complete, or the tip was rewritten): cannot know which files the push changed" >&2
    exit 1
  elif git rev-parse --quiet --verify "HEAD~1^{commit}" >/dev/null 2>&1; then
    echo "mutate:changed: the push has no earlier tip (a new branch): base HEAD~1"
    BASE=HEAD~1
  else
    BASE=$(git hash-object -t tree /dev/null)
    first_push=1
  fi
elif push_ref=$(git rev-parse --abbrev-ref --symbolic-full-name '@{push}' 2>/dev/null) \
     && git rev-parse --quiet --verify "${push_ref}^{commit}" >/dev/null 2>&1; then
  BASE="$push_ref"
else
  BASE=origin/main
fi

# `origin/*` is a LOCAL cache of the remote, moved only by a fetch. Against a stale ref the range
# still holds commits pushed long ago. Refresh it, but never fail the run on a network error.
if [ -z "${MUTATE_NO_FETCH:-}" ] && [ "${BASE#origin/}" != "$BASE" ]; then
  git fetch --quiet origin "${BASE#origin/}" || true
fi

# An unknown BASE makes every diff below fail, and the `|| true` on the pipeline turns that into
# "no files changed" plus exit 0: a green run that mutated nothing. Fail loudly instead.
if [ -n "$first_push" ]; then
  echo "mutate:changed: the repository's first push (no before, no HEAD~1): every file in scope is new"
elif ! git rev-parse --verify --quiet "$BASE^{commit}" >/dev/null; then
  echo "mutate:changed: base ref '$BASE' does not exist (fetch it, or set BASE=)" >&2
  exit 1
else
  echo "mutate:changed: base ${BASE} $(git rev-parse --short "$BASE")" \
       "($(git log -1 --format=%cr "$BASE")), HEAD +$(git rev-list --count "$BASE"..HEAD)"
fi

# Without a common ancestor the diff against BASE fails, and the `|| true` below would hide it.
if [ -z "$first_push" ] && ! git merge-base "$BASE" HEAD >/dev/null; then
  echo "mutate:changed: '$BASE' and HEAD have no common ancestor in this clone: cannot know which files changed" >&2
  exit 1
fi

# Files that differ from BASE plus uncommitted/staged edits, intersected
# with the mutation scope.
#
# The `ls-files --others` line is not redundant with the diffs above it: a file
# that has never been added is in no diff at all, so a brand-new module would
# score nothing and read as passing. That is the case this check exists for,
# since new code is where surviving mutants actually live. `--exclude-standard`
# keeps gitignored files out.
#
# git writes a name with a sign outside ASCII in quotes, which no pattern below would match.
names() { git -c core.quotePath=false "$@"; }
# bash turns `set -e` off inside `$( )`. Without it here, only the last question to git could fail the run.
changed=$( set -e; {
  if [ -n "$first_push" ]; then names diff --name-only --diff-filter=ACMR "$BASE" HEAD
  else names diff --name-only --diff-filter=ACMR "$BASE"...HEAD; fi
  names diff --name-only --diff-filter=ACMR HEAD
  names diff --cached --name-only --diff-filter=ACMR
  names ls-files --others --exclude-standard
} | sort -u)

# A name with a quote, a tab or another control sign stays in quotes all the same, and would drop out
# of the list below without a word.
if quoted=$(grep -E '^"src/(domain|use-cases)/' <<<"$changed"); then
  echo "mutate:changed: git can only write this name in quotes, so the file cannot be tested: rename it: ${quoted}" >&2
  exit 1
fi

files=$(grep -E '^src/(domain|use-cases)/' <<<"$changed" \
  | grep -E '\.ts$' \
  | grep -vE '\.test\.ts$' \
  | grep -vE '/ports/' \
  || true)

if [ -z "$files" ]; then
  echo "mutate:changed: no files in mutation scope changed since ${BASE}"
  exit 0
fi

count=$(echo "$files" | wc -l | tr -d ' ')
echo "mutate:changed: testing ${count} file(s) (base: ${BASE})"

if [ "$list" = "--list" ]; then
  echo "$files" >&3
  exit 0
fi
if [ "$list" = "--lines" ]; then
  # From the commit where the branch began, so a line that only BASE changed since then is not one of ours.
  since=$BASE
  [ -n "$first_push" ] || since=$(git merge-base "$BASE" HEAD)
  bun run "$(dirname "$0")/changed-lines.ts" "$since" <<<"$files" >&3
  exit 0
fi

# Stryker's --mutate takes ONE comma-separated value; repeated flags
# overwrite each other (the CLI keeps only the last one), so join the list.
mutate_arg=$(echo "$files" | paste -sd, -)

# Run fresh. Stryker's incremental cache keys on source-file hashes, so a
# test-only change (a stronger assertion, same source) does not invalidate it
# and the score reports stale. Clear it so this pre-stage check is trustworthy.
rm -f reports/stryker-incremental.json
# The report the per-file check reads is written by this run alone, so a run that fails to write one
# fails the check rather than passing it on an earlier run's numbers.
rm -f reports/mutation/file-scores.json

bunx stryker run --mutate "$mutate_arg"

# The run above breaks on the total of the files it mutated; this breaks on any one file under the
# same threshold, which the total hides when the other files carry it.
bun run scripts/check-mutation-files.ts
