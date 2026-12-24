# The change file of a run

This document is the contract of `kb/_runs/<stamp>/changes.jsonl`. A caller reads it to know what
each run changed. Each source that writes rows obeys this document. If you add a field or a value,
change this document in the same commit.

The items that a run could not get are in a different file in the same folder,
`problems.jsonl`. Its contract is in [problems-file.md](problems-file.md).

## When ask-marcel-office-sync writes the file

- ask-marcel-office-sync writes one file for each run that changed one item or more. The run can be `update`, a
  named run (for example `ask-marcel-office-sync --mailbox`), a sync from the picker, or `ask-marcel-office-sync prune`.
- A sync that prunes after its run (`--prune-older-than`, or a kept number) writes the `pruned` rows
  in the same file, after the rows of the sync.
- ask-marcel-office-sync writes the rows while the run goes, not at the end. A source adds the row of an item to the
  file before it saves the state that holds the item. Thus a row is on disk before the next run
  stops to give it again.
- A run that changed no item writes no file.
- A dry run writes no file.
- `ask-marcel-office-sync get` writes no change file.

At the end of a run, also a run that stopped with an error, ask-marcel-office-sync prints one line on stdout when
the file has one row or more:

```text
changes: <absolute path of changes.jsonl>
```

The summaries of the sources also go to stdout. Thus find the line by its start, `changes: `. The
progress bar and the logs go to stderr.

### A run that did not get to the end

A run can stop with an error (for example, the sign-in lapsed), or a person or the system can kill
the process.

- The file of that run holds the rows of the items that the run wrote before it stopped. Use these
  rows: the items are in `kb/`, and their state is saved.
- A killed run prints no `changes:` line. The last line of its file can be cut. Each run has its own
  file, so no later run writes after that line.
- A run got to the end if and only if `last_run` in `kb/.last-update.json` is equal to the `run` of
  its rows. A stopped or killed run does not change `last_run`.
- A row can come again in the next run. This occurs when the run stopped or was killed after ask-marcel-office-sync wrote
  the row and before it saved the state. The repeated row has the same `source_kind`, `source`,
  `key`, `kind`, `what` and ids, and a later `run`. Thus ask-marcel-office-sync gives each change one time or
  more, never zero times. A caller must accept a row that it already has.
- There is one exception. ask-marcel-office-sync does not wait until the disk has each row for good. If the
  computer loses its power or its system stops, the rows of the last moments can be missing, although
  their items are in `kb/`.

### A line that is not valid JSON

Skip each line that is not valid JSON, at the end of the file or in the middle, and read the lines
after it.

- When a row cannot be written (for example, the disk is full), ask-marcel-office-sync takes back what it wrote of
  that row, and the file ends with the last whole row. The source stops, and it does not save the
  item as done. The next run writes the item and gives its row again. Thus no change is lost.
- When the disk also refuses to take the text back, a part of a row stays. The next row starts on a new
  line. Thus only the part is not valid JSON.
- In a file of version 0.3.0 or older, the next row can stand on the same line, behind the part. That
  row is lost, and no later run gives it again. If a line in the middle of such a file is not valid
  JSON, one change or more can be missing.

## The folder name

The folder of a run is `kb/_runs/<stamp>/`.

- `<stamp>` is the start time of the run in UTC, in ISO 8601 with milliseconds, with each `:`
  changed to `-`. Example: the run that started at `2026-11-17T09:00:02.123Z` writes
  `kb/_runs/2026-11-17T09-00-02.123Z/changes.jsonl`.
- All stamps have the same length. Thus a text sort of the folder names is a sort by time.
- The `run` field of each row is the same time with the `:`.
- To compare a folder with a cursor that is an ISO time, change each `:` of the cursor to `-`, and
  compare the two texts. Or compare the cursor with the `run` field.
- The same start time is in `last_run` of `kb/.last-update.json` (see below).

## Retention

At the end of each run that is not a dry run, ask-marcel-office-sync deletes each folder in `kb/_runs/` whose stamp
is more than N days before the start of the run. A run with no row also does this. The option
`--keep-runs <days>` sets N. The default is 7. ask-marcel-office-sync does not touch a folder whose name is not a
stamp. A folder that ask-marcel-office-sync cannot delete stays, and the next run tries again.

