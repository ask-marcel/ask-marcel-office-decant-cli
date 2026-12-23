# Changelog

What a person or a program that runs ask-marcel-office-sync has to know about each version. The reason for each
change is in `git log`.

Each version has one section: its number and its date, then `Changes for callers`, what a script or a
reader of `kb/` has to change, or `None`, then what is new. A change that a caller can see adds its
line under `Unreleased` in the same pull request. A release gives that section the number of
`package.json` and its date, and starts a new `Unreleased`.

## Unreleased

### Changes for callers

- **The completed day of a Planner task is counted in the zone of the knowledge base**, and no longer in UTC.
  The first update writes the notes with a wrong day again, with no row in the change file.

### Added

- `folder_role` in each line of `Mailbox/_meta/messages.jsonl`: `deleted`, `junk` or empty, in each language of
  the mailbox. The first update adds it and reads no mail again for it. While Deleted Items never had a message
  directly in it, the tool cannot know which folder it is, and no line has the field.

### Changed

- **A chat that Teams refuses for some time is no longer given up.** Before, a chat whose messages could not be read
  in three runs in a row (too many requests, no answer, or a sign-in that is not valid) was not asked for again until
  it had a new message, and its unread messages were missing. Now each run asks again and names the chat as
  failed, with exit code 3, until its messages come. If you used 0.3.0, you have nothing to do: the first run of
  this version reads the chats that 0.3.0 gave up.
- **An item that failed three times is tried again one time a day.** Before, a document, a mail thread, a post, a
  notebook page or an event that Microsoft 365 did not give in three runs was missing until it changed at the source.
  Now a run asks for it one time a day until it arrives. A file that cannot be converted still waits for a change.
  If you used 0.3.0, you have nothing to do: the first run asks again for what 0.3.0 gave up. Two cases do not
  come back by themselves. A file of a mail or of a group inbox thread waits until the thread gets a new message; for
  a mail, `ask-marcel-office-sync get` with its address gets the mail with its files. A document waits until somebody
  changes it, if ask-marcel-office-sync could not convert it. When Microsoft 365 is busy for three such items in a row, the run
  stops these tries, and the next run goes on.
- **A meeting that is not in the calendar any more goes to `_archive/`, also when Microsoft 365 never says that it was
  deleted.** This happens when it could not be read in three runs, and Microsoft 365 answers on a later day that it
  does not have it.
- A chat message that Teams gives late, with a time on the day before the last filed day, is now filed. Before, it was
  left out.
- **A time zone that the computer does not know is no longer replaced without a word.** For a wrong value in
  `.sync-settings.json`, the run prints a line that starts with `warning: `, with the value and the zone it uses, and
  goes on.
- **Chats that were filed in a zone the computer does not know stop.** Before, their days were counted in UTC, and a
  message could stand in two notes or in none. The run names the chats as failed, with the zone and what to do, and goes
  on with the other sources. This works when the chats keep the name of their zone, and chats of 0.3.0 or older do not.
  So run this version one time on a computer that knows the zone, before you use the folder on another computer.
- **Each list of Microsoft 365 is read to its last page.** Before, only the first page of some lists was read, and
  the rest was missing without a word: the mail folders after the first 200 of the mailbox or of one folder, with all
  of their mail, the groups after the first 100, and attachments, posts of a group thread, columns of a list, plans
  and notebooks when Microsoft 365 gives them on more than one page. The first run of this version reads them. A page
  that is refused now fails the read, which is named and done again.
- **A Teams post is never filed without its replies.** Before, when Microsoft 365 refused the replies of a post in one
  run, the post was filed without them, and nobody was told. Now the post is named as failed and asked for again, and a
  post that is in the copy keeps its note until then. A post with more than 500 replies says in its note and in the
  report that only the 500 newest ones are there.
- **A linked SharePoint file that does not come is named.** Before, when Microsoft 365 refused a link in a mail or in a
  post of a group, the file was missing without a word. Now it is named as failed and asked for again. A link that
  never opens (no access, deleted, another organization) is named one time, with the reason, and so are the links
  of a message after the first 25.
- **A linked file with no access is asked for on two more days.** One refusal can be wrong. A file that is linked in a mail,
  in a post of a group or in a chat, and that Microsoft 365 refuses or does not find, is named one time and asked for
  one time on each of the next two days. After that, only when its note is written again. A copy that came before stays.
  A file that 0.3.0 named as no access gets one more try. A chat file whose link itself was refused under 0.3.0 does not:
  it comes only when its note is written again.
- An all-day event on the first day of `--since` is no longer left out in a zone west of UTC.
- **A change of the time zone loses no chat message.** The known limit of 0.3.0 is gone: after a change in
  either direction, each chat message is in one current note. When the old zone cannot be written down with the
  chats, the run stops before it writes anything. A message that 0.3.0 left in `_archive/` only stays there.
- **Both names of a time zone work.** Some zones have an old and a present name, such as `Asia/Calcutta` and
  `Asia/Kolkata`, and a Mac can know another one than Windows and Linux. `--timezone` takes both on each system, and a
  knowledge base that is used on two systems does not change its zone.
- When the first run after the change of the name was killed between the move of `.decant.json` and its notice,
  the next run writes the notice, so a forgotten `decant update` stops. A knowledge base that never had a
  `.decant.json` gets this small file too.

