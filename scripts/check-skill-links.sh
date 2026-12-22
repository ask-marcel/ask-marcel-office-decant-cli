#!/usr/bin/env bash
#
# Warning: a skill of .claude/skills/ that git wrote as a text file, so no agent loads it.
#
# The atelier entries of .claude/skills/ are symbolic links to .agents/skills/. A clone where git
# makes no symbolic links (core.symlinks false, the usual case on Windows) holds a small text file
# with the path in place of each link. No agent loads such a skill, and nothing says so. The
# pre-commit hook runs this check on every commit. It only warns: it exits 0 also when it warns, and
# the hook goes on also when this script fails. ask-marcel/ask-marcel carries the same check.
#
# Usage: bash scripts/check-skill-links.sh [top of the repository]   # default: the current folder
set -euo pipefail

found=0
for entry in "${1:-.}"/.claude/skills/*; do
  if [ -f "$entry" ]; then
    echo "  warning: .claude/skills/$(basename "$entry") is a text file, not a link or a folder: no agent loads this skill" >&2
    found=1
  fi
done

if [ "$found" -eq 1 ]; then
  {
    echo "  until it is repaired, read .agents/skills/<name>/SKILL.md directly"
    echo "  repair: git config core.symlinks true, then git checkout -- .claude/skills (on Windows, turn on developer mode first)"
  } >&2
fi
