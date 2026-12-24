# The file of what was chosen

This document is the contract of `kb/.chosen-sources.json`. A caller reads it to know which chosen
sources are not in the knowledge base yet, also when no folder exists for them. If you add a field or a
value, change this document in the same commit.

Only ask-marcel-office-sync writes this file, while it holds `kb/.sync.lock`. Do not change it.

## When ask-marcel-office-sync writes the file

- A named run, or a sync from the picker, writes down what you chose before it reads the first list or
  source. If the file cannot be written, the run stops and copies nothing.
- An entry goes when its source is in the knowledge base. Thus a run that was refused, stopped or
  killed loses nothing: each `update` goes on with what is in the file. `--only` and `--skip` leave out
  entries too, and the entries that they leave out stay. Such an update still names them and ends with 3: for
  example `update --only mailbox` while a team is missing, although the mailbox itself is complete.
- A run in which you choose what the copy has already writes the file too: the choice goes in before the first question
  to Microsoft 365 and out at the end, so the file ends with the same words. An `update` with nothing missing does not write it.
- What you choose of a site or a team at different times is added together. A wrong answer to the question
  which libraries or channels to take changes nothing in the file.
- With two empty lists, or with no file, nothing is missing.
- A file that ask-marcel-office-sync cannot read stops the run, and stays as it is. The same holds for one field in a
  damaged form: an entry is never read without it. The message names the file. Put an earlier version of the file back,
  or delete it, and choose your sources again. What is in the knowledge base stays. When a newer version wrote the
  file (`version`), do not delete it: update ask-marcel-office-sync.
- A dry run does not write it. A name that no source has is not kept.
- The people directory is never in it, because each sync of it costs a question for each person. When it is refused,
  the run names it as failed, and no update asks for it by itself: run `ask-marcel-office-sync --people` again. An
  entry with the kind `people` from an earlier version goes at the next run.
- "Every site" means the sites of the day that the list came. A site made later is not added. (To Do is
  different: each update takes every list, if you chose that.)

## The form

| Field | Type | Value |
|---|---|---|
| `version` | number | The version of this contract. It is `1`. A change that is not compatible increases it: a new `kind`, or a new field beside `sources` and `asked`. A new field of an entry does not: an older version keeps it, until the same source is chosen again. |
| `sources` | list | The sources that are known by name and are missing, whole or in part. |
| `asked` | list | The lists that are still to be read, for example the list of your teams. |

Each entry of the two lists has these fields. The order of the fields is not fixed, and a field with no
value is absent.

| Field | In | Value |
|---|---|---|
| `kind` | both | The same values as `source_kind` in [problems-file.md](problems-file.md), without `people`. |
| `id` | `sources` | The Graph id of the source. |
| `name` | both | The name of the source, or what was asked for, for example `every team`. |
| `since` | both | The day it was chosen, `YYYY-MM-DD`. |
| `reason` | both | Why the last try brought nothing, with the words of the problem file. Absent when there was no try. |
| `refused` | both | The days, three at most, on which Microsoft 365 gave a refusal that lasts. |
| `asked` | both | The last of these days, or of the later days on which it was asked for. |
| `parts` | `sources` | The missing libraries of a site or channels of a team: `id`, `name`, `reason`, `refused`, `asked`. |
| `unlisted` | `sources` | `true` when `parts` is there and you chose more of the source, but its list of libraries or channels is still to be read. |
| `of` | `asked` | The groups or sites whose own list is missing, when the others gave theirs. The same fields as `parts`. |
| `open` | both | `true` when you must still choose the libraries or channels. |

`ask`, `wanted`, `follow`, `site`, `groupId` and `webUrl` are for ask-marcel-office-sync only.

An entry is missing, except when `refused` has three days. Then you have no access to it, or Microsoft
365 cannot give it. The same holds for each entry of `parts` and `of`; when none of them is missing, the
source misses nothing.

With `unlisted`, the `refused`, `asked` and `reason` of the entry are about its list only, and each part counts by
itself. The source is missing when one of its parts is missing, or when the list has not three days in `refused`.

Example (made-up values):

```json
{
  "version": 1,
  "sources": [
    { "kind": "mailbox", "id": "me", "name": "Mailbox", "since": "2026-10-12", "reason": "failed at listFolders: HTTP 429" },
    {
      "kind": "team",
      "id": "team-1",
      "name": "Sales",
      "since": "2026-10-12",
      "parts": [
        {
          "id": "channel-2",
          "name": "Deals",
          "refused": ["2026-10-12"],
          "asked": "2026-10-12",
          "reason": "its posts could not be listed: Access denied (HTTP 403)"
        }
      ]
    }
  ],
  "asked": [
    { "kind": "todo", "name": "every To Do list", "ask": { "every": ["todo"] }, "since": "2026-10-12", "reason": "failed at listTaskLists: HTTP 429" }
  ]
}
```

## A refusal that lasts

A status from 400 to 499 is a refusal that lasts, except 401, 408 and 429. No network, a busy service or a
server error is not one, for any number of days.

- On the first two days, the source is missing, and each run asks for it again.
- On the third day, the run names it one time: as `no-access` for a 403, and as `given-up` for each other
  status. From then on it is not missing.
- After that, ask-marcel-office-sync asks for it one time a day and says nothing. The day it answers, it is
  copied, and the entry goes.

A name that you chose while its list was refused is also asked for on three days, when a group or site
gives a refusal that lasts: the name can be there. When every list comes and none has the name, the entry goes.

If you choose it again by name or in the picker, the three days start again.

## What a run says

While something is missing, each run prints one line on stdout, also a run that stopped:

```text
the first copy is not complete: Mailbox, Sales (Deals), every To Do list
```

Find the line by its start, `the first copy is not complete: `. The exit code is then 3, or 1 for a run that
stopped, and [problems.jsonl](problems-file.md) has a `failed` row for each missing source, library,
channel or list. A killed run writes no rows, but the file has the entries.