## The row

The file has one JSON object on each line, and a line break after the last line. The rows of a
source come in the order that the sources ran.

### Common fields

Each row has all these fields. A field with no value is `null`.

| Field | Type | Value |
|---|---|---|
| `run` | text | The start time of the run, UTC ISO 8601 with milliseconds. |
| `source_kind` | text | `mailbox`, `calendar`, `people`, `chats`, `site`, `group`, `todo`, `team`, `notebook`, `lists` or `plan`. Only a `pruned` row can also have `archive` or `picked` (see The pruned rows). |
| `source` | text | The name of the source, as the summary line shows it. |
| `key` | text | The stable id of the item in its source. `source_kind`, `source` and `key` together identify one item. The key does not change when the item moves. |
| `kind` | text | `added`, `updated`, `moved`, `removed` or `pruned`. |
| `what` | list of text | What changed. See the table of values. Empty when the kind says all. |
| `who` | text | `me`: the signed-in user made the change. `other`: a different person made it. `unknown`: the source does not tell. |
| `when` | text or null | The time of the change in Microsoft 365, not the time of the sync. `null` when the source does not give it. |
| `path` | text or null | The note of the item now, relative to `kb/`, with `/`. For `removed`, the note before the removal. |
| `previous_path` | text or null | The note before this run, when the path changed. |
| `archive_path` | text or null | Where the earlier note went under `kb/_archive/`, relative to `kb/`. |

### Values of `kind`

| Value | Meaning |
|---|---|
| `added` | The item is new in `kb/`. |
| `updated` | The item changed. `what` tells what. |
| `moved` | Only the place of the item changed: its folder or its bucket at the source, or its path in `kb/`. |
| `removed` | The item is gone at the source. Its note went to `kb/_archive/`. |
| `pruned` | A prune deleted the item from `kb/` because it stopped being live more than N days before (see The pruned rows). Nothing changed at the source. A caller that only follows the sources can ignore these rows. |

### Values of `what`

| Value | Meaning |
|---|---|
| `new_message` | One or more new messages in a conversation. |
| `removed_message` | One or more messages of a conversation are gone. |
| `folder` | One or more messages are in a different mail folder. |
| `flag` | A follow-up flag changed. |
| `category` | The categories changed. |
| `importance` | The importance changed. |
| `read` | The read state changed. |
| `draft_body` | The text of a draft changed. |
| `status` | The status of a task or an event changed: the status of a To Do task, the progress of a Planner task, or the cancellation of an event. |
| `due` | The due date of a task changed. |
| `reply` | A reply to a post or a message. |
| `content` | The content of a file, a page or an item changed. |
| `time` | The start or the end of an event changed. |
| `response` | My response to an event changed. |
| `bucket` | A Planner task is in a different bucket. |
| `role` | The title, the department or the manager of a person changed. |

A source uses only the values that apply to it. A new value goes in this table first.

### Fields of one kind of source

A row has these fields only when its source writes them. A caller reads a missing field as `null`.

| Field | Sources | Value |
|---|---|---|
| `thread_id` | mailbox, group | The id of the thread that ask-marcel-office-sync gives. It is the `key` of a thread row. A mail row has the thread of the mail. |
| `new_message_ids` | mailbox and group, thread row; chats; team | The ids of the new messages. |
| `removed_message_ids` | mailbox and group, thread row; chats; team | The ids of the messages that are gone. |
| `edited_message_ids` | chats, team | The ids of the messages that a person edited. |
| `message_id` | mailbox, mail row | The Graph id of the mail in its folder now. |
| `folder` | mailbox | Thread row: the mail folder of the newest message of the thread. Mail row: the mail folder of the mail now. |
| `previous_folder` | mailbox | Thread row: the mail folder of the newest message before this run, when it changed, else `null`. Mail row: the mail folder of the mail before the move. |
| `group_id` | group | The Graph id of the group. |
| `team_id` | team | The Graph id of the team. |
| `channel_id` | team | The Graph id of the channel of the post. |
| `chat_id` | chats | The id of the Teams chat. |
| `day` | chats | The day of the note, `YYYY-MM-DD`, in the time zone of the knowledge base. |