## 0.3.0 (2026-12-23)

### Changes for callers

- **The program has a new name.** It is `ask-marcel-office-sync`, and `decant` is no more: change the
  command in your scripts. The new name itself changes no option and no exit code; the points below do.
- **The files of a knowledge base follow.** `.decant.json` is renamed to `.sync-settings.json` by the
  first run that writes, with its values. When that fails, the old file stays, and the run stops and
  gives the cause. The lock is `.sync.lock`.
- **Stop the old program before the first run.** Stop each job that starts `decant`, and remove the package
  `ask-marcel-decant`. Never use both programs on one knowledge base: the old one does not look at the new lock.
  The first run leaves a notice in `.decant.json`, so a forgotten `decant update` stops with exit code 1.
- **The sign-in is a program of its own.** Run `ask-marcel-office-auth login` one time before the
  first run. `ask-marcel-office-sync update`, `ask-marcel-office-sync get` and a run with `--yes` never open a browser: with a lapsed
  sign-in they stop with exit code 1. The sign-in program needs Node.js 20 or newer; Bun alone does not start it.
- **`--no-ocr` and `--ocr-lang` are gone.** ask-marcel-office-sync saves a picture and does not read its text. A
  command that has one of these options stops with exit code 2.
- **Exit code 4 is new**: another ask-marcel-office-sync process uses the same knowledge base, and this run did
  nothing. A run that writes holds `kb/.sync.lock`.
- **The mailbox also reads the drafts, the bin and the junk.** Only the outbox is left out.
- **A run prints new lines on stdout**: `changes: <path>` when it changed something, and
  `problems: <path>` when it could not get something. Find each by its start.
  A line `seconds: <seconds> <kind> <name>` for each source that ran comes before these two.
- **The quoted part of a message is under a marker line** in the notes of the mail and the group
  inboxes: `<!-- ask-marcel-office-sync:quoted-part -->`. Each such note is written again one time after the
  upgrade, with no row in the change file.
- **The notes name the ids of their item** and of the source it is in. The first run after the upgrade
  writes the notes of the calendar, To Do and Planner again, with no row in the change file.
- On Windows, a sync refuses an export folder with a path longer than 108 characters.
- **The log on stderr hides more**: the fields `name` and `folder` show `[REDACTED]`, and the warning
  for a file that did not convert gives the kind of the failure and not its message. The report and
  the problem file keep the whole reason.
- **The due day of a To Do task can change by one day.** In a knowledge base whose zone is not yours, for
  example on a server in UTC, `due` was one day early. The first update writes the right day and moves
  the note to its folder: a `moved` row in the change file, with the same `key`. The earlier copy goes to
  `_archive/`.
- **New To Do lists are copied, after one command.** For a knowledge base that exists already, run
  `ask-marcel-office-sync update --todo-lists all` one time. After that, each `update` also takes the lists
  made since, and archives the notes of a list that is gone.
- **Known limit: do not move an existing knowledge base to a time zone further west yet** (`--timezone`). Some
  chat messages can then be in `_archive/` only. After a move further east, some can be in two notes.

### Added

- A tarball in each GitHub release, which Bun and npm can install. The README has the command.
- `--version` prints the version.
- `ask-marcel-office-sync get <address, id or path>`: one file, one mail conversation, or one file of the disk.
- The Teams chats: `--chats all` and `--chat <name>`.
- The change file and the problem file of each run, in `kb/_runs/`, and `--keep-runs`.
- `ask-marcel-office-sync prune`, and `--prune-older-than` for a prune after each sync.
- `--sites all`, `--loop all`, `--teams all`, `--groups all`, `--todo-lists all`, `--notebooks all`,
  `--plans all`, `--lists all` and `--onedrive`. Source flags can be combined in one command.
- `update --max-age <minutes>`, `--since-days <n>` and `--convert-timeout <seconds>`.
- `update --only <kinds>` and `update --skip <kinds>`: an update of some kinds of source. It does not
  move the time that `--max-age` reads.
- `Calendar/_agenda.jsonl`: each occurrence from 7 days back to 14 days forward.
- A `timestamp`, in UTC, in each log line on stderr.

### Changed

- An all-day event has its right days in a time zone west of UTC. They were one day early.
- Each file converts in a child process with a time limit, so one file cannot stop a run.
- A file or a chat that you have no access to is left in place and named, not counted as failed.
- An archive on an invitation is left out and named in the report: it gives no text of its own.
- The Microsoft 365 libraries are those of `ask-marcel-office-cli` 3.1.0. With no sign-in program on the
  computer, the message says to install that package.

### Security

- `mammoth` 1.12.3 (GHSA-fp33-4hh4-xjj5, high): a `.docx` made to be slow could hold up a run.
- `fast-xml-parser` 5.12.1 (GHSA-7cfw-w2rf-f3jc, moderate, and GHSA-474x-hrwr-fgx4, low): the parser of the XML
  in Office files.
- `cross-spawn`, `qs` and `semver` also moved past advisories. Only the test tools of this repository use them.
- A file on an invitation converts under the same time limit as each other file.

## 0.1.1 (2026-11-12)

The version on npm. It is older than all of the above.

## 0.1.0 (2026-09-03)

The first release: the document libraries of SharePoint and an Outlook mailbox as markdown.
