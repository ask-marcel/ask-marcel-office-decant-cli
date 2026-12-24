# The problem file of a run

This document is the contract of `kb/_runs/<stamp>/problems.jsonl`. A caller reads it to know which
items a run could not get. For example, a caller can list the shared files that you cannot open,
and ask their owners for access. If you add a field or a value, change this document in the same
commit.

The file has the same folder as the change file of the run. The rule of the folder name and the
retention are in [change-file.md](change-file.md).

## When ask-marcel-office-sync writes the file

- A run that left one problem or more has the file. The run can be `update`, a named run (for example
  `ask-marcel-office-sync --mailbox`), or a sync from the picker.
- A source writes the rows of an item before it saves that the item is done. Thus no `given-up` or
  `no-access` row is lost when a run stops part way or is killed. The rows that no source wrote, for
  example of a source, library or channel that could not be read at all, come at the end of the run.
- A run that stopped with an error has the file with the problems of the sources that ran before, and
  of the items that the last source saved before it stopped.
- A killed run also keeps the rows that it wrote, but it prints no `problems:` line. The last line of its
  file can be cut. Skip each line that is not valid JSON.
- If a run stops or is killed after it wrote a row and before it saved the state, the next run gives the
  row again, with a later `run`.
- When a source that you chose is not in the copy yet, each run gives a `failed` row for it, also when the
  run stopped before that source. Refer to [chosen-sources-file.md](chosen-sources-file.md).
- A run with no problem writes no file.
- A dry run writes no file.
- If a source cannot write a row (for example, the disk is full), the source stops, and it does not save
  the item as done. The next run gives the row again.
- If the rows at the end of the run cannot be written, there is no `problems:` line, and the file can be
  missing or not complete. A run that got to the end then ends with exit code 3, also when no item
  failed, and `problems.unwritten` is in the logs on stderr. `last_run` changes all the same, because the
  change file is complete. When the run is a full `update`, `kb/.last-update.json` then has the field
  `"problems": "unwritten"` until the next full `update` that got to the end and could write its rows.
- `ask-marcel-office-sync prune` and `ask-marcel-office-sync get` write no problem file.

At the end of the run, ask-marcel-office-sync prints one line on stdout when it wrote the file. This line comes
after the `changes:` line:

```text
problems: <absolute path of problems.jsonl>
```

Find the line by its start, `problems: `.

The file and the Markdown report `_sync-report.md` give the same problems. The report is for
persons, and its form can change. The file is for programs, and this document is its contract.

## Retention

The file is in `kb/_runs/<stamp>/`. Thus ask-marcel-office-sync deletes it with the folder after `--keep-runs`
days (default 7). Refer to [change-file.md](change-file.md).

## The row

The file has one JSON object on each line, and a line break after the last line. The rows of a
source come in the order that the sources ran. Each row has all the fields of the first table. A
field with no value is `null`. Two equal rows of one run go in the file one time.

| Field | Type | Value |
|---|---|---|
| `version` | number | The version of this contract. It is `1`. A change that is not compatible increases it. |
| `run` | text | The start time of the run, UTC ISO 8601 with milliseconds. It is the same value as the `run` field of the change file and the stamp of the folder. |
| `source_kind` | text | `mailbox`, `calendar`, `people`, `chats`, `site`, `group`, `todo`, `team`, `notebook`, `lists` or `plan`. |
| `source` | text | The name of the source, as the summary line and the report show it. |
| `list` | text | Why the item is in the file. Refer to Values of `list`. |
| `place` | text or `null` | Where the item is: the name of the chat, or the path of the thread note relative to the folder of the source. `null` when the source does not give it. |
| `day` | text or `null` | The day of the note of a chat, `YYYY-MM-DD`. `null` for a source with no days. |
| `item` | text | The item: the name of the file, or the line of the report when the source gives no `place`. |
| `kind` | text | The kind of the error. Refer to Values of `kind`. |
| `message` | text | The cause, with the same words as the report. |
| `message_id` | text or `null` | The Graph id of the chat message or the mail that shared or linked the file. `null` when the item did not come from a message. |
| `url` | text or `null` | The link of the file, as the message gave it. `null` when the source gave no link. |

