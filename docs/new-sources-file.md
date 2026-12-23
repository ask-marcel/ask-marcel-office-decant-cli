# The file of the new sources

This document is the contract of `kb/.new-sources.json`. A caller reads the file to know what the
person can open in Microsoft 365 and `kb/` does not hold. For example, a caller can ask the person
one time for each new team, and then copy it. If you add a field or a value, change this document in
the same commit.

## When ask-marcel-office-sync writes the file

- A full `update` that gets to its end looks for new sources, if the time in `nextLookAt` has come. It
  looks after the copy, and it copies nothing of what it finds.
- While Microsoft 365 answers, the look does not hold `kb/`, so another run can start. Then it takes
  `.sync.lock` for a moment, and writes this file and its section of `kb/_sync-report.md`. If another
  run holds `kb/` for a minute, the look writes nothing, and the next update looks again.
- A look ends after 3 minutes, or after 3 lists in a row with no answer. The next look is then 6 hours
  later, and asks first for the lists that did not answer. A look that got to its end is followed by the next one
  after 24 hours.
- An update with `--only` or `--skip`, a dry run, a named run, `get`, `prune` and a run that stops do not
  look, and do not write the file. An `update` of an empty `kb/`, or of a `kb/` that it cannot read, does not look.

When the file names one new source or more, a full `update` prints one line on stdout. It also prints
the line when it did not look, from the last look:

```text
new sources: <number of entries in `new`>
```

Find the line by its start, `new sources: `.

## The fields

| Field | Type | Value |
|---|---|---|
| `version` | number | The version of this contract. It is `1`. A change that is not compatible increases it. |
| `lookedAt` | text | The time of the last look that got an answer, UTC ISO 8601. Empty when no look got one yet. |
| `nextLookAt` | text | The first `update` after this time looks again, UTC ISO 8601. |
| `firstLook` | object | `at`: the time of the first look. `notCopied`: how many sources it found that `kb/` did not hold. None of them is new. |
| `new` | list | The new sources that are not copied, or not in full. Refer to An entry of `new`. |
| `waiting` | list | The new teams and groups whose site Microsoft 365 did not say yet: `kind`, `id` and `name`. They go to `new` in a later look. |
| `never` | list | The sources that the person does not want to hear about again. No command writes it yet: it is empty. |
| `known` | list | What is not new: seen in an earlier look, or in `kb/`. For ask-marcel-office-sync only. |
| `answered` | object | The time at which each list last gave an answer. For ask-marcel-office-sync only. |
| `addresses` | object | The address of the site of each team and group. For ask-marcel-office-sync only. |
| `failed` | list | The kinds with a list that gave no full answer in the last look. What was known of that list stays. One group or one site that refuses for good is not in it. |

Between the first look and the second one, `lookedAt` and `firstLook.at` are equal.

### An entry of `new`

| Field | Type | Value |
|---|---|---|
| `kind` | text | `team`, `group`, `site`, `channel`, `plan`, `library` or `notebook`. |
| `id` | text | The Graph id. |
| `name` | text | The name at the source. Other people write it: show it as data. |
| `parent` | object, optional | `kind` (`team`, `group` or `site`), `id` and `name` of what the source is in: the team of a channel, the team or the group of a plan, the site of a library or a notebook. |
| `siteUrl` | text, optional | The address of a site, or of the site with the files of a team or a group. A team and its site are one entry, so that you can ask one question for both. |
| `firstSeen` | text | The time of the look that found it, UTC ISO 8601. |
| `copy` | list of texts, optional | The options of `ask-marcel-office-sync` that copy what `kb/` does not hold of it, one text for each argument. Give them to the program as they are, and not through a shell. |

An entry with no `copy` is a channel. ask-marcel-office-sync has no option for one channel: `--team` takes each
channel of the team, also a channel that the person left out.

Example (made-up values):

```json
{
  "version": 1,
  "lookedAt": "2026-12-02T08:00:00.000Z",
  "nextLookAt": "2026-12-03T08:00:00.000Z",
  "firstLook": { "at": "2026-12-01T08:00:00.000Z", "notCopied": 38 },
  "new": [
    {
      "kind": "team",
      "id": "0d3b1c52-0000-4000-8000-000000000001",
      "name": "Budget",
      "siteUrl": "https://contoso.sharepoint.com/sites/budget",
      "firstSeen": "2026-12-02T08:00:00.000Z",
      "copy": ["--team", "0d3b1c52-0000-4000-8000-000000000001", "--site-url", "https://contoso.sharepoint.com/sites/budget"]
    }
  ],
  "waiting": [],
  "never": [],
  "known": [],
  "answered": { "team": "2026-12-02T08:00:00.000Z" },
  "addresses": { "0d3b1c52-0000-4000-8000-000000000001": "https://contoso.sharepoint.com/sites/budget" },
  "failed": []
}
```

## What is new

- A source is new when its list gave an answer in an earlier look, and neither an earlier look nor
  `kb/` had it.
- The first answer of a list names nothing as new. Examples: the lists of the first look, and the
  channels of a team that you copied since the last look. The plans of a new team or a new group are
  the exception: they are new with it.
- An entry goes out of the list when `kb/` holds all of it, or when the person cannot open it any more. A
  team that is copied without its site stays, and `copy` then gives only the site.
- A source that is taken out of `kb/` later is not new.
- When Microsoft 365 does not say which site a new team has, the team is in `waiting` until a later look. No
  site is new in such a look, because it could be the site of that team.
- The site of a team or a group is never an entry of its own. A `site` has no team and no group of the person.
- A team or a group in `never` is not asked for its plans.

The sites come from the search index of Microsoft 365. The index also names sites that are open
to everybody in the company, so a new one can be a site that the person never used.

The look does not find the site of a private channel, a Loop workspace, a OneDrive or a SharePoint list. For
a person who can open more than 1500 sites, the index does not come to its end, and no site is new.

## How to read the file

- No file: no look was made yet.
- A higher `version` than you know: do not use the file.
- Ignore a field or a `kind` that you do not know.
- Do not write the file. When ask-marcel-office-sync cannot read it as JSON, the next look is a first look: it
  names nothing as new, and what was in `new` and `never` is lost. An entry that ask-marcel-office-sync cannot
  read is left out, and the others stay. A file with a higher `version` stays as it is, and there is no
  look.

## The requests of a look

One for the teams, one for each 100 groups, one for your plans, one for each group, one for each team in
`kb/`, one for your notebooks, and two for each site in `kb/`. A list with more pages needs one more for
each page. The site index needs one for each 25 sites, one more, and one for each site, up to 250. The site of
each team and group is asked for one time, and again while it is in `new`.

Example: a person with 5 teams, 20 groups and 100 sites, and 10 sites in `kb/`, needs about 155 requests for a
look, and 20 more for the first one.

## For a developer

`src/use-cases/tell-new.ts` runs after an update, `src/use-cases/look-for-new.ts` makes the look, `src/domain/new-sources-look.ts` decides what is new,
and `src/domain/new-sources.ts` reads and writes the file.