## The mailbox rows

The mailbox gives two types of rows. ask-marcel-office-sync compares the thread before the write with the thread
after the write.

- A thread row: one row for each thread that a run writes, when the write changed one or more of
  its messages, but not when the only change is a move.
- A mail row: one row for each mail that moved to a different mail folder. The thread of the mail
  also gives a thread row only when it has a different change.

- `key` and `thread_id` are the id of the thread. It comes from the root message, so it does not
  change when a mail moves.
- The stable key of a mail is its `internetMessageId` (the RFC `Message-ID`). It stays the same
  when the mail moves, and Graph gives the mail a new id. The function `mailKey`
  (`src/domain/message-record.ts`) is the one place that reads this key. Each row, note and index
  that names a mail by its key uses it. `ask-marcel-office-sync get "<key>"` finds the mail by this key and writes
  its thread.
- ask-marcel-office-sync pairs a message before and after by its Graph id, or by its `mailKey`. Thus a mail that
  moved is not a new message and a removed message. A thread that ask-marcel-office-sync wrote before it recorded
  its messages has no key to pair. In such a thread, a mail that moved is one new id and one
  removed id.
- `added`: a thread that is new in `kb/`. All its messages are in `new_message_ids`.
- `removed`: no message of the thread is left. The note went to `kb/_archive/<day>/Mailbox/...`.
- `moved`, thread row: the only change is the name of the folder of one or more messages (the
  folder got a new name at the source). A mail that moved to a different folder gives a mail row.
- `updated`: all other changes. `what` holds `new_message`, `removed_message`, `folder`, `flag`,
  `category`, `importance`, `read` and `draft_body`, as they apply.
- `read`: you read a message, or you marked it as unread.
- `draft_body`: you changed the text of a draft. A draft keeps its Graph id, so ask-marcel-office-sync compares the
  time of the last change in Graph (`lastModifiedDateTime`). Graph also changes this time for a
  flag, a category or a read. Thus `draft_body` comes only when no other mark of the draft changed.
  ask-marcel-office-sync does not compare this time for a message that is not a draft.
- `who`: `me` when each new message is a draft or comes from one of your addresses (the letter case
  does not count). `other` when one or more new messages come from a different person. With no new
  message: `me` when the only change is `draft_body`, because a draft is in your mailbox. Else
  `unknown`, because Graph does not tell who moved, marked, read or deleted a mail. Also `unknown` when
  ask-marcel-office-sync never could read your addresses and a new message is not a draft.
- `when`: the received time of the newest new message. With no new message: the newest
  `lastModifiedDateTime` of the messages that changed. `null` when Graph gave no time, for example
  for a message that is gone.
- No row: a thread that ask-marcel-office-sync could not write, and a thread that ask-marcel-office-sync wrote again with no change
  to its messages (for example, a file that a later run got).

### The mail rows

- `key`: the `mailKey` of the mail. It is the same before and after the move.
- `kind`: `moved`. `what`: `["folder"]`. `who`: `unknown`, because Graph does not tell who moved the
  mail.
- `when`: the `lastModifiedDateTime` of the mail after the move, or `null`.
- `path` and `previous_path`: the note of the thread of the mail.
- `thread_id`, `message_id`, `folder` and `previous_folder`: see the table above.
- The mail rows of a thread come after its thread row, in the same append.

### The first run after an upgrade

A state file from before ask-marcel-office-sync kept the read state and the change time has no value for them.
ask-marcel-office-sync does not compare a value that it did not keep. Thus the first run with the new version does
not write each thread again and gives no `read` or `draft_body` row. Each thread gets the values the
next time that ask-marcel-office-sync writes it. After that, a read or an edit gives its row.

The first run with the version that keeps the quoted part of each mail writes each thread note again
one time. This run gives no row for these notes, because no mail and no mark changed.