A row about a full Teams chat or a full Teams channel also has the ids of it. The names of the fields
are the names in the change file. Two chats can have the same name: then each one gives its own row,
and only `chat_id` is different. All other rows do not have these fields. A caller reads a missing
field as `null`.

| Field | Rows | Value |
|---|---|---|
| `chat_id` | `chats`: a full chat, in each value of `list` | The id of the Teams chat. |
| `team_id` | `team`: a full channel, in `failed` and `no-access` | The Graph id of the team. |
| `channel_id` | `team`: a full channel, in `failed` and `no-access` | The Graph id of the channel. |

Version 0.3.0 and older do not write these three fields.

Example (one line, made-up values):

```json
{"version":1,"run":"2026-11-17T09:00:02.123Z","source_kind":"chats","source":"Chats","list":"no-access","place":"Budget review","day":"2026-11-13","item":"Budget.xlsx","kind":"accessDenied","message":"no access: you cannot open it at the source, ask its owner to share it with you","message_id":"1731488400000","url":"https://contoso.sharepoint.com/:x:/g/EaBcD"}
```

### Values of `list`

| Value | Meaning |
|---|---|
| `failed` | ask-marcel-office-sync could not get the item. The next run tries again. A chat whose messages could not be read gives this row in each run until they come. |
| `given-up` | The item failed 3 times. ask-marcel-office-sync tries again when the item changes at the source, and one time a day when it can still arrive. The third run gives the row, and each later day on which the try fails gives it again. |
| `no-access` | Microsoft 365 refused the item with 403, because you cannot open it at the source. For a file, ask-marcel-office-sync does not try again. For a full Teams chat or Teams channel, each run asks again one time. Only the owner of the item can give you access. For a source, library or channel that you chose and that was never copied, the row comes one time, on the third day with a 403; `place` and `item` are then its name, and the source can have each kind. |

A run gives a `failed` row for each run that fails on the item. Thus the same item can be in the
files of 3 runs.

A full Teams chat or Teams channel that refuses you gives a `no-access` row in each run that reaches
it.

### Values of `kind`

- `accessDenied` for each `no-access` row.
- For the other rows, the first word of the cause, when the cause starts with one word and `: `.
  Examples: `transient` (a temporary error, such as a timeout), `permanent` (Microsoft 365 refused
  the request), `throttled`, `write-failed` (ask-marcel-office-sync could not write to the disk).
- `unknown` when the cause does not start with one word.

## Which sources fill which fields

- The Teams chats fill `place` (the chat), `day`, `message_id` and `url` for a shared file. For
  a full chat that you cannot open, they fill only `place` (the chat) and `chat_id`, and `item` is
  the chat. For a full chat that failed, they fill only `chat_id`, and `item` is the chat.
- A chat gives one `given-up` row, with `chat_id`, when a file or a picture of it did not come in 3
  runs. `item` is the chat, and `message` is the first cause.
- The Teams channels fill `place` (the channel), `team_id` and `channel_id` for a full channel that
  you cannot open, and `item` is the channel. For a full channel whose posts could not be listed,
  they fill only `team_id` and `channel_id`, and `item` is the channel. A channel that you chose and
  that is not in the copy yet fills `place` in both cases.
- A post of a channel that failed has no `team_id` and no `channel_id`: `item` is the channel and
  the title of the post.
- The mailbox and the group inboxes fill `place` (the thread note) for an attachment and a linked
  file. For a linked file, they also fill `message_id` and `url`.
- The other sources fill the fields that each row has. `place`, `day`, `message_id` and `url`
  are `null`, and `item` is the line of the report.

## For a developer

`src/domain/problem-row.ts` makes the rows from the lists that each source reports
(`ReportNotes`). Each source gives them to `recordProblems` before it saves its state, and
`src/use-cases/problem-log.ts` puts the new ones in the file. `src/use-cases/problem-file.ts` ends the
file, and `src/use-cases/update-when-stale.ts` calls it at the end of the run. A source adds `place`, `day`,
`item`, `messageId`, `url`, `chatId`, `teamId` or `channelId` to a `ReportEntry`. The reports do not show
these fields.
