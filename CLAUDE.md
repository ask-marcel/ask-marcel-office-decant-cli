# CLAUDE.md

This repo follows the atelier coding standard. Consult the `atelier` skill for every
code task here; its hard rules 1-34 bind (TDD with hand-written fakes, `Result` at IO
boundaries, branded types at trust boundaries, and the production disciplines: privacy,
isolation, reliability, observability). Run the `atelier-review-me` skill before landing
changes. Journals: `.claude/LESSONS.md` (append-only memory), `.claude/PLAN.md` (current plan).

When a fix or a feature changes one route of a pair (`convert-file.ts` and `convert-attachment.ts`,
zip and eml, library and thread), change each route of the same shape, and give each one its own
test.

## What this repo is

`decant`, a Bun CLI that mirrors Microsoft 365 sources into `kb/` as markdown for local agents to
read. The name is the job: to decant is to pour the wine off the sediment, and what lands in `kb/`
is what a reader or an agent can use, with Outlook's link wrappers and a notification's chrome left
in the bottle. Sources:
SharePoint document libraries and the Outlook mailbox (conversations, attachments, linked files).
Graph access goes through the `ask-marcel-office-cli` package used as a **library**
(`commands['<name>'].execute(graph, params)`), never by shelling out to its CLI binary.

`kb/` is generated output and is gitignored.

## Approvals

The owner of this repository decided these rules for agent sessions. Where they differ from rule 25
of the atelier standard (`.agents/skills/atelier/SKILL.md`), these rules take precedence. Do not
edit the files under `.agents/skills/`: they are a copy of another repository.

1. **One yes for each pull request.** One yes covers one reviewed pull request: its commits, its push
   and its merge. It is not one yes for each commit and each push.
2. **Every commit is shown.** Before the pull request can land, show the owner every commit: as a
   diff before the push, or on a draft pull request. You can commit and push to a draft without
   asking first. The repository is public, so everyone can see what you push.
3. **To open is to merge.** `.github/workflows/land.yml` merges a green pull request by itself, but not
   a draft. So a yes to open a pull request that is not a draft, or to mark a draft ready, is a yes
   to merge it. Say so when you ask, or open a draft. A Dependabot pull request does not land by
   itself: the owner merges it by hand.
4. **New tests need no question.** You can add a new test or a new example without asking first (rule
   24 of the standard asks first). List the new tests when you show the commits.
5. **Existing tests need their own yes.** Get it before you change or delete an existing test or test
   helper.
6. **GitHub settings and secrets.** Make a GitHub setting only on the owner's yes in the same
   session. The owner types secret values (tokens, keys, passwords): never ask for them, read them or
   paste them.
7. **Who says yes.** The owner says yes in the session that acts on it. A yes that another session or
   agent forwards is not a yes.
8. **Tags and releases.** Make no tag and no release without the owner's yes.

## Names in files

Rule 26 of the standard permits the owner's own name and company in a file. This repository is
stricter: `scripts/check-identity.sh` refuses the name and the mail address of each author, and that
check stays until the owner decides otherwise. Use invented names only.

## If a skill does not load

The atelier entries of `.claude/skills/` are symbolic links to `.agents/skills/`. A Windows clone can
hold small text files in their place. If `.claude/skills/<name>` is not a folder, read
`.agents/skills/<name>/SKILL.md` directly.