### What the mailbox does not give yet

- A mail with no `internetMessageId` has no key. When it moves, its thread gives one new id and one
  removed id, not a mail row.

## The rows of a group inbox

A group inbox gives the thread rows of the mailbox, with the same rules, and these differences:

- `source` is the name of the group with ` (group inbox)`, as the summary line shows it.
- `key` and `thread_id` are the id of the thread that ask-marcel-office-sync gives. It comes from the Graph id of the
  thread, which does not change.
- `path` is relative to `kb/`, for example `Group inboxes/<group>/threads/<folder>/<note>.md`.
- The ids in `new_message_ids` and `removed_message_ids` are the ids that ask-marcel-office-sync gives each post:
  `<group id>|<thread id>|<post id>`. The note shows this id under the heading of each post, on the
  line `message_id`.
- `who`: `me` when each new post comes from one of your addresses, `other` when one or more come from a
  different person. If ask-marcel-office-sync cannot read your addresses, it uses those that the mailbox sync
  keeps. Without them, `unknown`.
- A group inbox has no mail folders. Thus its rows have no `folder` and no `previous_folder`, and it
  gives no mail rows.
- `removed`: the group no longer lists the thread. The note went to
  `kb/_archive/<day>/Group inboxes/...`.
- Group threads have no delta in Graph. ask-marcel-office-sync writes a thread again only when it has a new post. A
  post that is gone from a thread gives `removed_message` only when ask-marcel-office-sync writes the thread again.
- The first run after the upgrade writes no thread again. A thread from before has the ids of its
  posts, so its next row has the correct ids.
- The first run with the version that keeps the quoted part of each post writes each thread note
  again one time, with no row.

## The rows of the chats

The chats give one row for each note of a chat and a day that a run writes or removes.

- `source` is `Chats`. `key` is `<chat_id>/<day>`, for example `19:abc@thread.v2/2026-11-13`.
- `path` is the note of the day, for example `Chats/<chat>/2026-11-13.md`. The note shows the id of
  each message under its heading, on the line `message_id`.
- `added`: a day that is new in `kb/`. `what` is `["new_message"]`. All its messages are in
  `new_message_ids`.
- `updated`: `what` holds `new_message`, `content` and `removed_message`, as they apply. `content`
  is a message that a person edited: its text, its files or its pictures changed, and its id stayed
  the same. Its id is in `edited_message_ids`. `removed_message` is a message that a person deleted.
- `removed`: no message of the day is left. The note went to `kb/_archive/<day of the run>/Chats/...`.
- `who`: `me` when you wrote each new and each edited message, `other` when a different person wrote
  one or more of them. Else `unknown`: Teams does not tell who deleted a message. ask-marcel-office-sync compares the
  writer of a message with the id of the signed-in user.
- `when`: the time of the newest new message. `null` for an edit or a delete: Teams gives no time
  for them.
- `archive_path`: ask-marcel-office-sync moves the earlier note of a day to `kb/_archive/` before each write.
- No row: a day written again with the same messages, for example for a file or a picture that did
  not arrive before.
- ask-marcel-office-sync reads a chat again only when its last message changed. Thus an edit or a delete of an older
  message gives its row when the chat gets a new message, and only for the days that ask-marcel-office-sync reads
  again: the day of the last note and the days after it.
- The first run after the upgrade writes no day again. A day that ask-marcel-office-sync wrote before has no marks of
  its messages. The next write of such a day gives `updated` with `what: ["content"]` and no ids, one
  time. After that, the rows have the ids.

## The rows of the Teams channels

A team gives one row for each root post of a channel that a run writes or removes. The note of a post
holds the post and all its replies.

- `source` is the name of the team. `key` is the Graph id of the root post. No reply and no edit
  changes it. The front matter of the note has `team_id`, `channel_id`, `post_id` and `reply_ids`.
- `path` is the note of the post, for example `Teams/<team>/<channel>/2026-09-10/<title>.md`.
  `previous_path` is the note before the run, when a new title moved the note.
- `added`: a post that is new in `kb/`. `what` is `["new_message"]`. `new_message_ids` holds the post
  and its replies that are not deleted.
