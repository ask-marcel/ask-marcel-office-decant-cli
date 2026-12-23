#!/usr/bin/env bash
#
# The verdict of ci.yml, the check `gates` that the branch rule requires: green only when the job
# `checks`, the mutation plan and every mutation piece succeeded. GitHub gives a matrix one result,
# `success` only when each of its jobs succeeded. The pieces may be skipped in one case: the plan
# succeeded and counted no changed file to mutate. Everything else, an empty value too, is red.
#
# Inputs, set by ci.yml: CHECKS, PLAN and MUTATION (the results of the jobs), PIECES (the count).
set -euo pipefail

echo "verdict: checks=${CHECKS:-} plan=${PLAN:-} pieces=${PIECES:-} mutation=${MUTATION:-}"

if [ "${CHECKS:-}" = success ] && [ "${PLAN:-}" = success ]; then
  if [ "${PIECES:-}" = 0 ] && [ "${MUTATION:-}" = skipped ]; then
    echo "verdict: green, no changed file is in the mutation scope"
    exit 0
  fi
  if [[ "${PIECES:-}" =~ ^[1-9][0-9]*$ ]] && [ "${MUTATION:-}" = success ]; then
    echo "verdict: green, with ${PIECES} mutation piece(s)"
    exit 0
  fi
fi

echo "verdict: red, a job of this run did not succeed" >&2
exit 1