- `updated`: `what` holds `reply`, `content` and `removed_message`, as they apply. `reply` is a new
  reply, in `new_message_ids`. `content` is a message whose text a person edited (Graph changed its
  `lastEditedDateTime`), in `edited_message_ids`. `removed_message` is a reply that a person deleted,
  in `removed_message_ids`.
- `removed`: the root post was deleted in Teams. `removed_message_ids` holds the post and its replies
  that were not deleted before.
- `who`: `me` when you wrote each new and each edited message, `other` when a different person wrote
  one or more of them. Else `unknown`: Graph does not tell who deleted a message. ask-marcel-office-sync compares the
  writer of a message with the id of the signed-in user.
- `when`: the newest `lastModifiedDateTime` of the messages that changed. For `added` and `removed`,
  the `lastModifiedDateTime` of the post.
- `archive_path`: ask-marcel-office-sync moves the earlier note of a post to `kb/_archive/` before each write.
- No row: a post that ask-marcel-office-sync writes again with no new, edited or deleted message, for example after
  a reaction.
- ask-marcel-office-sync reads the delta of each channel with the replies of each post (`expand: replies`). Graph
  gives a post again when its `lastModifiedDateTime` changes: a new reply changes it. When an edit
  or a delete of a reply does not change it, ask-marcel-office-sync sees that change with the next change of the post.
- The first run after the upgrade reads each channel again from the start, one time, because a cursor
  from before does not give the replies. It writes no post again that did not change, and it keeps
  the marks of the messages of each post. A post written before the marks gives `updated` with
  `what: ["content"]` and no ids, one time.

## The rows of the calendar, To Do and Planner

The three sources give rows in the same way. Each source gives one row for each event or task that
a run adds, changes or removes.

| | Calendar | To Do | Planner |
|---|---|---|---|
| `source` | `Calendar` | The name of the list | The title of the plan |
| `key` | The Graph id of the event | The Graph id of the task | The Graph id of the task |
| `when` | `lastModifiedDateTime` of the event | `lastModifiedDateTime` of the task | `null`: Graph gives no change time for a Planner task |
| `what` | `time`, `status`, `response`, `content` | `status`, `due`, `content` | `status`, `due`, `bucket`, `content` |

- `who` is always `unknown`. Graph does not give the last modifier of an event, a To Do task or a
  Planner task.
- `added`: the item is new in `kb/`. `what` is empty.
- `updated`: a value that the note shows changed. `content` is a change of a value that no other
  value of `what` covers, for example the title, the text or the attendees. If the note moved,
  `previous_path` gives the note before the run.
- `moved`: a Planner task is in a different bucket, with `what: ["bucket"]`, and nothing else
  changed. A task with the same bucket and a new path also gives `moved`, with `what` empty. This
  occurs, for example, after you rename its bucket or its plan. A To Do task gives `moved`, with
  `what` empty, when a run corrects a due day that an earlier run read wrong: the task did not
  change in To Do, and `previous_path` gives the note before the run.
- `removed`: the item is gone at the source. `when` is `null`.
- `archive_path`: where the earlier note went under `kb/_archive/`. To Do moves the earlier note of
  a task there before each write. The calendar and Planner move a note there only when its path
  changes or when the item is removed. When they write a note again at the same path,
  `archive_path` is `null`.
- No row: a change that the note does not show (for example, a new order of the cards in a bucket),
  and a note that ask-marcel-office-sync writes again only for its links or its ids.
- Each To Do list is its own source. Thus a task that moves to a different list gives one `removed`
  row in the old list and one `added` row in the new list. ask-marcel-office-sync does not pair the two rows. The
  id of an event stays the same while the event stays in the default calendar. The id of a Planner
  task stays the same when it moves to a different bucket.

### The rows of the agenda

The calendar also compares `Calendar/_agenda.jsonl` (see `README.md`, The agenda) with the agenda of
the run before. It does this only for the occurrences in the time that the two agendas share.

- `key` is the `event_id` of the occurrence. For an occurrence of a series, this id is not the id of
  the series.
- `updated`: the start or the end (`time`), the cancellation (`status`), my response (`response`) or
  the subject (`content`) of the occurrence changed. `when` is the last change time of the
  occurrence.
- `removed`: the occurrence is gone, and its start is still in the range of the agenda.
- `path` is the `note` of the occurrence, or `null`.
- No row: an occurrence that comes into the range or goes out of it as time passes, a new
  occurrence, an occurrence that has an event row in the same run, and each occurrence of the first
  agenda.
- No row: a change of `sensitivity` or of `show_as` (see `README.md`, The agenda).
- ask-marcel-office-sync records these rows before it writes the new agenda. Thus a run that is killed between the
  two gives the rows again.

### The first run after the ids

A state file from a version before the rows holds no values to compare. The first run after the
upgrade writes each note of these three sources again, to add the ids in its front matter. This
run gives no row for these notes, because nothing changed in Microsoft 365. It gives the rows of
the real changes only. A real change to an item that the run cannot compare gives
`what: ["content"]`. To get each event, the calendar reads each event of its state one time.

## The rows of the files of a library

The libraries of a SharePoint site, a OneDrive and a Loop workspace give rows in the same way. Each
gives one row for each file that a run converts, moves or removes.

- `source_kind` is `site`. `source` is the name of the site, of the OneDrive or of the workspace.
- `key` is the Graph id of the file (the drive item id). The id stays the same when the file gets a
  new name or moves to a different folder of the same library. A file that moves to a different
  library gives one `removed` row and one `added` row.
- `path` is the note of the file: the first markdown file that ask-marcel-office-sync wrote for it. For a
  workbook, this is the note beside the workbook.
- `added`: the file is new in `kb/`. `what` is empty.
- `updated`: the content of the file changed (its `cTag`), with `what: ["content"]`. If the note
  also moved, `previous_path` gives the note before the run.
- `moved`: the content is the same, and the note is at a different path. This occurs after a
  rename, a move to a different folder, or a new name of a folder above the file. `what` is empty.
- `removed`: the file is gone from the library. `when` is `null`.
- `when`: `lastModifiedDateTime` of the file.
- `who`, for `added` and `updated`: Graph gives the address of the person who changed the file
  last. ask-marcel-office-sync compares it with your addresses, which the mailbox sync keeps (the letter case does
  not count). `me`: one of your addresses. `other`: a different address. `unknown`: Graph gave no
  address, or ask-marcel-office-sync has no address of yours because the mailbox was never synced.
- `who`, for `moved` and `removed`: `unknown`. A move of a folder does not change the person who
  changed the file last, and Graph does not tell who deleted a file.
- `archive_path`: where the earlier note went under `kb/_archive/`. ask-marcel-office-sync moves the earlier files
  of a file there before each new conversion.
- No row: a file that ask-marcel-office-sync leaves out for its kind or its size (it has no note), a file that
  ask-marcel-office-sync could not convert, and a file that ask-marcel-office-sync converts again at the same version to get back
  a part that it could not read before. A folder and the `.pod` file of a Loop workspace give no
  row.

### The first run of a library after the ids

The note of a file has `item_id` and `drive_id` in its front matter. A note from a version before
the ids does not have them. The first run of each library after the upgrade adds the two ids to
the front matter of each note on disk. It takes the ids from the state of the library, so it
downloads no file and converts no file. This run gives no row for these notes.

- ask-marcel-office-sync does not change a note that already has `item_id`, or a note whose front matter it cannot
  read.
- If ask-marcel-office-sync cannot write a note, the report of the library names the file as failed. The next run
  tries again.
- When all notes of a library have the ids, the state of the library holds `idsStamped: true`, and
  ask-marcel-office-sync does not do this again.

## The rows of the pages of a notebook

A OneNote notebook gives one row for each page that a run writes, moves or removes.

- `source_kind` is `notebook`. `source` is the name of the notebook.
- `key` is the Graph id of the page. The id stays the same when the page gets a new title or when
  its section gets a new name.
- `path` is the note of the page.
- `added`: the page is new in `kb/`. `what` is empty.
- `updated`: the page changed (its `lastModifiedDateTime`), with `what: ["content"]`. A new title
  changes the page, so it gives `updated` with `previous_path`.
- `moved`: the page is the same, and its note is at a different path. This occurs when its section
  or its section group gets a new name. `what` is empty.
- `removed`: the page is gone from the notebook. `when` is `null`.
- `when`: `lastModifiedDateTime` of the page. `who` is always `unknown`: OneNote does not tell who
  changed a page.
- `archive_path`: where the earlier note went under `kb/_archive/`, when the note moved or the page
  is gone. A page that changes at the same path replaces its note, so this row has no
  `archive_path`.
- No row: a page that ask-marcel-office-sync could not read or write, and a page in a section that ask-marcel-office-sync could
  not list.

### The first run of a notebook after the ids

The note of a page has `page_id`, `section_id` and `notebook_id` in its front matter. The first run
of each notebook after the upgrade adds the three ids to each note on disk that does not have them.
It takes the ids from the state of the notebook, so it reads no page. This run gives no row for
these notes. The rules are the same as for a library: ask-marcel-office-sync does not change a note that has
`page_id` or a note whose front matter it cannot read, the report names a note that ask-marcel-office-sync could
not write, and the state of the notebook then holds `idsStamped: true`.

## The rows of the SharePoint lists

The lists of a site give one row for each list that a run writes, moves or removes. ask-marcel-office-sync writes a
list as one table, so a row tells that the table changed. It does not tell which rows of the list
changed.

- `source_kind` is `lists`. `source` is the name of the site, followed by ` (lists)`.
- `key` is the Graph id of the list. The id stays the same when the list gets a new name.
- `path` is the table of the list.
- `added`: the list is new in `kb/`. `what` is empty.
- `updated`: the rows or the columns of the list changed, with `what: ["content"]`. ask-marcel-office-sync compares
  a fingerprint of the shown columns and of the rows.
- `moved`: the rows are the same, and the list has a new name, so its table is at a different
  path. `what` is empty.
- `removed`: the list is gone from the site. `when` is `null`.
- `when`: the latest `lastModifiedDateTime` of the rows of the list, which is the `last_modified`
  of the table. A list with no rows gives `null`. A removed row does not change this time.
- `who` is always `unknown`.
- `archive_path`: where the earlier table went under `kb/_archive/`, when the table moved or the
  list is gone. A table that changes at the same path replaces the earlier table.
- No row: a list that ask-marcel-office-sync could not read or write.

The first run of the lists of a site after the ids adds `list_id` and `site_id` to each table on
disk, with the same rules as for a notebook. The state of the lists then holds `idsStamped: true`.

## The rows of the people directory

The people directory gives one row for each page of a person that a run writes, moves or removes.
The org chart (`_org-chart.md`) gives no row.

- `source_kind` is `people`. `source` is `People`.
- `key` is the Graph id of the user.
- `path` is the page of the person.
- `added`: the person is new in `kb/`. `what` is empty.
- `updated`, with `what`:
  - `role`: the title, the department or the manager changed.
  - `content`: a different value that the page shows changed: the name, the address, a phone
    number, the office, the Teams or the reports.
  A new name moves the page, so this row also has `previous_path`.
- `removed`: the person is in no Team that ask-marcel-office-sync reads. `when` is `null`.
- `when` is always `null`: the directory does not give the time of a change. `who` is always
  `unknown`.
- `archive_path`: where the earlier page went under `kb/_archive/`, when the page moved or the
  person is gone.
- No row: a page that ask-marcel-office-sync writes again only for a new link to a different page, and a person
  whose profile ask-marcel-office-sync could not read.

A page from a run before the rows has no record of its role. Its first change gives `content`,
not `role`. The first run after the ids adds `user_id` to each page on disk, with the same rules as
for a notebook. The state of the directory then holds `idsStamped: true`.

## The pruned rows

`ask-marcel-office-sync prune --older-than <days>`, and a sync with a prune number, give one row for each unit that
the prune deletes. A unit is one note with its own files: a mail thread, a thread of a group inbox,
a post of a channel, a day of a chat, a OneNote page, an event, a task, a file of a library, a day
folder of `kb/_archive/`, or an item of `kb/Picked/`.

| Field | Value |
|---|---|
| `kind` | `pruned` |
| `what` | `[]` |
| `who` | `unknown` |
| `when` | `null`. The prune is not a change in Microsoft 365. |
| `path` | The note before the delete, relative to `kb/`. For a day folder of the archive, the folder (`_archive/2026-10-13`). For a mail conversation of `Picked/`, its folder. |
| `previous_path`, `archive_path` | `null`. A pruned unit does not go to `_archive/`. |
| `thread_id` | Only in a row of the mailbox or of a group inbox: the key of the thread, as in the other thread rows. |
| `group_id` | Only in a row of a group inbox: the Graph id of the group. |
| `team_id`, `channel_id` | Only in a row of a team: the Graph ids of the team and of the channel of the post. |
| `chat_id`, `day` | Only in a row of the chats: the id of the chat and the day of the note. |

| `source_kind` | `source` | `key` |
|---|---|---|
| `mailbox` | `Mailbox` | The thread id, as in the other rows of the mailbox |
| `calendar` | `Calendar` | The Graph id of the event |
| `group` | The name of the group inbox, as in the other rows of the group | The thread id |
| `team` | The name of the team | The Graph id of the root post |
| `chats` | `Chats` | `<chat id>/<day>`, as in the other rows of the chats |
| `notebook` | The name of the notebook | The Graph id of the page |
| `site` | The name of the site, also for a OneDrive and a Loop workspace | The Graph id of the item |
| `todo`, `plan` | The name of the list or the title of the plan | The Graph id of the task |
| `archive` | `_archive` | The name of the day folder, for example `2026-10-13-2` |
| `picked` | `Picked` | The path under `kb/Picked/`, for example `Files/<Site>/<Library>/QBR.pptx.md` |

- The three fields `source_kind`, `source` and `key` are the fields of a line of `--prune-keep-list`.
- The row is on disk before the state that drops the unit. A prune that is killed before it saves
  the state gives the same rows again at the next prune.
- A dry run writes no row.
- A pruned unit comes back only when it gets a cause: a new reply, a new post, an open flag, a later
  end, a task opened again, an edit of a page or of a file. Its next row is then `added`.

## How a source adds its rows

1. Take `recordChanges` (type `RecordChanges`, `src/use-cases/ports/record-changes.ts`) in the
   input of the source. `src/use-cases/run-sync.ts` gives it from `RunSyncInput.recordChanges`:
   add the field to the call of your source there.
2. Build a `Change` (`src/domain/change-row.ts`) for each item that the source wrote. Do not fill
   `run`. The change log adds it.
3. Call `recordChanges` with the rows of an item before the state save that holds the item. Do not
   keep the rows until the end of the source.
4. If `recordChanges` gives an error, stop the source before that state save, with the error as the
   step error. The next run then writes the item again and gives its row.
5. Give no rows for a dry run.
6. Write a test for each kind of row at the primary port of the source, and a test that the row is
   recorded before the state holds the item.

The change log (`src/use-cases/change-log.ts`) appends the rows to the file. Each call is one
append, so the rows of one item land together. `src/use-cases/update-when-stale.ts` opens the log
at the start of the run and closes it at the end. The mailbox
(`src/use-cases/sync-mailbox.ts`, `drainQueue`) is the example.

## `kb/.last-update.json`

| Field | Value |
|---|---|
| `at` | The start time of the last `update` that got to the end. `--max-age` reads only this field. |
| `last_run` | The start time of the last run that got to the end: an `update`, a named run, or a sync from the picker that ran one source or more. A stopped or killed run does not change it. |
| `problems` | `unwritten`, only when the last full `update` could not write all the rows of its `problems.jsonl` (see [problems-file.md](problems-file.md)). Otherwise the field is not there. A named run keeps it. |

A named run keeps the `at` of the last full update. Thus a named run does not make a later
`update --max-age` skip the sources that the named run did not sync.
