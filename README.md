# ask-marcel-office-sync

Your Microsoft 365 as plain markdown files, for people and local agents.

A Bun CLI that mirrors Microsoft 365 content into a local `kb/` folder as markdown, so agents
running on this machine can read company knowledge without calling Microsoft Graph themselves.

The job is to keep what a reader can use and to leave out the rest: Outlook's link wrappers were a
third of one vault by weight, a notification's icons are named by machine ids nothing can read, and
a picture's words belong under the picture rather than in a file of their own. What lands in `kb/`
is what a reader, or an agent, can actually use.

It syncs **SharePoint document libraries**, your **Outlook mailbox** (one markdown file per
conversation, with its attachments and the SharePoint files it links to), your **Microsoft To Do
lists** (one markdown file per task), the **channels of the Teams you belong to** (one markdown
file per post, with its replies beneath it), the **people directory** (one markdown file per
colleague, plus the org chart), your **Outlook calendar** (one markdown file per event, with what
it carried beside it), the **OneNote notebooks** of your sites and your own (one markdown file
per page), the **lists of your SharePoint sites** (one markdown table per list), your
**Planner plans** (one markdown file per task under its bucket, plus the board as one table) and
your **Teams chats** (one markdown file for each chat and day, with the files and the pictures of
its messages beside it).

Graph access goes through [`@ask-marcel/office-read`](https://github.com/ask-marcel/ask-marcel-office-cli/tree/main/read)
1.2.0 (the library of `ask-marcel-office-cli` 3.2), used as a library, which owns paging and
document conversion. The PDF of a deck attached to a mail or a group post comes from
`@ask-marcel/office-write` 1.2.0. This project has not published these packages on npm, so the repo
holds their tarballs in `vendor/`, both the build of 2026-12-26 from
pull request 142 of that repo, the first change after the tag `v3.2.0`. The sign-in is the program `ask-marcel-office-auth` of `ask-marcel-office-cli`. See
[docs/marcel-library-map.md](docs/marcel-library-map.md).

## Requirements

- [Bun](https://bun.sh) 1.2 or newer
- [Node.js](https://nodejs.org) 20 or newer, for the sign-in program
- A Microsoft 365 account, and the sign-in command `ask-marcel-office-auth` of [ask-marcel-office-cli](https://github.com/ask-marcel/ask-marcel-office-cli) 3.1.0 or newer. Do not install `@ask-marcel/office-auth` from npm: that package is a placeholder that is not from this project. Run `ask-marcel-office-auth login` one time before the first run. When the sign-in lapsed, an `ask-marcel-office-sync` run that asks you questions (the picker) can open a browser where you sign in again. `ask-marcel-office-sync update`, `ask-marcel-office-sync get` and a run with `--yes` do not open a browser: they stop and tell you to run `ask-marcel-office-auth login`

## Install

Get ask-marcel-office-sync in one of three ways:

- **With the Ask Marcel skill.** The program of [ask-marcel](https://github.com/ask-marcel/ask-marcel) holds this tool and the sign-in, from its first release on. There is nothing else to install.
- **From a release.** The first line installs the sign-in, the second this tool:

```bash
bun add --global ask-marcel-office-cli@3
bun add --global https://github.com/ask-marcel/ask-marcel-office-sync/releases/download/v0.4.0/ask-marcel-office-sync-0.4.0.tgz
ask-marcel-office-auth login
ask-marcel-office-sync --help
```

- **From a clone of this repo**, to change the code. There, `bun run sync` replaces `ask-marcel-office-sync` in the
  commands below, and `bun test` runs the suite:

```bash
git clone https://github.com/ask-marcel/ask-marcel-office-sync.git
cd ask-marcel-office-sync
bun install
bun run sync --help
```

The package `ask-marcel-decant` on npm is version 0.1.1 of 12 November 2026. It is older than this page:
do not use it. This tool is not on npm: `package.json` is marked `private`, because the libraries in `vendor/`
are not in a registry.

### Change from the version with the old name

Before the first run of `ask-marcel-office-sync` on a knowledge base that `decant` made:

1. Stop each scheduled job and script that starts `decant`, and wait for a run in progress to end.
2. Remove the old program: `bun remove -g ask-marcel-decant` (or `npm uninstall -g ask-marcel-decant`).
3. Start `ask-marcel-office-sync`. The first run that writes renames the settings `kb/.decant.json` to
   `kb/.sync-settings.json`. A dry run renames nothing: it reads the settings where they are.

Never use the two programs on one knowledge base. The first run leaves a small notice at `kb/.decant.json`, so a job
that you forgot stops: `decant update` ends with exit code 1, names this file, and copies nothing. (With
`--prune-older-than` it first writes that number into the notice, and then stops.) Its message proposes `--since`. Do
not do that: `decant` then runs, replaces the notice, and can write at the same time as the new program, because it
does not look at `kb/.sync.lock`. The notice does not stop its other commands, such as `prune`. So remove the old
program (step 2). When the first run was cut off just before it wrote the notice, the next run that writes does it.
Each such run writes the notice when it is not there, also in a knowledge base that `decant` never used. So leave
`kb/.decant.json` where it is: it is harmless.

## Run

```bash
ask-marcel-office-sync
```

Lists what you can read, grouped by what it is: the SharePoint sites, the Loop workspaces, your
OneDrive, the inboxes of the Microsoft 365 groups you belong to, your Microsoft To Do lists, the
Teams you are a member of, the OneNote notebooks of those sites and your own, the lists of those
sites, and the Planner plans of the groups you belong to. Each is marked with when it last synced
and how much it holds. Pick a
number and one or more libraries (or, for a Team, one or more channels), press `m` for your
mailbox, `c` for your calendar, `p` for the people directory or `h` for your Teams chats, and it
syncs.

Your Loop workspaces are on that list too, shown as `Loop - <workspace>`. A workspace keeps its
pages in a container no site listing returns, so they are found through the `.pod` manifest each one
carries; from there a workspace is synced exactly like a site, and `update` refreshes it with the
rest. A workspace nobody has opened may be missing from the index for a while: sync it by container
id with `--site-id` when that happens. ask-marcel-office-sync reads a maximum of 5000 manifests. If the index has
more, ask-marcel-office-sync shows the workspaces that it found and writes the warn line `workspaces.truncated` to
the log (set `KB_LOG_LEVEL=warn` to see it on standard error).

When Microsoft 365 refuses a place while the sites are listed, the screen says it. The library of a team, a
group or a private channel of yours is asked for again by the next `update`. After three days with a
refusal that lasts, ask-marcel-office-sync asks one time a day. A place that is locked, or that you know only from a shared
or recently used file, is named one time and not asked for again: give its address with `--site-url` if you can open
it. `--refresh` names all of them again. It is possible that such a place is in the list by another way.
A subsite that Microsoft 365 refuses is not named when its parent site is in the list.

Several sites can be taken at once: `1,3` for those two, or `all` for every source on the list. `all`
also takes your mailbox, your calendar and your Teams chats, after the
numbered sources. It does not take the people directory, because that costs one call for each person:
press `p` for it (see What a people sync writes). Taking
more than one site takes every library in each without asking, since the point of choosing them
together is not being asked once per site. Each site is summarised as it finishes.

To sync groups of sources without the picker, give a flag for each group. You can give many flags in
one command, and ask-marcel-office-sync syncs all of them in one run:

```bash
ask-marcel-office-sync --since 2026-11-12 --teams all --sites all --mailbox --calendar
```

`--sites all` takes every SharePoint site with all its libraries. It does not take the Loop
workspaces or your OneDrive: use `--loop all` and `--onedrive` for them. A Team takes all its
channels. If two flags name the same source, ask-marcel-office-sync syncs it one time.

ask-marcel-office-sync gets the list of each group before it syncs a source. The sources sync in the order of the
picker, and the mailbox, the calendar, the people directory and the Teams chats sync last. If Microsoft 365 refuses a
list or a source, the run names it as failed and goes on with the others, as with `all` at the picker. It ends
with exit code 3, and each `update` asks again for what is missing, but not for the people directory. A sign-in that ended, a full disk, or a refusal of
the only source that you chose stops the run. A team, a group, a list, a notebook, a site or a plan that is on no list
under the name that you gave stops it too, before any source is copied: give the same command again with the right name.

To refresh everything already synced, without being asked anything. Only the people directory is left
out until you name it (see What a people sync writes):

```bash
ask-marcel-office-sync update
```

That form is safe to schedule: it never opens a browser, also in a terminal. A lapsed sign-in ends
the run with exit code 1 and a message that tells you to run `ask-marcel-office-auth login`, instead
of waiting for input. `ask-marcel-office-sync get` and a run with `--yes` do the same. Any other source that fails is named as it fails, listed
in `kb/_sync-report.md` under the ones to try again, and passed over, so the sources after it are
still refreshed.

The exit code tells a script how the run ended:

| Code | Meaning |
|---|---|
| 0 | The run finished, and no item failed. |
| 3 | The run finished, and one or more items failed, or something that you chose is not in the copy yet. `kb/_sync-report.md` names them. Also when `problems.jsonl` could not be written: `problems.unwritten` is then in the logs. |
| 1 | The run stopped before the end, for example because the sign-in lapsed. |
| 2 | ask-marcel-office-sync did not accept the options. |
| 4 | Another ask-marcel-office-sync process uses the same knowledge base. ask-marcel-office-sync did nothing. |

`ask-marcel-office-sync prune` uses the same codes: 3 when a file stays (it is in `kb/.sync-aside.json`).

A script that copies the knowledge base after each run (a backup, or a commit to git) can continue
after 0 and after 3.

When you choose sources, ask-marcel-office-sync writes your choice in `kb/.chosen-sources.json` before it reads
anything. If Microsoft 365 refuses one source, library, channel or list, the others are still copied. Each later
`update` goes on with what is missing, also after a run that stopped or was killed. Until all is there, each run
prints `the first copy is not complete: ` with the names, and ends with exit code 3. An update of some kinds only does
this too, for example `update --only mailbox` while a team is missing. Only an expired sign-in or a full
disk stops the run, or a refusal of the only source that you chose. The form of the file, and what happens with
a source that you have no access to, are in [docs/chosen-sources-file.md](docs/chosen-sources-file.md).

Only one ask-marcel-office-sync process at a time writes to one knowledge base. Each run that writes (`update`, a
named run, a sync from the picker, `get`, `prune`) makes the file `kb/.sync.lock` at its start. The file
holds the process id, the start time and the command. The run deletes the file at its end, also
after an error. A second run on the same knowledge base stops at once with exit code 4. Its message
gives the process id, the command and the start time of the first run. A dry run makes no lock
file and is not stopped by one. If the process in the file does not run any more (for example, the
computer stopped), the next run takes the lock. It does this also when another program has that process
id now: the file holds the start of the process too, and the run compares it. It compares only on the same
computer and in the same container (`where` in the file: a short code, not the name of the computer). When
that computer does not tell when a process started, the lock stays. To remove a lock by hand, make sure that
no ask-marcel-office-sync process runs, then delete `kb/.sync.lock`.

**A container or a second computer that shares the folder of the knowledge base** cannot see the process of
the other one. So a run changes the time of `kb/.sync.lock` each 15 seconds while it works. When a run finds a
lock from another place, it looks at this time for up to 5 minutes. When the time changes, the other run works,
and this one stops with exit code 4. When the time stands still, the other run is gone, and this one takes the
lock and goes on. It compares no clocks. This is also so for a container that starts again after a crash. A
computer that sleeps in the middle of a run looks gone too. When it wakes up and another run took its lock, it
writes nothing more and stops with exit code 4. All that it saved stays, and a later run goes on from there.
The folder must let a run change the time of a file. On a disk that refuses this, a run that works looks gone after 5
minutes, and it stops when a run from another place takes the lock.

An agent can start an update before each question, and use `--max-age` to prevent too many updates:

```bash
ask-marcel-office-sync update --max-age 60
```

If the last update started less than 60 minutes before, ask-marcel-office-sync does nothing and ends with code 0. It
does not connect to Microsoft 365 and does not change `kb/_sync-report.md`. Each update that gets to
the end writes its start time in `kb/.last-update.json`, also an update with failed items (code 3)
and an update with no `--max-age`. A stopped update and a dry run do not write it. Thus a scheduled
`update` early in the day lets the checks of the agent find a recent update. If
`kb/.last-update.json` is missing, cannot be read, or gives a time after the time of the machine,
the update runs.

A named run (for example `ask-marcel-office-sync --mailbox`) that gets to the end writes its start time in the
field `last_run` of `kb/.last-update.json`, and keeps the field `at` of the last update. `--max-age`
reads only `at`. Thus a named run does not make a later update skip the other sources.

To update some of the sources more often than the others, name their kinds:

```bash
ask-marcel-office-sync update --only mailbox,chats,team
ask-marcel-office-sync update --skip lists,plan
```

`--only` syncs only these kinds, and `--skip` leaves these kinds out. The kinds are `site` (also a
Loop workspace and a OneDrive), `mailbox`, `group`, `todo`, `team`, `people`, `calendar`, `notebook`,
`lists`, `plan` and `chats`. A kind that the knowledge base does not hold is passed over with no
message. Such an update is not a full update: it writes only `last_run`, as a named run does, and
never moves `at`. An update takes the people directory only when you name it, with `--only people` or
with `--people` (see What a people sync writes). `--skip people` stays valid. With `--max-age` it does nothing when the last **full** update is recent. It runs
each time when the last full update is older, also when the last update of the same kinds is recent.

### What changed in each run

Each run that changes one item or more writes `kb/_runs/<stamp>/changes.jsonl`: one JSON line for
each item that the run added, changed, moved or removed. `<stamp>` is the start time of the run in
UTC with each `:` changed to `-`, for example `2026-11-17T09-00-02.123Z`, so the folders sort by
time. After the file, ask-marcel-office-sync prints its path on stdout on a line of its own:

```text
changes: /data/kb/_runs/2026-11-17T09-00-02.123Z/changes.jsonl
```

ask-marcel-office-sync writes each row before it saves the state of the item. Thus a run that stops, or that you
kill, keeps the rows of what it wrote, and the next run can give a row again. A run got to the end
if `last_run` in `kb/.last-update.json` is equal to the `run` field of its rows.

A run with no change and a dry run write no file and print no line. ask-marcel-office-sync deletes the `_runs/`
folders that are more than 7 days old at the end of each run. `--keep-runs <days>` changes this
number. The mailbox, the group inboxes, the Teams channels, the Teams chats, the calendar, the To Do
lists, the Planner plans, the files of the libraries (SharePoint sites, OneDrive, Loop workspaces),
the pages of the OneNote notebooks, the SharePoint lists and the people directory give rows. The
fields, their values and the rule of the stamp are in [docs/change-file.md](docs/change-file.md).

Each run that could not get one item or more also writes `kb/_runs/<stamp>/problems.jsonl`, in
the same folder: one JSON line for each item that failed, that failed 3 times, or that you cannot
open at the source (`no-access`). The line of a file from a Teams chat or a mail gives the id of
the message and the link of the file. The line of a full Teams chat or channel gives its id, because
two chats can have the same name. Thus a program can list the files that you
cannot open, and you can ask their owners for access. After the `changes:` line, ask-marcel-office-sync prints the
path of the file on a line of its own:

```text
problems: /data/kb/_runs/2026-11-17T09-00-02.123Z/problems.jsonl
```

A run with no problem and a dry run write no file and print no line. A run that stops writes the
problems of the sources that ran before it stopped. The same `--keep-runs` rule deletes the file.
The text of the `_sync-report.md` files stays the same. The fields and their values are in
[docs/problems-file.md](docs/problems-file.md).

Each run also prints how long each source took, one line for each source, before the `changes:` line:

```text
seconds: 74.3 mailbox Mailbox
seconds: 12.0 people People
```

A line gives the seconds, the kind of source and its name. A source that failed has no name on its
line. A source that fails before its sync starts, for example a team whose channels ask-marcel-office-sync cannot
list, gets no line. The time to list the sources before the first one is in no line.

While a run goes on, it prints a line for each start of a source, for each wait of more than ten seconds, for the
first wait of a source that is too long to make, and for each source that had to stop. A source that works for long
gives a line each five minutes, with how much of what it counts now is done. Each line gives the time, in UTC, and
the kind of source. It gives no name, no address and no content, so a log shows where a long run stands:

```text
start: 2026-11-17T09:00:04.512Z chats
wait: 2026-11-17T09:01:10.007Z chats 60 s, Microsoft is busy or does not answer
still: 2026-11-17T09:05:04.530Z chats 214/6900
busy: 2026-11-17T09:12:03.418Z chats, Microsoft asks for a wait of 3600 s, too long for this run
stop: 2026-11-17T09:12:41.930Z chats, Microsoft was busy or silent for too long
```


The first run after an upgrade from a version with no ids in the notes of the calendar, To Do and
Planner writes each of these notes again, to add the ids. This run gives no row for these notes.
To do this, the calendar reads each event of `kb/Calendar/` one time.

The mailbox gives a row for each thread that changed: a new or removed message, a flag, a category,
an importance, a read, or an edited draft. It also gives a row for each mail that moved to a
different folder, with the `Message-ID` of the mail as its key. `ask-marcel-office-sync get "<key>"` writes the
thread of that mail. A group inbox gives the same thread rows, with the id of the group, and with no
folder. The Teams chats give a row for each note of a chat and a day: a new message, an edited
message, or a deleted message. A Teams channel gives a row for each post: a new reply, an edited
message, a deleted reply, or a deleted post.

### Get one file or one mail conversation

`ask-marcel-office-sync get` gets one item, not a full source. It takes one value:

```bash
ask-marcel-office-sync get "https://contoso.sharepoint.com/sites/Pepco/Shared Documents/QBR.pptx"
ask-marcel-office-sync get AAMkAGI2TG93AAA=
ask-marcel-office-sync get "C:\Users\me\Desktop\Roadmap.pptx"
```

| Value | What ask-marcel-office-sync gets |
|---|---|
| The address of a file on SharePoint or OneDrive | That file. This can be the `webUrl` of the file, or a link from "Copy link". ask-marcel-office-sync finds the library and the file from the address, so you do not give two ids |
| The id of a mail message | The full conversation of that message, with its attachments and its linked files |
| The RFC `Message-ID` of a mail, for example `"<abc@example.com>"`. This is the `key` of a `moved` mail row in the change file and the `internet_message_id` of a message in a thread note. You can give it with or without the angle brackets | The same conversation. If the mailbox has two copies of the mail, for example one in Sent Items and one in Inbox, ask-marcel-office-sync uses the first copy. The two copies are in the same conversation |
| The id of a conversation (the `conversationId` that `ask-marcel` prints) | That conversation |
| The address of a mail in Outlook on the web, on `outlook.office.com`, `outlook.office365.com` or `outlook.cloud.microsoft`. This can be the `webLink` of the message | The same conversation |
| The path of a file on the disk: with a drive letter (`C:\…`), a UNC path (`\\server\…`), a path that starts with `/`, `./` or `../`, a path with a `\`, or a file name with an extension (`Roadmap.pptx`, in the current folder) | That file, read with no sign-in and no call to Microsoft 365 (see `kb/Picked/Local/` below) |

ask-marcel-office-sync prints the path of the markdown file on the standard output, and nothing else there. Thus a
script or an agent can read the file immediately. The exit code is 0 for success. If ask-marcel-office-sync cannot
get the item, it prints the cause and the exit code is 1. If Microsoft 365 refuses only the pictures or the scanned
pages of a file, the text is there and the exit code is 0. A line on stderr that starts with `warning: ` says what is
missing: get the file again later. The cause has the same words as the
report of a sync. If no file is at the address, or if you
cannot open the file, the cause is `no file is at this address, or you cannot open it`. Microsoft 365
gives the same answer for the two conditions. The cause ends with the words of Microsoft 365, for
example `(Graph: sharesAccessDenied: …)`. Give these words when you report a problem.

The item goes in `kb/Picked/`, with the same files as a sync writes:

```
kb/Picked/
  Files/<Site>/<Library>/<folders>/QBR.pptx.md      the text of the file
  Mailbox/threads/<day>-<id>-<subject>/<subject>.md the conversation, with its attachments
  Local/Roadmap-1a2b3c4d.pptx.md                     a file of the disk
```

The kind of the file sets the files that ask-marcel-office-sync writes adjacent to the text:

| Kind | Files that ask-marcel-office-sync writes |
|---|---|
| Text document (`.txt`, `.html`, `.odt` and the other text kinds), invitation (`.ics`), shortcut (`.url`) | Only the text, `Minutes.odt.md` |
| Presentation (`.pptx`, `.ppt`) and `.rtf` | The text and a PDF of the slides, `QBR.pptx.md` and `QBR.pptx.pdf` |
| Word document (`.docx`, `.docm`, `.doc`), workbook, PDF, picture and `.svg` | The text and the original file, `Budget.xlsx.md` and `Budget.xlsx` |
| Saved email (`.eml`) | A folder `Fwd.eml/` that holds the text `Fwd.eml.md` and each file that the email carried |
| Archive (`.zip`) | A folder `Pack.zip/` that holds the archive and one text file for each file in it. For an archive, ask-marcel-office-sync prints the path of this folder |

The pictures of a Word document or a workbook go in the folder `<name>.media/`, adjacent to the
text. If the folders of the file are too deep for the path limit of Windows, the file goes directly
in `Files/<Site>/<Library>/`. Then its name has a hash of its folders, for example
`QBR-1a2b3c4d.pptx.md`, and the folder of a saved email or an archive has the name without the
extension.

A file on the disk goes in `kb/Picked/Local/`, with the same files as a file of a library. Its name
has a hash of its folder. Thus the same file goes to the same path each time, and two files with the
same name from two folders go to two paths. The note gives `source: local file` and the name of the
file, but not the full path of the disk, because that path holds the name of the user of the
computer. ask-marcel-office-sync reads the file with no call to Microsoft 365, thus this get needs no sign-in.
`--max-size-mb` and `--convert-timeout` apply. `--convert-timeout` stops the text conversion, but not
the read of the pictures of the file, as for a file of a library. A file that needs a PDF render cannot use OneDrive
from the disk: a presentation (`.pptx`) gives its text and a note that the slides were not
rendered, and a `.ppt` or an `.rtf` fails. A path in the export folder, or a folder, stops the get
with exit code 2.

`kb/Picked/` has no state file. Thus `update` does not refresh these items, and it does not start to
sync the source that an item came from. To refresh an item, get it again. `get` accepts only `--out`,
`--max-size-mb`, `--convert-timeout` and `--help`. Each other flag stops the run with exit code 2
and a message that names the flag.

### How far back

The first run that has something to sync asks how far back to reach: a day such as `2025-01-01`, a
number of days such as `7`, or `all`. The answer is kept in `kb/.sync-settings.json`, and every later run
reaches back to the same day without asking, `update` included. A number of days is kept as the
number, not as a day (see A window that moves). From that day on, ask-marcel-office-sync syncs mail, group inboxes, Teams posts,
Teams chats, the calendar, library files and OneNote pages, each by its own date: a message by the
day it arrived, a chat message by the day it was written, a group thread by its last post, a post or
a page by its last change, a file by its last
edit, an event by the day it starts (a recurring series is kept whatever day it began, since it may
be running still). To Do lists, Planner plans, SharePoint lists and the people directory always
come whole: they say how things stand now, and a board missing its old open tasks would mislead.
ask-marcel-office-sync finds these dates in UTC, and the dates of calendar events in the zone of the knowledge base
(see Time zone).

To move the day, run once with `--since`, which keeps the new day for every run after it:

```bash
ask-marcel-office-sync update --since 2024-06-01
```

Moving the day earlier fetches what the narrower reach left out, on each source's next run: a source
that keeps a cursor reads it out first, so nothing deleted since the last run goes unnoticed, then
reads the source again once (the mailbox and a Teams channel from the new day, the other sources
whole) and writes only what it had left out. Moving the day later deletes
nothing: what is already in `kb/` stays. `update` and a run that names a source by flag never ask;
with no day kept yet, they reach everything. Clearing `kb/` clears the day with it, and the next run
asks again. A day that cannot be read, mistyped by hand in `kb/.sync-settings.json`, stops the run rather
than syncing everything; `--since` sets it again.

#### A window that moves

To reach back a number of days from the day of each run, run once with `--since-days`:

```bash
ask-marcel-office-sync update --since-days 7
```

ask-marcel-office-sync keeps the number (`"sinceDays": 7` in `kb/.sync-settings.json`), not the day. Each later run starts
its window that number of days before its own day, counted in the zone of the knowledge base (see
Time zone). Thus a run on 17 November with `7` reaches from 10 November, and a run on 20 November
reaches from 13 November. `0` reaches from the day of the run. The number must be a whole number
from 0 to 36500. Each other value stops the run with exit code 2.

- A later `--since <day|all>` replaces the kept number, and a later `--since-days` replaces a kept
  day.
- One run cannot have `--since` and `--since-days` together. The run stops with exit code 2.
- A dry run uses the window and keeps nothing.
- When the window moves forward, ask-marcel-office-sync deletes nothing. What is already in `kb/` stays until a
  prune deletes it (see Prune old notes).
- A `kb/.sync-settings.json` written before this option, with a day or `all`, stays valid.

For the mailbox and for Teams channels, ask-marcel-office-sync sends the day to Microsoft Graph. Thus a first run
reads only the mail and the posts from that day on, and a first run with the day of today is short.
For the other sources, ask-marcel-office-sync reads the full list from Graph and then applies the day.

Graph returns a maximum of 5,000 messages for a mail folder that is read from a day. ask-marcel-office-sync counts
the messages that each such folder returns. Before a folder gets to that limit (at 4,000 messages),
ask-marcel-office-sync reads that folder whole one time. Thus no mail is lost.

A mail folder that is read from a day has one limit. If you change the flag or the category of a
message that arrived before the day, it is possible that Graph does not report the change. The note
of that thread then keeps the earlier mark until ask-marcel-office-sync writes the thread again.

A run that stops can leave a queue of library files for the next run. If the next run has a later
day, ask-marcel-office-sync removes from that queue each file that is not in `kb/` and that was last edited before
the day. A return to the earlier day reads the library whole, and these files then come back.

### Prune old notes

A knowledge base that gets a sync each hour grows with no limit. A prune deletes the notes that
stopped being live more than a number of days before the day of the run. Microsoft 365 keeps the
source, so a deleted note can come back. What you wrote into a note yourself does not come back: a prune
deletes it with the note, and makes no copy in `_archive/`. A prune makes no call to Microsoft 365.

```bash
ask-marcel-office-sync prune --older-than 30 --dry-run
```

```bash
ask-marcel-office-sync prune --older-than 30
```

```bash
ask-marcel-office-sync update --prune-older-than 30
```

- `ask-marcel-office-sync prune --older-than <days>` does one prune.
- `--prune-older-than <days>` on a sync keeps the number in `kb/.sync-settings.json` (`"pruneDays"`). That
  run and each later sync prune after the sync. A sync that stops (for example, the sign-in lapsed)
  does no prune. `--prune-older-than off` removes the number.
- `ask-marcel-office-sync prune` with no `--older-than` uses the kept number. With no number at all, it stops with
  exit code 2. There is no default number: with no number, ask-marcel-office-sync deletes nothing.
- The number of days is a whole number from 1 to 36500. ask-marcel-office-sync counts the days in the time zone of
  the knowledge base, as for `--since-days`.
- `--dry-run` deletes nothing and writes nothing. It gives each unit that the prune deletes, and the
  reason why each old unit stays.
- `--prune-skip <kinds>` leaves out kinds of source, with commas: `mailbox`, `calendar`, `todo`,
  `plan`, `site`, `loop`, `notebook`, `team`, `group`, `chats`, `archive` or `picked`.
- `--prune-keep-folder <name>` keeps each thread that has a mail in this mail folder. Give the option
  again for more folders. ask-marcel-office-sync keeps these two options with the number. They stay until you
  name them again: `update --prune-older-than 60` changes only the number, and with `--prune-skip site` also the kinds, but
  not the folders. A `prune` by hand follows them too, also when the settings hold no number. `--prune-older-than off` takes the number and both
  options away.
- `--prune-keep-list <file>` keeps each unit of the file. Write one unit on each line:
  `<source_kind> <source> <key>`, the three fields of a row of the change file (see The change file).
  Separate the fields with tabs, or with spaces when the key has no space. ask-marcel-office-sync skips an empty line
  and a line that starts with `#`. ask-marcel-office-sync reads the file at each prune and does not keep it.

A window that reaches further back than the prune number stops the run with exit code 2, because
each sync would get back what the prune deletes. An example is `--since-days 14` with
`--prune-older-than 7`. A day that you give with `--since` before the limit of a kept prune number
also stops the run. A kept first day is not refused.

**The rule.** A prune deletes a full unit or nothing of it. A unit is one note with its own files: a
mail thread with its `_attachments/` and `_linked/` files, a thread of a group inbox, a post of a
channel, a day of a chat, a OneNote page, an event, a task, a file of a library (a SharePoint site, a
OneDrive or a Loop workspace) with its converted copies, a day folder of `_archive/`, or an item of
`Picked/`. A live unit stays. For a unit that is not live, the age counts
from the last moment that it was live, never from its start. When ask-marcel-office-sync cannot tell, the unit stays.

| Unit | Live while | Age counts from |
|---|---|---|
| Mail thread | A mail has an open follow-up flag, a mail is an unsent draft that is not in Deleted Items or in Junk Email, or a mail is in a keep folder | The last mail of the thread |
| Thread of a group inbox | (never) | The last post of the thread |
| Post of a channel | (never) | The last activity of the post: a reply or an edit |
| Day of a chat | (never) | The day of the note |
| OneNote page | (never) | Its last edit |
| File of a library | A unit that stays links to it: a mail thread, a thread of a group inbox or a day of a chat | Its last change |
| Single event, exception of a series | Its end is not before the limit day | Its end |
| Recurring series | The rule has no end, or its last day is not before the limit day | The day after the last day of the rule |
| To Do task, Planner task | It is not completed, or it repeats | The day that it was completed |
| `_archive/<day>/` | (never) | The day of the folder |
| `Picked/` item, also in `Picked/Local/` | (never) | The time that `ask-marcel-office-sync get` wrote its files |
| People, SharePoint lists | Always | Never pruned |

A unit of the keep list stays. These units also stay, because ask-marcel-office-sync cannot tell their age:

- A thread written before ask-marcel-office-sync kept the flags of its mails. It stays until a new mail comes.
- A series whose rule ends after a number of occurrences.
- A unit that a sync must try again: a mail thread, a thread of a group inbox, a post, an event, a task, a
  OneNote page or a file of a library. A new mail or a new reply can wait for that try. It stays until a
  sync writes it or removes it. An event goes by its age all the same when only a file of it could not be
  read three times. An event that Microsoft 365 refuses itself stays also after three tries, because it can
  have been moved to a later day. A mail thread or a file of a library that is in the queue of its sync also stays.
- Each file of a library, when the state of the mailbox, of a group inbox or of the chats is there
  and ask-marcel-office-sync cannot read it (`links not known`).
- An event or a task that no sync wrote since this version. Each sync of To Do and Planner keeps
  the day of completion of each task. The calendar keeps the end of an event when it writes the event.

A draft in Deleted Items or in Junk Email does not keep its thread. The mailbox sync gets the ids of
these two folders from Microsoft 365 one time, by names that are the same in each language, and keeps
them in its state. Until the sync knows an id, each draft keeps its thread. An open flag keeps its
thread in each folder.

No state keeps a link to a OneNote page or to a post of a channel. Thus a prune deletes them by their
last edit and the keep list only. To keep each page, use `--prune-skip notebook`.

A file of a library stays while a unit that stays links to it. The dry run gives the reason
`linked from <note>`. A unit that the same prune deletes does not keep a file, in a dry run too. The
units of a kind that `--prune-skip` leaves out all stay, so each of their links keeps its file.

**What a prune deletes for one unit.** The note and the files of its folder, its lines in
`Mailbox/_meta/*.jsonl`, `_index.md` and `_board.md`, and the folders that the delete makes empty.
ask-marcel-office-sync writes the `_index.md` of a channel, of a chat, of `Chats/` and of a library again from the
units that stay. In
`Calendar/_agenda.jsonl`, the line of the occurrence stays with `"note": null`, as a sync writes an
occurrence that has no note. A picture of `Mailbox/_inline/` goes only when no thread that stays
shows it. The pictures of `Picked/Mailbox/_inline/` stay. A pruned unit does not go to `_archive/`.
The next calendar sync writes the note of a series again when one of its exceptions was pruned.

**The rows.** Each pruned unit gives one row with `"kind": "pruned"` in the change file. `ask-marcel-office-sync
prune` writes its own `kb/_runs/<stamp>/changes.jsonl` and prints the `changes:` line. A sync that
prunes writes the rows after its own rows, in the same file.

**No return with no cause.** Each state that a prune changes keeps the limit day of its last prune
(`"prunedBefore"`). When ask-marcel-office-sync reads a source whole (a refused cursor, a lost cursor file, the
4,000-mail rule, To Do, Planner and OneNote at each run), it does not write again a unit that the
state does not hold and that a prune would delete now. A unit with a cause comes back in full, with an
`added` row: a new reply in the thread, a new post, an open flag, a later end, a task opened again, an
edit of a page or of a file. A day of a chat comes back only with an earlier day that you give by
hand. A run that reaches further back than the cursors, with a day that you give by hand, removes the
mark of the mailbox, the calendar, a group inbox, a team, the chats or a site, and gets the old units
again. For a site, one library that reaches further back removes the mark of each library of the site.
A day removes the mark one time for each library, channel and chat, and one time for a source with no such parts. A
prune after that run counts again, also while Microsoft 365 still refuses one of them (`"reachedBack"` in the state).
The prune also notes the first day that `kb/.sync-settings.json` keeps then. So a prune made after you gave a day
counts, also when no run could read the source back to that day yet.

**A prune that stops.** The prune writes the rows first, then the state, then it deletes the files.
The state keeps the files to delete (`"pruneOwed"`) until they are gone. If the process stops after
the state was saved, the next prune deletes these files first. A file that ask-marcel-office-sync cannot delete goes
into `kb/.sync-aside.json`, the run ends with exit code 3, and the next run tries to delete it again.
A second prune with the same number deletes nothing.

The output gives one line for each source and one total line:

```text
Mailbox: 12 pruned, 3 kept by a rule, 4.2 MB freed
prune: 20 pruned, 5 kept by a rule, 6.1 MB freed
```

A prune reads and deletes nothing outside the folder of the knowledge base. It does not follow a link
or a junction out of that folder.

### Time zone

ask-marcel-office-sync uses one time zone for each knowledge base. The zone sets these values:

- the day folder of a mail thread
- the time of each message in a thread note
- the start and the end of a calendar event
- the completed day of a task, when Microsoft 365 gives it with a time
- the day folder of a Teams post
- the days on each `_index.md` page.

ask-marcel-office-sync keeps the zone in `kb/.sync-settings.json`, together with the day from How far back. Each later run
uses the kept zone, also on a machine in a different zone. With no zone kept, a run uses the zone of
the machine. Thread notes and calendar notes give the zone in their `timezone:` line.

When the file has a zone that the machine does not know, for example a name with a typing error, the run does not
stop. It uses the zone of the machine and prints one line on stdout that starts with `warning: `, with the wrong
value and the zone that it uses. A sync that writes then keeps the zone of the machine in the file, so the line comes one
time. A dry run, `prune` and `get` do not keep it, so there the line comes each time.
`ask-marcel-office-sync get` gives the line in its log on stderr.

The chats keep the zone that they were filed in. When the machine does not know that zone, the chats stop before
ask-marcel-office-sync reads or files one of them: in another zone, a message could stand in two notes or in none. The
message names the zone, `kb/_sync-report.md` and the problem file name the chats as failed, and an update goes on with the
other sources and ends with exit code 3. Run ask-marcel-office-sync on a machine that knows the zone, or install a newer
version. The chats then go on from where they were. A prune in the same run still deletes the old chat notes.

Chats of version 0.3.0 or older do not keep the name of their zone, so they cannot stop. Run this version one time on a
machine that knows the zone, before you use the folder on another machine.

To change the zone, run one time with `--timezone`. ask-marcel-office-sync keeps the new zone for all later runs:

```bash
ask-marcel-office-sync update --timezone Asia/Shanghai
```

A dry run keeps nothing. After the change, each mail, event, post and chat message stays in one current note:

- A thread folder that is already in `kb/` does not move.
- The note of an event or of a Teams post moves to the folder of its new day when the event or the post
  changes.
- The day notes of a chat stay as they are. The new zone starts on the day after the last day note of the
  chat. Near that day, a note can hold a message of the day beside it. The heading of that message gives
  its day and its hour.

When the old zone cannot be written down with the chats, the run stops before it writes anything. Run the
same command again.

### Options

You can give many source flags in one command. ask-marcel-office-sync syncs all the sources that they name.

A flag that names one source (`--team`, `--chat`, `--plan` and the others with a name, an id or an address)
takes one name. For two teams, run the command one time for each, and each later `update` syncs both. For every
team, give `--teams all`. A command that gives such a flag, or a setting such as `--since`, more than once does
nothing and ends with exit code 2, and so does one with both `--site-id` and `--site-url`.

A site that you name alone (`--site-id` or `--site-url`, with no `--drive-id`) is asked about: you choose its
libraries. With `--yes`, or beside another source, ask-marcel-office-sync takes all of them and asks nothing.

| Option | Meaning |
|---|---|
| `--site-id <id>` | Sync this site without showing the picker |
| `--site-url <url>` | Sync the site at this address, for sites the search index does not list |
| `--drive-id <id>` | Sync only this library; repeat for several |
| `--mailbox` | Sync your Outlook mailbox without showing the picker |
| `--people` | Sync the people directory, everyone in your Teams, without the picker: one call for each person. With `update`: refresh it too |
| `--calendar` | Sync your Outlook calendar without showing the picker |
| `--group-id <id>` | Sync one group inbox without the picker, by its id or its address |
| `--todo-list <name>` | Sync one To Do list without the picker, by its name or its id |
| `--team <name>` | Sync every channel of one Team without the picker, by its name or its id |
| `--notebook <name>` | Sync one OneNote notebook without the picker, by its name or its id |
| `--lists <site>` | Sync the lists of one SharePoint site without the picker, by its name, its id or its address |
| `--lists all` | Sync the lists of every SharePoint site without the picker. Loop workspaces and your OneDrive are not included (see What a SharePoint lists sync writes) |
| `--plan <title>` | Sync one Planner plan without the picker, by its title among the plans listed or by its id |
| `--chat <name>` | Sync one Teams chat without the picker, by its topic, by the name of a person in it, or by its id. ask-marcel-office-sync keeps the chat for `update` (see What a Teams chats sync writes) |
| `--sites all` | Sync every SharePoint site with all its libraries, without the picker. Loop workspaces and your OneDrive are not included |
| `--loop all` | Sync every Loop workspace without the picker |
| `--onedrive` | Sync your OneDrive without the picker |
| `--teams all` | Sync every Team with all its channels, without the picker |
| `--groups all` | Sync every group inbox without the picker |
| `--todo-lists all` | Sync every To Do list without the picker, and keep the choice: each later `update` also takes the lists made since (see What a To Do sync writes) |
| `--notebooks all` | Sync every OneNote notebook without the picker |
| `--plans all` | Sync every Planner plan without the picker |
| `--chats all` | Sync every Teams chat without the picker: one-to-one chats, group chats and meeting chats |
| `--max-age <minutes>` | Only with `update`: do nothing if the last update started less than this number of minutes before |
| `--only <kinds>` | Only with `update`: sync only these kinds of source, with commas, for example `mailbox,chats,team` |
| `--skip <kinds>` | Only with `update`: leave these kinds of source out, with commas, for example `lists,plan` |
| `--keep-runs <days>` | Keep the change files and the problem files of `kb/_runs/` for this number of days (default 7; see What changed in each run) |
| `prune --older-than <days>` | Delete the notes that stopped being live more than this number of days before. No call to Microsoft 365 (see Prune old notes) |
| `--prune-older-than <days\|off>` | Prune after this sync and after each later sync, and keep the number; `off` removes it |
| `--prune-skip <kinds>` | Leave these kinds of source out of the prune, with commas, for example `site,notebook`. Kept with the number |
| `--prune-keep-folder <name>` | Keep the threads of this mail folder; repeat for more folders. Kept with the number |
| `--prune-keep-list <file>` | Keep each unit of this file, one `<source_kind> <source> <key>` on each line. Read at each prune |
| `--since <day\|all>` | Reach back to this day (`2026-01-31`), or through everything, and keep it for every later run (see How far back) |
| `--since-days <n>` | Reach back n days from the day of each run, and keep the number for every later run. A whole number from 0 to 36500, not with `--since` (see A window that moves) |
| `--out <folder>` | Write the knowledge base to this folder (default `kb`). This option has priority over `KB_ROOT`. Use the same folder for each run, because the sync state is in that folder |
| `--dry-run` | Report what would be done and write nothing |
| `--max-size-mb <n>` | Skip files larger than this (default 50) |
| `--concurrency <n>` | How many items to convert at once (default 4); `1` is strictly sequential |
| `--convert-timeout <seconds>` | Stop the conversion of one file after this time (default 120). ask-marcel-office-sync tries the file again on the next run (see Time limit of a conversion) |
| `--refresh` | List the sites afresh instead of drawing the picker from the ones last seen |
| `--timezone <zone>` | IANA zone of the knowledge base, for example `Asia/Shanghai`. ask-marcel-office-sync keeps it for all later runs (see Time zone). Default: the kept zone, or the zone of this machine |

## What lands in `kb/`

```
kb/
  .sync-settings.json                      how far back the runs reach (a day, a number of days, or all), the time zone,
                                    the prune number, if any (see Prune old notes), and the choice of every
                                    To Do list, if made
  .chosen-sources.json            what you chose and is not in the copy yet (see Run)
  .reread-sources.json            the sources whose record was damaged and that are not read whole again yet
                                    (see A record that cannot be read, or is damaged); only when there was one
  .sync.lock                      the process that writes to kb/ now (see Run); deleted at the end of the run
  .last-update.json                 the start time of the last update that got to the end (`at`),
                                    and of the last run of any kind (`last_run`)
  _runs/<stamp>/changes.jsonl       one line for each item that the run changed (see What changed
                                    in each run)
  _runs/<stamp>/problems.jsonl      one line for each item that the run could not get (see What
                                    changed in each run)
  _sync-report.md                   what the last run left behind, every source in one file
  .sync-aside.json                  files let go that did not move to _archive/ (see Re-running)
  Picked/...                        the items that `ask-marcel-office-sync get` fetched one at a time (see Get one
                                    file or one mail conversation)
  _archive/2026-10-13/...           the earlier copy of each file, under the day of the run that
                                    moved it: deleted at the source, renamed, moved, or replaced by
                                    an edit (a second copy of one path that day goes under 2026-10-13-2/)
  SharePoint sites/<Site>/
    .sync-state.json                what has been synced, and where the next run resumes
    .sync-cursor.json               when the last run ran, and the delta cursors (see Re-running)
    .note-texts.json                a short code of the last text of each note, to see if you wrote in it
    _sync-report.md                 what did not make it in, and why (only when there is something)
    _members.md                     who can open the site
    <Library>/
      _index.md                     every document, the one changed last first
      <SharePoint folders mirrored>/
        Roadmap.pptx.md             slide text
        Roadmap.pptx.pdf            the rendered deck
        Contrat.pdf                 the original
        Contrat.pdf.md              its text layer
        Contrat.docx                the original
        Contrat.docx.md             the text, with a link to each picture at its position
        Contrat.docx.media/         those pictures, kept as files
  Loop workspaces/<Workspace>/      the same shape, for a Loop workspace
  OneDrive/<Owner>/                 the same shape, for a personal OneDrive
  Group inboxes/<Group>/            a group's conversations (see the mailbox layout below)
  Mailbox/                          your own Outlook mailbox
  Calendar/
    .sync-state.json                every event filed
    _agenda.jsonl                   each occurrence from 7 days back to 14 days forward
    2026-09-12/                     the day each event starts
      Offsite planning.md           the event: when, where, who, how to join, what it is about
      Offsite planning.attachments/ what the invitation carried, as markdown, and each Word file,
                                    workbook and large CSV itself
  People/
    .sync-state.json                who is filed, and a fingerprint of what each page was made of
    _org-chart.md                   everyone under their manager, linked to their pages
    Jane Doe.md                     one page per colleague
  To Do/<List>/
    .sync-state.json                which tasks are filed, and what each one last looked like
    _index.md                       the open tasks by due day, then the completed ones
    2026-09-12/                     the day each task is due
      Book the venue.md             the task, its notes, its steps and what it links to
    undated/                        the tasks with no due day
  OneNote/<Notebook>/
    .sync-state.json                every page filed, and what it last looked like
    <Section group>/<Section>/      the notebook's own structure
      Kick-off.md                   one page
  SharePoint lists/<Site>/
    .sync-state.json                every list filed, and a fingerprint of what its table was made of
    Projects.md                     one table per list
  Planner/<Plan>/
    .sync-state.json                every task filed, and the etags its page was made from
    _board.md                       the whole plan as one table, linking each task
    <Bucket>/
      Book the venue.md             one task, under the lane it sits in
  Teams/<Team>/
    .sync-state.json                every post filed
    <Channel>/
      _index.md                     every post, the latest activity first
      2026-09-10/                   the day each post was first posted
        Venue for the offsite.md    the post and its replies, as one thread
  Chats/
    .sync-state.json                the chats that ask-marcel-office-sync follows, and each day filed
    _index.md                       every chat, the latest message first
    <Chat>/                         the topic, the meeting title, or the names of the other people
      _index.md                     every day of the chat, the latest first
      2026-11-13.md                 the messages of that day, in order
      2026-11-13/_linked/           the files shared that day: the original, its text, its card
      2026-11-13/_inline/           the pictures pasted that day
```

Sources are shelved under the same headings the picker offers them under, so a source is found again
under the heading it was chosen from. A Microsoft 365 group is a site and an inbox wearing one title,
and the two halves land on different shelves: its documents under `SharePoint sites/`, its
conversations under `Group inboxes/`. Reports and summaries still spell out `(group inbox)` after the
name, where a bare name would leave a reader guessing which half they are reading.

Each document goes in the folders that it has in SharePoint. There is no day folder. Thus the path of
a document changes only when you rename or move the document at the source, and links to it continue
to work. The `_index.md` file of each library lists the documents, with the document that changed
last at the top. Each line shows the day of the change, the path as a link, and the person who made
the change.

When you rename or move a document at the source, ask-marcel-office-sync converts it again at its new path. Thus
the front matter, the `source:` link and the links to its pictures show the new place. The earlier
files of the document go to `_archive/`.

When you rename or move a folder, Microsoft Graph sends the folder only, and not the documents in
it. Thus the state of each library keeps its folders by id. ask-marcel-office-sync reads each document under the old
path of the folder again by id, and converts it at its new path. A document that Graph no longer has
goes to `_archive/`.

When ask-marcel-office-sync reads a library whole, it gets a list of each document of the library. Thus ask-marcel-office-sync moves
to `_archive/` each recorded document that is not in that list. The report names each such document
with `no longer at the source`. A run with an earlier `--since` day reads each library whole and
compares the result with the state.

Before an edit replaces a document, a task or a Teams post, ask-marcel-office-sync moves the earlier version to
`_archive/<day of the run>/`. There, it keeps the path that it had in `kb/`. A file that you delete,
rename or move at the source goes there too. If the folder of that day already holds the path,
ask-marcel-office-sync uses `<day>-2`, then `<day>-3`. Thus ask-marcel-office-sync never writes over an archived copy, and the
knowledge base keeps each earlier version without git. A move also deletes each folder that it makes
empty.

Two different SharePoint sites can share a display name (most often an unedited template title). The
picker shows each one's address alongside the name so they can be told apart before choosing, and if
a sync would otherwise land in a folder another site's `.sync-state.json` already claims, it is
written under a disambiguated one instead (`<Site>-<hash>/`) rather than merging into it. A notebook, a group
inbox, a To Do list, a Team, the lists of a site and a plan do the same, for example `To Do/Tasks-4f1c09ab/`. Names that
differ in capitals only count as one name, since Windows and macOS read them as one folder. The source whose id is in the
`.sync-state.json` of a folder keeps that folder in each later run, also when the other one is deleted or gets a new name.
The report of the run that makes the new folder names it. A To Do list that was made again under the name of a deleted one takes over its folder.

ask-marcel-office-sync 0.3.0 had one folder for each name of these five kinds. Two Teams of one name were mixed in one
folder: the first run of 0.4.0 finds the channels of the second Team by the id in their notes and reads them into its own
folder, and the notes that they have in the first folder stay there. The report says so.

Two group inboxes, To Do lists, plans or lists of sites of one name took the place of each other. If you chose two of
them with 0.3.0, you see one folder, for example `Planner/Move/`, with the notes of one of the two. The notes of the other
one are in `_archive/<day of the run>/Planner/Move/`, or are not there at all. ask-marcel-office-sync does not know the missing
one any more and does not name it: choose it again, and it gets its own folder. Its old notes stay in `_archive/`.

Known limit: a source that got a new name in Microsoft 365 needs no new choice, each update goes on with it. When you
choose it again, a site, a notebook, a group inbox, a To Do list or a Team is copied a second time under the new name. A
plan is not: it moves to the folder of its new name by itself.

### Names on disk

ask-marcel-office-sync makes each name safe on Windows, macOS and Linux:

- A character that Windows does not accept in a name (`/ \ : * ? " < > |`) becomes `_`.
- A name that Windows keeps for a device (`CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to
  `LPT9`) gets `_` after it, also with an extension: `nul_.txt`.
- A name that git reads as its own (`.git`, `.gitignore`, `.gitattributes`, `.gitmodules`) gets `_`
  in front of it.
- Windows and macOS read two names that differ only in letter case as one file, so the second name
  gets a suffix. An item whose title changes only in letter case keeps its file.
- The name of a To Do task is the first 80 characters of its title, cut at the end of a word. The
  heading of the note has the full title.
- The pictures of a document are numbered in sequence: `image-01.png`, `image-02.jpeg`.

Windows does not accept a path longer than 259 characters, counted from the drive letter, unless
long paths are on for the whole machine. ask-marcel-office-sync measures where the export folder is on the disk and
cuts a name when its path is too long. The cut name keeps its extension and gets 8 characters
of a hash of the full name, for example `Contrat de service avec le fournis-4db6e62d.docx.md`.
ask-marcel-office-sync keeps room below each name for what it adds later, such as the pictures of a document and
the `_archive/` folder. If a write still fails because its path is too long, the report gives the
length of the path that Windows refused. A write goes first to a temporary file, 8 characters longer
than the path, so the report can give 8 characters more than the path of the note.

ask-marcel-office-sync cuts the name of a file, but not the name of a folder. The deepest path that ask-marcel-office-sync makes
from its own names is the note of a mail thread: 151 characters below the export folder. Thus on
Windows, a sync (`ask-marcel-office-sync`, `ask-marcel-office-sync update`, or a source that you name) refuses an export folder
longer than 108 characters, counted from the drive letter. The run stops with exit code 2 and a
message that gives the length of the folder. Windows counts a short folder name, for example
`C:/Users/ABCDEF~1`, as you write it. A folder name that comes from the source (a plan, a bucket, a
folder of a site) has no length limit. Below such a folder, a path can still be too long, and the
report gives its length.

`ask-marcel-office-sync get` writes one item, thus it accepts an export folder of all lengths. ask-marcel-office-sync cuts the names
to the room that the folder leaves. If the path of the note is still too long, the get stops with
exit code 1. The message gives the path that Windows refused and its length. If ask-marcel-office-sync cannot write
an attachment or a linked file of a conversation, the get also stops with exit code 1. The message
gives the path of the note, and the path and the length of each file that ask-marcel-office-sync did not write.

Every generated markdown file opens with where it came from. A `source` that is a real SharePoint or
OneDrive link carries `?web=1`, so clicking it opens the browser viewer directly instead of prompting
to launch a desktop app; a mail conversation or a linked-drive-item source, neither a real URL, is
left as its plain label.

```yaml
---
source: https://tenant.sharepoint.com/sites/X/Roadmap.pptx?web=1
site: Espace Contoso
library: Documents
path: Projets/Roadmap.pptx
item_id: "01ABC..."
drive_id: b!one...
last_modified: "2026-05-12T09:31:00Z"
modified_by: Jane Doe
synced_at: "2026-07-23T14:00:00Z"
pdf: ./Roadmap.pptx.pdf
---
```

`item_id` and `drive_id` are the Graph ids of the file and of its library. The id of the file stays
the same when the file gets a new name or moves to a different folder of its library. The first run
of a library after an upgrade from a version with no ids adds them to the notes on disk. It
downloads no file for this.

### How each kind of file is handled

| Source | What you get |
|---|---|
| docx, docm, doc | the original, plus markdown holding its text |
| csv, odt/odp, msg, txt, md, html, json, sarif, xml, yaml, log | one markdown file |
| xlsx, xls, xlsm, ods | the workbook, plus markdown holding its cell text |
| loop, fluid, whiteboard | one markdown file, rendered by Graph since the page holds no text of its own |
| pptx | markdown for the text, plus a PDF of the slides (markdown alone when the source will not render it) |
| ppt, rtf | a PDF, plus markdown read back from it |
| pdf | the original, plus markdown holding its text layer |
| ics | one markdown record of each meeting and task: what it is called, when, where, who was asked, what it says |
| url | one markdown file linking where the shortcut goes, when that is a web address |
| eml | a folder: the message as markdown, and every file it carried taken out of the base64 it travelled in |
| zip | a folder that holds the archive and one markdown file for each document in it (a zip attached to a message also gets a manifest with the text of each file) |
| jpg, png, gif, webp, bmp, tiff, heic | the image, plus a markdown note pointing at it. The note says: "ask-marcel-office-sync does not read the text of a picture. Open the file beside this note." |
| svg | the file, plus a markdown note pointing at it |
| anything else | left in SharePoint and named in `_sync-report.md` |

A workbook is kept as it came as well as read. The conversion yields cell text and nothing else, so
a formula, a second sheet, a number format and a chart survive nowhere but the file itself; the
markdown names it under `original:`. A Word document is kept too, because its text does not hold a chart,
a SmartArt drawing, a formula, or whether a box is ticked. Every other document kind is markdown alone,
since for text the markdown is the content.

Version 0.4.0 is the first that keeps a Word document. It does this for new documents and for documents
that change. For a document that was copied before, the note stays alone until the document changes: an
update does not download all your Word documents again. The exception: when the first update asks again for a
whole mail or meeting because one of its files needs a repair, the Word documents of that mail or meeting are
kept too. A Word document that a password closes, or that is damaged, is not kept. A Word document inside an
Outlook file (`.msg`), or inside a mail that is attached to another mail, gives only its text.

Close a file of the copy before an update. While a file is open in another program, a new version of it
does not come. Its note waits too, but not the note of a file of a meeting. The report names the file and says what to do. A run tries again: the first three runs each time,
then one time a day until the file is closed.

A note does not hold a sheet of more than 50,000 cells. The note says so in its place, and
`_sync-report.md` names the sheet. The workbook is beside the note. A CSV file of that size is kept beside
its note too.

A CSV, HTML, XML or other text file can be in UTF-8, in UTF-16 or in Windows-1252, which Excel and Notepad
on Windows write. An HTML or XML file can also name another character set, but not ISO-2022-JP. The note has the correct
text for each of them. A CSV or a text cannot name its character set: one in another set, for example Windows-1251 or
GBK, is read as Windows-1252, and its letters are then wrong in the note. A file inside a zip, a `.msg` or an attached
mail must be in UTF-8.

ask-marcel-office-sync puts a zip file of a library into a folder with the full name of the zip file, for example
`Livraison.zip/`. The markdown of each file in the zip file goes into this folder too, in the folders
that the zip file holds. A zip file can hold all its files in one folder with the name of the zip
file. Then ask-marcel-office-sync does not make that folder again. A saved email (`.eml`) of a library also goes into
a folder with its full name, for example `Fwd.eml/`.

A zip file that is attached to a message, or that a message links to, goes into a different folder.
This folder has the name of the zip file without `.zip`, and it is adjacent to the card of the zip
file.

A link from one file in a zip file to a different file in it goes to the markdown of that file. Thus
the pages of a report in a zip file link to each other.

The converter reads the first 100 files of a zip file. When a zip file holds more files,
`_sync-report.md` names the files that stay in the zip file, for example `Contracts.zip, files 101 to
150`. The manifest of a zip file that is attached to a message also gives the number of these files.

A saved email is unpacked the way an archive is. The library has no parser for raw MIME and hands
the file back whole, which means every attachment sits in the middle of the text as base64, so the
message is read here instead: the header block, the text in whatever encoding a 7-bit transport
forced on it, and each file it carried written as a file and converted like any other. A file of a
kind nothing can read keeps the file and loses only the text.

A meeting invitation is read rather than kept. What survives is the summary, the time exactly as the
invitation states it (no timezone is converted, since there is no zone database here to do it with),
the location, the organiser, everyone asked, the recurrence rule, whether the invitation is a
cancellation, how long it lasts, the days that a series leaves out, the link, the attachments, the
comments, the categories and the description. When the mail or the event that the invitation came
with surely has the same description, the note says so and does not give it again. A file that is
inside the invitation is named, and its content is not in the note. A task of a calendar file is
there too, with its days and its status. What goes is the block of daylight-saving rules, the
reminders, the journal entries (`VJOURNAL`) and the vendor properties.

### Pictures and scanned PDF files

ask-marcel-office-sync does not read the text of a picture. It keeps each picture and each scanned PDF as a file, and
the markdown has a link to the file. An agent that can read pictures opens the file from the link.
ask-marcel-office-sync needs no Python.

Older versions had the options `--ocr`, `--no-ocr` and `--ocr-lang`. These options are now
unknown options: a run that gives one of them stops with exit code 2. Remove them from your scripts.

A knowledge base that an older version wrote with `--ocr` can have OCR data. ask-marcel-office-sync does not read
this data and does not delete it:

- The folder `kb/_meta/ocr` holds the text that OCR read. You can delete it.
- A note can have OCR text below a picture, and a markdown companion can have a line `ocr: ...`. The
  text and the line stay until ask-marcel-office-sync writes that note again, for example when its source changes.
- A state file that an older version wrote still loads. The pictures that OCR read are not fetched again.

A Word document in a library keeps its pictures in the text. ask-marcel-office-sync writes each picture to a
`<name>.media/` folder adjacent to the markdown, and the text has a link to the file. The names show
the sequence in the text: `image-01.png`, `image-02.jpeg`. A picture that the document shows more
than one time is one file.

An Excel workbook does not give the position of its pictures. Thus ask-marcel-office-sync gets the pictures of a
workbook as a different step, and writes them in the section `## Images` at the end of the markdown.
Each entry is a link to its picture. A Word document that is attached to a message
also gets the section `## Images`. The converter of an attachment cannot put the pictures in the
text. The head of a thread does not show these pictures, because the markdown of the document has a
link to each picture.

Version 0.3.0 left out the pictures of some workbooks and scanned PDFs of mails, group inbox posts and chats. The
first `update` of a later version gets them one time from the files on your disk, with no call to Microsoft 365. A run
that stops goes on from where it was. A file larger than 20 MB is left, because its pictures can use more than half a
gigabyte of memory: the report names it. To get its pictures, copy the file out of the export folder and give the
path of the copy: `ask-marcel-office-sync get "<path of the copy>"`. The result goes in `kb/Picked/Local/`.

Version 0.3.0 also left out a part of some files: the table of a CSV file with more than 50,000 cells, and the quoted
earlier mails in a mail that is a file (`.eml` or `.msg`). The first `update` of a later version repairs the files that
you have already, one time. It asks Microsoft 365 again for the CSV files and the saved mails of a library, of a mail,
of a post, of a meeting and of a chat. A mail that was in a zip, or in another saved mail, is read from the zip or the
mail on your disk, with no call. A line on the screen says how many files were repaired. A run that stops goes on in the
next one. A file that is gone at the source keeps its old note. Each saved mail (`.eml`), but not one of a meeting, is
asked for one more time, since 0.3.0 lost the text files that it carried (`.csv`, `.txt`, `.html`) and the note does not
show that. One that is written in HTML only had its raw HTML in the note. A large CSV file in a zip or in a saved mail
is on your disk in full, so its note only says it in plain words: open the file itself. The empty note of a zip in a
saved mail gets the text of the files in the zip, from your disk. A large CSV file of a meeting now comes beside its note,
as one of a mail does, and the report names it one time.

Version 0.3.0 read each CSV and HTML file as UTF-8. A file in Windows-1252 or UTF-16 has wrong letters in its note then:
`�` in place of an accent, or gaps between the letters. The same first `update` asks for these files again, one time,
wherever they came from, and also for a text or an XML file of a library that version 0.3.0 could not read. A text or an
XML file of a meeting that 0.3.0 could not read is not asked for again: open it in the meeting. A note that has such
signs after that too is not asked for again.

These repairs write a note again although nothing changed at the source. Version 0.3.0 did not keep what it had written
last, so ask-marcel-office-sync cannot be sure that a note is still as it was. So each old note that a repair writes over
is first copied to `_archive/`, under the day of the run, also when you wrote nothing into it. This is for all of them:
large tables, quoted mails, saved mails, wrong letters, refused texts, a wrong day of a Planner task, and a Planner card
that shows a person by an id. It does not matter where your words are: in the text, in the head of the note, in its title
or inside a tag of a web page. Lines that you added below the end of the text also go to the end of the new note, when
they cannot be taken for a line of the file. They do not stay there for good: the next time that the note is written, for
example because its source changed, they are gone from the note. The copy stays in `_archive/` until a prune deletes that
day of the archive. All other words are only in the copy: take them from there. The report and the screen say how many
notes were copied, and where. The old note of a chat day always goes to `_archive/` when the day changes, as before.

When a repair does not get through on one day, because Microsoft or the disk refuses something or the run is stopped,
its later tries keep your words in the same way.

A run that is stopped, or whose record the disk refuses, can leave a note that no record names. When you write into such
a note, the next run copies it to `_archive/` before it writes it over, in every source.

An ordinary `update` keeps your words too. When something changes at Microsoft 365, ask-marcel-office-sync writes the
note again with the new text. If you wrote in the old note, a copy of it first goes to `_archive/`, under the day of the
run. This holds for every note and for the pages that ask-marcel-office-sync draws, such as `_index.md` and `_board.md`.
The new note does not have your words: take them from the copy, or keep your remarks in a file of your own. The report
and the screen say how many notes were copied, and where.

To see that you wrote in a note, ask-marcel-office-sync keeps a short code of the last text of each note in
`.note-texts.json`, in the folder of each source, in `Picked/`, and in `kb/` for the overall report. When this file
does not know a note, or cannot be read, the note is copied before it is written again. So the first changes after an
update from version 0.3.0 make more copies than later ones. A note can also get a second copy when one run writes it two
times, for example a file of a mail that you fetch again with `get`: ask-marcel-office-sync makes a copy when in doubt.
In rare cases such a copy holds only a text of ask-marcel-office-sync itself, and no words of yours.

The files that are not notes are kept in the same way: a Word file, a workbook, a CSV, a PDF, a zip or a picture that
came from Microsoft 365. When you changed one in the copy and ask-marcel-office-sync writes it again, a copy of your file
first goes to `_archive/`, byte for byte. `.note-texts.json` holds a short code of each of these files too. The report and
the screen count them apart from the notes. When the disk refuses the copy, your file stays, and so does its note: the
report names it, and the next run tries it again. A new version of a file in a library still sends the whole old file to
`_archive/`, one time. Your files in Microsoft 365 are never touched.

These copies need room on the disk. After an update from version 0.3.0, no code of a file is known yet. A file gets a copy
then only when other bytes come for it. Microsoft can make the PDF of a presentation with other bytes each time, so such a
PDF can get one copy, also when nobody changed it.

Four things are not covered:

- The tables that ask-marcel-office-sync makes itself, such as `_agenda.jsonl`, get no copy.
- The `_sync-report.md` of a source only grows, so it gets no copy.
- A save of yours can be lost when it comes between the last look of ask-marcel-office-sync at that note and its write.
  This took a few thousandths of a second for one note in our test, and up to three hundredths when a copy was made.
  A slow disk needs longer. On Windows, a note that another program holds open can make it almost one second more.
  Version 0.3.0 has the same moment, only without the time for the copy.
- A prune deletes a note with your words in it (see Prune old notes).

Do not change the values in the head of a note. In the posts of a Teams channel, a word that you write behind `team_id:`
makes ask-marcel-office-sync take the channel for one of another team. Microsoft knows no such team, so `update` ends with
exit code 3, most often on two days, and names the team. New posts still come, and your word is in `_archive/`.

When the disk does not let ask-marcel-office-sync read the old note, or save the copy of it, the note stays as it is. An
example is a note that is open in another program, or a full disk. The report names it, and the next run tries it again.
A note that cannot be read stays in an ordinary `update` too. When a copy is already in `_archive/` from an earlier day,
no second one is made, except when a prune deletes that one now or still has to: then a new copy comes first. The copy
keeps the day on which it was made, so a prune can delete it sooner after the note is written: fetch your words soon, or
keep a longer time. A prune counts its days from the day on which the run started.

ask-marcel-office-sync gets the pictures of a Word document and of an Excel workbook only. ask-marcel-office-sync keeps a PDF
adjacent to its markdown, and it makes a PDF from a deck. Thus the pictures of a PDF and of a deck are
on the disk in a file that you can open.

The source does not accept the file types of Office 97-2003: `doc`, `xls` and `ppt`. A plain-text
file has no pictures.

A document carries more than the text it shows. Every conversion, in SharePoint, on the attachments
of mails and group posts, and in a zip or a saved mail, also asks for the side channel the rendered body hides: comments and threaded
replies, tracked insertions and deletions, hidden text, external hyperlinks, and a flag for embedded
macros. It arrives as a metadata section under the document's text. Office formats (and their
macro-enabled and template variants) and OpenDocument carry one; on every other kind of file there
is nothing to add and the request changes nothing.

### Who can open a site

Each SharePoint site gets one `_members.md` beside its libraries. The data comes from
`list-sharepoint-site-members`. The page gives:

- The Microsoft 365 group of the site, and the owners and members of that group.
- The SharePoint groups on the document library, with their roles.
- The sharing links on the document library, with their roles.

```markdown
# Who can open Espace Contoso

## Owners

- [Jane Doe](<../../People/Jane Doe.md>) (jane@example.com)

## Members

- Jane Doe (jane@example.com)
- Sam Lee, guest

## SharePoint groups

- Contoso Team Visitors: read
```

Graph does not list the persons in a SharePoint group. Thus the group members are the minimum set
of persons who can open the site. Graph shows a caller who is not a site owner only the grants that
apply to that caller. A file with unique permissions is not in this page.

If the People sync wrote a page for a person, the name links to that page. The links come from
the last People sync, and stay when no later run refreshes the directory. A person without a page at that
time gets a link after the next People sync.

Loop workspaces and OneDrives do not get this page, because they have no Microsoft 365 group. If
Graph does not give the data, the run keeps the old page and continues. If the answer does not
change, the run does not write the page again. If the site gives an empty answer, the run moves
the old page to `_archive/`.

### Time limit of a conversion

ask-marcel-office-sync converts each file in a child process of its own. One file cannot stop the run: a workbook
of millions of cells can take many minutes and a lot of memory to read. When a conversion takes
longer than `--convert-timeout` (default 120 seconds), ask-marcel-office-sync stops the child process. The file then
fails with the reason `the conversion took longer than 120 s and was stopped`, and the other files
continue. When the child process stops on its own, for example because it has no more memory, the
reason gives the exit code and the last line of the error.

This failure is the same as other failures. ask-marcel-office-sync tries the file again on the next run, three runs
in all (see What did not make it in). If a file always needs more time, set a longer limit for one
run:

```bash
ask-marcel-office-sync update --convert-timeout 900
```

The limit applies to the conversion only. The download of a file has its own limit of 5 minutes.
Loop pages, Whiteboard files, and the PDF of a deck come from Microsoft Graph, not from a child
process, so the limit does not apply to them.

### What did not make it in

Anything left behind is named in `_sync-report.md` beside the source it came from, newest run
first: files of a kind this tool does not read, files above the size cap, files locked with a
password, the stubs Office leaves beside an open document, files that could not be read, and files
moved aside because the source no longer has them.

When a source stops part way, for example because the disk is full, `kb/_sync-report.md` also names what
that source could not get before it stopped.

An item that failed (a read, a conversion or a write) is tried again on the next run, three runs
in all. This applies to each source, except to the messages of a chat and to a mail conversation that is not
filed yet, which each run asks for again.
The people directory is an exception too: no update asks for it by itself, so its report tells you to run
`ask-marcel-office-sync --people` again.
After the third run, the report of the source names the item one time, in a list of its own. Then
ask-marcel-office-sync tries the item again when it changes at the source, and one time a day when it can still
arrive. If the try of a day fails, the report of the source names the item again. The report of the whole
run names each item that ask-marcel-office-sync gave up on, on each run.

- A document, or a file of a mail or of a group inbox thread, is tried one time a day when the cause
  can pass: Microsoft 365 was busy or did not answer, the sign-in was not valid, or the disk refused the
  write. A file that ask-marcel-office-sync cannot convert is not tried again until it changes. A damaged Word or
  PowerPoint file is different: for it, the program that converts files gives the same answer as when Microsoft
  365 does not answer. Thus ask-marcel-office-sync tries such a file one time a day.
- Each other item is tried one time a day, whatever the cause. An event that is not in the calendar any more, or
  that is before the kept day, is not tried again.
- The try of a day is one question for each item, with no wait. When Microsoft 365 is busy or does not answer for
  three such items of one source in a row, the run stops these tries for that source. Each document library of a
  site counts for itself. A damaged file does not count here. The next run goes on with the items that wait longest.
- An item that version 0.3.0 gave up is tried again by the first run of a later version, and then one time a
  day. For a document, this is only so when Microsoft 365 was busy or did not answer, the sign-in was not valid,
  or the disk refused the write. Another document waits until it changes. A file of a mail or of a group inbox
  thread is found by its card, which holds the reason. A mail or a post whose list of files, or whose list of
  links, was refused has no card. The first run finds it only when the `problems.jsonl` of that day is still in
  `_runs/`. Else its files come when the thread gets a new message. To get a mail with its files before that,
  use `ask-marcel-office-sync get` with the address of the mail in Outlook on the web.
- Version 0.3.0 read only the first page of the list of files of a mail, a group inbox post or an event. The first run
  of a later version repairs this one time. It reads again each thread that has a mail or a post with 10 files or more,
  with the pictures inside its texts. 10 is the smallest default page that Microsoft documents for mail. The page size
  of these lists is not documented. For an event, it reads the list again when the copy holds at least one file of the
  event, and it reads the files only when one is missing. A picture or a `.zip` that is not in the copy is not missing,
  because an event never keeps one. While Microsoft 365 is busy, one line of the report says how many lists of events
  are not read yet, and the next run asks for these alone. A list that is refused for another reason is named, and
  asked for one time a day. Three cases cannot be known from the copy: a list that was cut before the
  tenth file, a mail whose list held a file that version 0.3.0 left out because its name is a machine id, and an event
  whose first page held only pictures and archives. Their files come when the thread or the
  event changes.

The report names a file of a mail or of a group inbox thread one time when ask-marcel-office-sync gives up on it.

A line of the report gives the cause that Microsoft 365 or ask-marcel-office-sync gave, for example
`invalidRequest`. ask-marcel-office-sync tries each failed item again, so the line does not say that an error is
permanent.

A linked file that you do not have access to is not a failure. Microsoft 365 refuses it with
`accessDenied` (status 403), and your browser shows "You need access". This applies to a file
linked from a mail, from a group inbox thread or from a chat. The report names the file in the
list of files that ask-marcel-office-sync left in place, with the reason `no access`. The note or the card gives
the same reason.

ask-marcel-office-sync does not try such a file again, and the run does not end with exit code 3 for this cause.
To get the file, ask its owner for access. ask-marcel-office-sync reads the file again when the thread
or the day of the chat changes.

In one run, ask-marcel-office-sync tries a call again after a server error or a throttle of Microsoft 365, with a
wait between the tries. A source goes on as long as good answers come between the waits, for hours if it must.
It stops after ten minutes with no good answer (twenty when you can sign in at the computer), or at the third
time that Microsoft 365 asks for a wait of more than five minutes. When a source got no answer at all, the
sources after it stop after two minutes, until Microsoft 365 answers again. With `ASKMARCEL_BINARY_TIMEOUT_MS`
above nine minutes, a source stops one minute after that time and not after ten. The run names it as failed and
goes on with the next source. What is saved stays, and the next run goes on from there. The library cannot read the answer that Microsoft 365 gives for some files,
for example a `.json` file. For such a file, ask-marcel-office-sync does not wait and does not try again in the run.
The cause starts with `the library cannot read this file`. The next run tries the file again.

ask-marcel-office-sync reads some things on each run, for example a profile or a section of a notebook. After three
failed runs, such a thing is still read, but it is not named as a failure again.

If ask-marcel-office-sync cannot read the pictures, the slide render or the scanned pages of a document, it writes
the document without them. The report names the document in the list of failures, and the next run
converts it again, three runs in all. When an edit makes a document too large, or locks it with a
password and it is not a PDF, ask-marcel-office-sync does not convert it. Its line in the report then gives the folder in `_archive/`
that holds its earlier version.

A password is
the one refusal that never becomes readable by trying again, so such a file is left out the way an
unsupported type is, rather than queued afresh on every run. A PDF is kept all the same: of a library, attached to
a mail or to a group inbox post, or linked in a message. Its note says that a password protects it. A `~$Budget.xlsx` sitting beside
`Budget.xlsx` is the same case decided earlier: Office writes it while the workbook is open and it
holds the editor's name rather than the document, so it is named for what it is instead of reaching
the converter, failing as a malformed workbook, and coming back on every run. A run that converted everything writes nothing there, so a nightly sync does not bury
the runs that did leave something behind.

`kb/_sync-report.md`, one level up, holds the same thing for the run as a whole, so twenty sources
do not mean twenty files to open. ask-marcel-office-sync writes it again only when its content changes, the time
aside, so its time is the time of the last run that changed it. It always covers every source: the ones the run touched get their counts and their lists, and every other
source already in `kb/` is named with the date it last ran, so a source that was not rechecked is
never mistaken for one with nothing wrong. A group inbox is named as one, `Northwind Projects 2026
(group inbox)`, because the site of the same name is a separate source with its own section, and
two identical headings would leave a reader guessing which held the documents. A run that left something behind ends with a line on the
terminal saying so and naming the file. Its history is the per-source files; this one is the current
view. A dry run writes neither.

### What a mailbox sync writes

```
kb/
  Mailbox/
    .sync-state.json                what every conversation produced
    _sync-report.md                 what did not make it in, and why
    _index.md                       every thread, the newest message first
    _inline/                        pictures pasted into messages, stored once for the mailbox
                                    and named by content, since one signature logo rides on
                                    every message its sender ever wrote
    threads/2026-05-12-ca0df2c95a-contrat-contoso/    the day it began, its id, what it is about
      contrat-contoso.md                             the whole conversation, oldest message first
      _attachments/Contrat.docx                      a file a message carried, under its own name
      _attachments/Contrat.docx.md                   its card: who sent it, when, and its text
      _linked/Rapport.docx                           a SharePoint file a message pointed at
      _linked/Rapport.docx.md                        its card: the address, the version, its text
    _meta/threads.jsonl                              one line per thread, for querying
    _meta/messages.jsonl                             one line per message, for search
    _meta/attachments.jsonl                          one line per stored file, by content address
    _meta/links.jsonl                                one line per document pointed at
```

The `_index.md` file of the mailbox lists each thread, with the thread that has the newest message at
the top. Each line shows the day of that message, the subject as a link, and the sender of that
message. In `_meta/threads.jsonl`, `first_message` and `last_message` give the time of the first
message and of the last message of each thread.

Each message in a thread note starts with a heading, one line of data and one line of ids:

```
## 2026-05-12 11:31 — Jane Doe to Valerie FAIRBANKS; cc Li Wei

from jane@contoso.com · to valerie@contoso.com · cc li.wei@northwind.example · folder Inbox · unread · flag open · importance high · categories Blue category

message_id `AAMkAGI2...` · internet_message_id `<AM0PR04MB6f21@contoso.com>` · web_link `https://outlook.office365.com/owa/?ItemID=...`
```

The heading gives the time in the zone of the knowledge base, the sender, the names in To and the
names in Cc. A message with no name in To and in Cc gets `to (no visible recipients)`, for example a
notice sent with Bcc. A post in a group inbox has no To and no Cc. Thus its heading gives only the
sender.

The line of data gives the addresses, the folder of the message, the flag (`open` or `complete`),
the importance and the categories. It has only the parts that have a value, and it shows the
importance only when it is high or low. For a draft, the line has `not sent` after the folder. For
a message that you did not read, the line has `unread` after the folder. A message that you read has
no word for its read state.
ask-marcel-office-sync does not know the name of a subfolder of Outbox. Thus a message in such a subfolder has no
folder in its line.

The line of ids gives the Graph id of the message (`message_id`), its RFC `Message-ID`
(`internet_message_id`) and the address that opens it in Outlook on the web (`web_link`). The
`Message-ID` does not change when the message moves to a different folder. The Graph id changes. A
post in a group inbox has no line of ids.

#### The quoted part of a message

ask-marcel-office-sync keeps the quoted part of each message: the reply chain or the forwarded mail below the text
of the sender. The section of the message gives the text of the sender first. Then it gives this
line, alone on its line, and then the quoted part:

```
<!-- ask-marcel-office-sync:quoted-part -->
```

The marker line is an HTML comment, so a Markdown viewer does not show it. A message with no quoted
part has no marker line, and its section is the same as before this change.

The quoted part has no blank lines at its start and at its end. Each line of the quoted part that
starts with `#` gets `> ` (a `>` and one space) at its start. Thus no line of the quoted part looks
like the `## ` heading of a message. ask-marcel-office-sync does not change the other lines of the quoted part. Thus
the quoted part keeps its `**From:**` and `**Sent:**` lines, and its Outlook links.

A forward with no text of its own gives its heading and its line of data, then the marker line, then
the forwarded mail. A picture in the quoted part is shown in the same way as a picture in the text of
the sender. The files of the message, and a picture that the text does not show, come after the text
of the sender, before the marker line. ask-marcel-office-sync follows only the SharePoint links in the text of the
sender. A link that is only in the quoted part gives no file in `_linked/`.

A quoted part can hold the text of an earlier message of the same thread. Thus a note can give the
same text two times. A post in a group inbox has the same form.

`_meta/messages.jsonl` has one line for each message of each thread, in the sequence of the time of
the messages. Each run writes the file again from the state. The fields are:

| Field | Value |
|---|---|
| `date`, `time` | The day and the time (`HH:MM`) of the message, in the zone of the knowledge base. |
| `utc` | The time of the message in UTC, as Graph gives it. |
| `direction` | `draft` for a draft. `sent` when the sender address is the mail address or the sign-in name of your mailbox. Else `received`. |
| `from`, `from_email` | The name and the address of the sender. |
| `to`, `to_emails`, `cc`, `cc_emails` | The names and the addresses in To and in Cc. |
| `subject` | The subject of the message. |
| `folder` | The name of the folder of the message. It is empty when ask-marcel-office-sync does not know the folder. |
| `folder_role` | `deleted` for a message in Deleted Items or in a folder inside it, `junk` for the same with Junk Email, else empty. It does not depend on the language of the mailbox. ask-marcel-office-sync learns which folder is Deleted Items from a message directly in it. Until a sync finds one there, for example while Deleted Items is empty or holds only folders, no line has the field. The same holds when Junk Email could not be read and no earlier sync gave the roles. Thus a line with no `folder_role` field does not say if the message is deleted: use `folder`. While Junk Email never had a message directly in it, the messages in its folders have an empty role. |
| `flag` | `open`, `complete`, or empty for no flag. |
| `categories`, `importance` | The categories of the message, and `low`, `normal` or `high`. |
| `attachments`, `linked_files` | The names of the files that the message carried, and of the SharePoint files that it links to. |
| `preview` | The first words of the message, on one line. |
| `note` | The path of the thread note from `kb/`. |
| `position` | The place of the message in its thread, for example `2/5`. |
| `thread_id`, `message_id`, `internet_message_id` | The thread id, the Graph id and the RFC `Message-ID`. |
| `is_read` | `true` when you read the message, `false` when you did not. `null` when ask-marcel-office-sync does not know yet: see below. |
| `web_link` | The address that opens the message in Outlook on the web. Empty when ask-marcel-office-sync does not know it yet. |
| `quoted_words` | The last field. The number of words in the quoted part of the message, without the `> ` marks. `0` when the message has no quoted part. A line with no `quoted_words` field is a line that ask-marcel-office-sync cannot give a number for yet: see below. |

ask-marcel-office-sync wrote the threads of an earlier version with no read state and no `web_link`. A message of
such a thread has `is_read: null` and an empty `web_link` until ask-marcel-office-sync writes its thread again.
A message that ask-marcel-office-sync did not read again since the quoted part was kept has no `quoted_words` field.
ask-marcel-office-sync never writes `0` for such a message.

For example, this PowerShell command shows the mail that you received on the day before today:

```powershell
Get-Content kb/Mailbox/_meta/messages.jsonl -Encoding UTF8 | ConvertFrom-Json |
  Where-Object { $_.date -eq (Get-Date).AddDays(-1).ToString('yyyy-MM-dd') -and $_.direction -eq 'received' } |
  Format-Table time, from, subject, folder
```

ask-marcel-office-sync writes a thread again when the thread gets a new message. It also writes a thread again when
a message of the thread gets a new flag, category, importance or folder, when you read a message or
mark it as unread, and when you change the text of a draft. When a folder gets a new name, ask-marcel-office-sync
writes again each thread with a message in that folder. When you only open a message that you read
before, ask-marcel-office-sync does not write its thread again.

The first run after the upgrade to the version that keeps the quoted part writes each thread note
again one time. This also applies to a thread with no new message. This write adds the quoted part
of each message. The run gives no row in the change file for this, because no message changed. The
key of each message in `messages.jsonl` stays the same, and each line gets `quoted_words`. The time
of each note file changes. A thread that ran out of tries stays as it is. For each thread, the run
reads its messages (1 call to Microsoft 365). For each message, it reads the body (1 call), and the
list of files when the message carries a file or a picture (1 call). Thus the run makes at most 2
calls for each message and 1 for each thread. ask-marcel-office-sync does not convert again a file that the thread
already holds.

ask-marcel-office-sync does not read Outbox for changes. Thus a new flag on a message in that folder does not
write its thread again.

When a message is deleted, or moved out of a folder that ask-marcel-office-sync reads, the next run writes its
thread again. A message that you move to Deleted Items stays in the note, and its line names Deleted
Items. A message that the mailbox no longer holds goes out of the note. When you delete a message
from Deleted Items, the next run writes its thread again without it.

When ask-marcel-office-sync writes a thread again, each file that the thread no longer holds goes to
`kb/_archive/<day of the run>/`, at the path that it had in `kb/`. An example is the attachment of a
deleted message. The report names each file with `no longer in the thread`. When the mailbox holds
no message of a thread, the note and all the files of the thread go to `_archive/` together. The
report names the note with `no message left at the source`.

When ask-marcel-office-sync cannot read a file that a thread holds, it keeps that file and its card as they are.
This also applies to all the files of a message when ask-marcel-office-sync cannot read the list of its files. The
report names the failure, and the next run writes the thread again. ask-marcel-office-sync moves the other files
that the thread no longer holds as usual.

ask-marcel-office-sync can fail to move a file, for example a file that is open on Windows. Such a file stays in the
thread, and the next write of the thread tries again. When the note of a thread with no message
cannot move, ask-marcel-office-sync keeps the thread. It tries again on the next run, three times in all. When the
note moves but a different file of the thread does not move, ask-marcel-office-sync writes the path of that file in
`kb/.sync-aside.json`. At the start of each run, ask-marcel-office-sync tries again to move that file.

Each file in a thread keeps the name that it got first, also a file with only a card, and also a
linked document. A new file does not get the name of a file that the thread holds. This rule also
applies after a message before it goes, and after a message moves to another folder. The note also
keeps its first name. When the state file is missing, ask-marcel-office-sync finds the folder of each thread by the
id in the name of the folder.

### What a To Do sync writes

One markdown file per task. ask-marcel-office-sync files each task under the day that it is due, or under `undated/`
if it has no due day:

```yaml
---
source: To Do - Tasks
list: Tasks
status: completed
importance: high
due: "2026-09-12"
completed: "2026-09-08"
created: "2026-08-01T09:00:00Z"
last_modified: "2026-09-08T16:20:11Z"
categories:
  - Work
task_id: AAMkAGI...
list_id: AAMkAGI...
synced_at: "2026-09-09T14:00:00Z"
---

# Book the venue

Ask for the September rate.

## Steps

- [x] Shortlist three
- [ ] Call them

## Links

- [Contract draft](https://tenant.sharepoint.com/sites/X/Contract.docx)
```

The `due` and `completed` days are the same days that To Do shows, also when the knowledge base keeps
another zone than yours, for example the UTC of a server. Microsoft 365 gives such a day as the
midnight that starts it, and ask-marcel-office-sync finds the day from that midnight. The next update of a
knowledge base that holds a wrong day corrects the note and moves it to the folder of its day.

There is one limit. In a zone 13 or 14 hours before UTC, for example `Pacific/Auckland` in summer,
the knowledge base must keep that zone.

`task_id` is the Graph id of the task, and `list_id` is the Graph id of its list.

Completed tasks land alongside the open ones, each marked with its status and the day it was
finished. A knowledge base is for remembering what was decided, and most of that is in work already
done; a sync that kept only the open tasks would delete a task from `kb/` at the moment it stopped
being a plan and became a fact.

When you flag a mail, To Do keeps the text of the mail as the notes of the task. ask-marcel-office-sync removes the
Outlook wrapper from each link in the notes, as it does in mail (see What a mailbox sync writes).

An ordinary task says nothing about its importance, so the word only appears where it means
something. A task with no notes, no steps and nothing linked carries none of those headings rather
than empty ones.

An edit that keeps the due day writes the task at the same path. Before the write, ask-marcel-office-sync moves the
earlier version to `_archive/<day of the run>/`. A new due day moves the task to the folder of that
day, and the earlier version goes to `_archive/` too. A task that you delete in To Do goes to
`_archive/`, and the `_sync-report.md` of the list names it.

The `_index.md` file of each list shows the tasks in three groups:

1. The open tasks by due day, with the nearest day first.
2. The open tasks with no due day.
3. The completed tasks, with the latest at the top.

Each line shows the day, the title as a link, and the status of an open task.

After `--todo-lists all`, or after `all` in the picker, each `update` lists To Do again:

- A list that you made since the last run is synced.
- A list that you deleted puts its notes under `_archive/`.
- A list with a new name keeps its folder in `kb/`.
- A second list with the name of another one gets a folder of its own.

The choice is `"todoLists": "all"` in `kb/.sync-settings.json`. Remove that line to stay with the lists
that `kb/` holds. For a knowledge base made before this version, give the option one time:

```bash
ask-marcel-office-sync update --todo-lists all
```

The other `all` options, for example `--teams all`, take what exists at that run. A later `update` does
not add a new team, group, site, notebook or plan: run the option again. `--chats all` does follow new chats.

Each list is read whole every run. To Do does have a delta endpoint, but it answers with a task's
own fields and leaves out its steps and its linked resources, which are navigation properties and
have to be expanded; one paged read that expands both costs less than a delta plus a fetch per
changed task, and it is also what makes a deleted task visible, by its absence, on every run rather
than on the single run a delta reports its removal.

### What a calendar sync writes

One file per event as the calendar holds it: a single meeting, a recurring series as one file
carrying its rule in words, an exception to a series as its own file. Expanded occurrences would be
fifty-two identical files for a weekly meeting.

The note of an exception shows its series below its title, with a link: `Part of the series
[Monthly review](<../2026-01-05/Monthly review.md>).` The note of a series shows its exceptions below
`## Exceptions`, each with a link. When a series gets a new exception, or an exception of it goes,
ask-marcel-office-sync writes the series note again in the same run. A link shows an event with no subject as
`event <id>`, as the title of its note does. ask-marcel-office-sync does not write again the note of an exception
that starts before the date from How far back. Such a note can keep a link to a note of the series
that moved to `_archive/`.

```yaml
---
source: https://outlook.office365.com/owa/?itemid=...
subject: Offsite planning
start: "2026-09-12 15:00"
end: "2026-09-12 16:30"
timezone: Asia/Shanghai
organizer: Valerie
attendees:
  - Jane Doe (accepted)
  - Dana Farrow (optional, no answer)
location: Rotterdam, Room 3
online_meeting: https://teams.microsoft.com/l/meetup-join/...
recurrence: every week on Monday, from 2026-01-05 until 2026-12-31
my_response: accepted
event_id: AAMkAGI...
series_id: AAMkAGI...
synced_at: "2026-09-12T14:00:00Z"
---

# Offsite planning

Agenda: ...

## Attachments

- [Venues.xlsx](<Offsite planning.attachments/Venues.xlsx.md>)
```

`event_id` is the Graph id of the event. `series_id` is the Graph id of the series master: the
event itself for a series, the master of an exception, and no line for an event of no series.

Times are in the zone of the knowledge base, and the `timezone:` line names that zone (see Time
zone). An all-day event shows days, not times. The body is the invitation's text with the markup gone.

In calendar notes and mail threads, ask-marcel-office-sync removes the block that Teams, Zoom and Google Meet put in
an invitation. This block contains the meeting link, the `Meeting ID`, the passcode, the dial-in
numbers and the help links. Graph gives the meeting link of a Teams or Skype meeting, and the
calendar note keeps that link in `online_meeting:`. One line `Online meeting: <link>` replaces each
block with a different link, and each block in a mail thread.

ask-marcel-office-sync removes only the blocks that it knows. A Teams or Meet block has the same line of `_` or of
`-::~:~::` at its start and at its end. This line has 40 characters or more. The block contains a
meeting link or a line that starts with `Meeting ID:` or `Conference ID:`. A Zoom block starts at
`Join Zoom Meeting`. It stops at the line `Find your local number`, or at the end of the SIP, H.323
and Skype parts after that line.

ask-marcel-office-sync looks for the end of a block in the 200 lines after its start. If the line
`Online meeting: <link>` must replace a block, and ask-marcel-office-sync finds no meeting link in the block, the
block stays. A passcode that is not in such a block stays.

In the body, the text of each link stays on one line, and a link with no text shows its address.
ask-marcel-office-sync removes the Outlook wrapper from each link, as it does in mail. A picture in the invitation
with a `cid:` reference shows as `\[inline image: <name>\]`, not as a link that goes to no file. A
character reference that HTML cannot show, for example `&#x110000;`, shows as the replacement
character (U+FFFD).

The calendar delta reports what changed and no more, so each event it names is fetched in full. A
reply, a reschedule or a new attendee moves the event's `lastModifiedDateTime`, the delta reports
it, and it is written again, refiled under its new day if the start moved, the old copy going to
`_archive/`. A deleted event goes to `_archive/` too and is named in the report; a cancelled one
stays, marked `cancelled: true`, since a cancelled meeting is still a fact.

When the calendar is read whole and an event of the copy is not in it, ask-marcel-office-sync asks for that event by its id.
If Microsoft 365 does not have it, the event goes to `_archive/`. With any other answer the note stays. An
event before the kept day is not compared.

What an invitation carries lands beside the event as markdown. A Word document, a workbook and a CSV file
that is too large for its note also stay as they came, beside their note, which names them under
`original:`. This is for new events and for events that change. Every other kind is markdown alone, so there
is no PDF the way a mail attachment has. A picture and a `.zip` on an invitation give no text of their own:
each is left out and named in the report as such.
ask-marcel-office-sync also reads an invitation (`.ics`) that an event carried, as it does for a mail. The file
shows the subject, the time, the location, the organizer, the attendees and the other fields of a mailed invitation.
The first run walks the whole calendar and writes the events starting on or after the kept day, and
every recurring series whatever day it began (see How far back). The cursor moves only once every
event the delta reported has landed.

#### The agenda

At each calendar run, ask-marcel-office-sync writes `Calendar/_agenda.jsonl` again. The file has one JSON line for
each occurrence from 7 days before the start of the run to 14 days after it. Each occurrence of a
series has a line of its own. The lines are in the order of their start.

```json
{"event_id":"AAMkAGI...","series_id":"AAMkAGI...","start":"2026-09-14T09:00:00Z","end":"2026-09-14T10:00:00Z","subject":"Weekly sync","my_response":"accepted","cancelled":false,"note":"Calendar/2026-09-07/Weekly sync.md","sensitivity":"normal","show_as":"busy"}
```

- `event_id` is the Graph id of the occurrence. `series_id` is the Graph id of the series master,
  or `null` for an event of no series.
- `start` and `end` are UTC.
- `note` is the note of the event, or of its series for an occurrence, relative to `kb/`. It is
  `null` when `kb/` has no note for it, for example an event before the date from How far back.
- `sensitivity` is the Graph `sensitivity` of the occurrence: `normal`, `personal`, `private` or
  `confidential`. `show_as` is the Graph `showAs`: `free`, `tentative`, `busy`, `oof`,
  `workingElsewhere` or `unknown`. ask-marcel-office-sync writes the text that Graph gives. If Graph gives no value,
  the field is `null`.
- `sensitivity` and `show_as` are the last fields of the line. An agenda from an earlier version of
  ask-marcel-office-sync does not have them. The next calendar run writes the full file again, with the two fields.
- A change of `sensitivity` or of `show_as` gives no change row.
- An occurrence that changed or that was cancelled since the last agenda gives a change row (see What
  changed in each run).
- If ask-marcel-office-sync cannot read the occurrences, it keeps the earlier file, and the `_sync-report.md` of the
  calendar names `_agenda.jsonl` as failed. A dry run writes no agenda.

If ask-marcel-office-sync cannot convert or write an attachment that is not a picture, the report shows the
attachment as failed. While the event keeps its day and its subject, ask-marcel-office-sync keeps the last file of
that attachment and the link to it. If the day or the subject changes, that file goes to
`_archive/`. The next runs write the event again, for a maximum of three runs. If ask-marcel-office-sync cannot get
the list of attachments, it keeps all the attachment files of the event.

### What a people sync writes

One page per colleague, and one org chart:

```yaml
---
source: Microsoft 365 directory
name: Jane Doe
user_id: 7c1e...
title: Head of Operations
department: Operations
manager: Dana Farrow
email: jane@example.com
phones:
  - "+31 6 1234 5678"
office: Rotterdam
teams:
  - Leadership
  - NORTHWIND EMPLOYEES
synced_at: "2026-09-11T14:00:00Z"
---

# Jane Doe

Head of Operations, Operations. Reports to [Dana Farrow](<Dana Farrow.md>).

## Reports

- [Ann Lee](<Ann Lee.md>)
```

`user_id` is the Graph id of the person. The first run of the directory after an upgrade adds it to
the pages on disk and writes no page again for this.

There is no directory listing in the library (`/users` is not exposed), so the people are found
through the Teams you belong to: the roster of every one of them, joined by user id, is the
directory. With an all-employees Team that is everyone; without one it is everyone you work with.
Each person then costs one call, `get-user` with the manager expanded into it. Guests and disabled
accounts are read and left out, and count as nobody's report.

**No update refreshes the directory by itself.** Graph offers no delta on people the library exposes, so
every People sync reads every profile again: in a company of 10,000 persons, 10,000 calls. Thus
ask-marcel-office-sync takes the directory only when you name it: `--people`, `p` at the picker, or
`update --only people`. `update --people` refreshes it with the other sources. If `kb/` holds no directory yet, or `--only`
or `--skip` leaves it out, that update says so in one line and goes on with the rest. A plain `update`, `u` and `all` leave it out. The pages on disk stay as they are, with
the links to them: nothing goes to `_archive/`, and a page shows the person as of its `synced_at`. The first
update that leaves out a directory in `kb/` says this one time, and keeps `peopleUpdate` in
`kb/.sync-settings.json`. `kb/_sync-report.md` names People under `Not rechecked by this run`, with the date
of its last run.

What makes a People sync an update rather than a rewrite is a fingerprint per person in the state file, over the
profile, the Teams and the reports: an unchanged person costs a call and no write, a changed title
or manager rewrites that one page, a newcomer is written, and someone whose account is disabled or
who has left every Team is moved to `_archive/<day of the run>/People/` and named in the report. The org chart is
drawn again whenever any page was, and by the next run when a run was stopped before it drew it.

The fingerprint also includes the names of the reports. It also records if the manager is in the
directory. When a report gets a new name, ask-marcel-office-sync writes the page of the manager again, with the new
name and link. When the manager of a person goes out of the directory, ask-marcel-office-sync writes the page of
that person again. That page shows the name of the manager as text.

If the profile of a person does not read in a run, ask-marcel-office-sync keeps the page of that person and the
links to it. When that profile reads again, ask-marcel-office-sync draws the org chart again.

If the Team rosters have no person, but the state has records of persons, ask-marcel-office-sync stops the People
source with an error. It moves no page to `_archive/`. A missing permission in Microsoft 365 can
cause this result.

Make sure that the account can read its Teams.

### What a OneNote sync writes

One file per page, under the notebook's own structure rather than under a day, since a page is a
place and not a moment:

```yaml
---
source: https://tenant.sharepoint.com/sites/lead/SiteAssets/Notebook#Kick-off
notebook: Northwind Leadership Notebook
section: Meetings
group: "2026"
title: Kick-off
page_id: 1-39f...
section_id: 1-4b7...
notebook_id: 1-a12...
created: "2026-08-01T09:00:00Z"
last_modified: "2026-09-01T10:00:00Z"
synced_at: "2026-09-12T14:00:00Z"
---

# Kick-off

Agenda ...
```

`page_id`, `section_id` and `notebook_id` are the Graph ids of the page, of its section and of its
notebook. The id of the page stays the same when the page gets a new title or moves to a different
section. The first run of a notebook after an upgrade adds the ids to the notes on disk with no
read of the pages.

The pictures of a page in **your own** notebooks are in the note, inside its text. When Microsoft 365
does not give one, the note keeps its address and says under the title "Not all pictures of this page
are in this note", with the number of pictures and why. A page with a picture that was refused is named as
failed, and the next runs ask for it again: three tries, then one time a day until it arrives. After three days
on which the answer was "no access" or "not found", or if the reason is not known, only a change of the page
starts new tries. A note is not replaced by a reading of the same page that has fewer pictures. A picture larger than 2 MB, or of a kind that is
not kept, is no failure.

The pictures of a page in a notebook of a **site** are never fetched. The note has a link in place of each
picture, and you see the picture in OneNote.

The notebooks offered are your own and those of every site the picker knows, one call per site
made side by side; a site that refuses OneNote reads (a tenant past OneNote's item limit answers
every read with a refusal) costs its own notebooks and not the listing. Two notebooks can carry one
name, since every site's default notebook is named after the site, and the second to be synced
takes an id-suffixed folder the way two sites sharing a name do.

Pages have no delta, so every run lists every section and every page again and rewrites a page
only when its `lastModifiedDateTime` moved; a page renamed or moved between sections is written
afresh and the old copy goes to `_archive/`, and a page gone from the notebook goes there too and is
named in the report. A section whose pages cannot be listed keeps its pages on disk as they are.

When you rename a section or a section group, ask-marcel-office-sync writes each page of it again in the folder of
the new name. Then it moves the copy of the page from before the change to `_archive/`. A page that
ask-marcel-office-sync stopped after three runs stays where it is. An update also finds a notebook in an id-suffixed
folder by its id.

A page of your own notebooks renders through the library, pictures embedded. A page of a site
notebook is answered as HTML only, with no renderer in the library for it, so its text is read out
here the way a calendar event's body is, and a picture in it reads as a link to a Graph resource
that needs a sign-in to open. Both are gaps in the library rather than here.

ask-marcel-office-sync does not copy the sections inside a section group, in your own notebooks and in those of a
site. It reads only the sections that are directly in the notebook, and the report does not name the others.

### What a SharePoint lists sync writes

One file per list, the whole list as one markdown table, since a tracker is read as a table and
not one row at a time:

```yaml
---
source: https://tenant.sharepoint.com/sites/contoso/Lists/Projects
site: Espace Contoso
list: Projects
list_id: 4f1c...
site_id: tenant.sharepoint.com,8a2...
description: Every project we run
rows: 2
last_modified: "2026-09-11T10:00:00Z"
synced_at: "2026-09-12T14:00:00Z"
---

# Projects

Every project we run

| Title | Status | Owners | Sponsor |
|---|---|---|---|
| Falcon | Open | Jane Doe | #12 |
| Eagle | Done |  |  |
```

`list_id` and `site_id` are the Graph ids of the list and of its site. The id of the list stays the
same when the list gets a new name. The first run of the lists of a site after an upgrade adds the
ids to the tables on disk and writes no table again for this.

Every site in the picker is offered for its lists, under its own heading and apart from the same
site's libraries, which are the drive sync's business: a document library is a list in Graph's
eyes and is passed over here, as are the hidden lists SharePoint keeps for itself. What is taken
is the kind a person makes and fills in (a custom list, a task or issue tracker, a calendar of
events, contacts, links, announcements, a survey).

`--lists all` takes the lists of each SharePoint site that you can read: the same sites as
`--sites all`, with no Loop workspace and no OneDrive. If the lists of one site fail, ask-marcel-office-sync shows
the site, counts it as failed in the report, and continues with the next site. A sign-in that is
not valid stops the run. Each site gets its own state, so `update` syncs the lists of each site
again. A site that you get access to later is not added: run `--lists all` again to add it.

The columns are the ones a person sees on the list: the title, and whatever is neither hidden nor
read-only, so SharePoint's own bookkeeping (a colour tag, a compliance id, who edited last) stays
out. A date reads as its day, a flag as yes or no, a person or a lookup by name, a link as a link.
A column holding one person or one lookup is answered by Graph as an id alone, shown as `#12`,
since the name is not in the row; a column holding several is answered by name.

Lists have no delta, so every run reads every list again and rewrites a table only when a row's
`lastModifiedDateTime` moved, a row came or went, or the columns changed. A list renamed is written
afresh and the old table goes to `_archive/`, a list gone from the site goes there too and is named
in the report, and a list whose rows cannot be read keeps its table on disk as it was.
ask-marcel-office-sync also writes a list again when you change only its name.

### What a Planner sync writes

One file per task under the bucket it sits in, since a plan is a board and the lanes are how a
person reads it, plus `_board.md`, the whole plan as one table:

```yaml
---
source: https://planner.cloud.microsoft/webui/plan/<plan>/view/board/task/<task>
plan: Offsite 2026
bucket: To do
progress: in progress
priority: urgent
labels:
  - Waiting on client
assigned_to:
  - Jane Doe
  - Sam Lee
start: "2026-09-01"
due: "2026-09-30"
created: "2026-08-20T09:12:00Z"
created_by: Jane Doe
task_id: <task>
plan_id: <plan>
bucket_id: <bucket>
synced_at: "2026-09-12T14:00:00Z"
---

# Book the venue

Three rooms, one with a projector.

## Checklist

- [x] Ask for a quote
- [ ] Sign the contract

## References

- [venues.xlsx](<https://contoso.sharepoint.com/sites/x/Shared Documents/venues.xlsx>)
```

`task_id`, `plan_id` and `bucket_id` are the Graph ids of the task, of its plan and of its bucket.
The id of a task stays the same when the task moves to a different bucket.

Progress is Planner's three words, priority its four bands (`medium` left unsaid, being the
default), dates are days, and assignees are named through one directory read per person per run. The
`start` and `due` days are the days that Planner shows. The `completed` day is the day on which the task
was completed in the zone of the knowledge base (see Time zone). The next update of a knowledge base that
holds a wrong day corrects the note.
Labels are named from the plan's details, read once a plan per run, on the page and in the board's
last column; a label nobody named is a colour in Planner and is left out rather than shown as
`category3`, and renaming one rewrites the pages that carry it. The details come through
`get-planner-plan-details`.

When Microsoft 365 refuses the name of a person or the names of the labels, the plan still syncs, with
the names of an earlier run. If no run could read them before, the card shows the id of the person, or
goes without its labels, and the report names it as failed. After three runs, a run asks for such a name
one time a day, with no wait. The card is written again when the name comes.

The plans offered are the ones Graph lists for you and those of every group you belong to, one
call per group through `list-group-planner-plans`. On the tenant this was built against your own
listing answers nothing and the groups hold the plans, so the group route is the one that fills
the picker. Both commands arrived in `ask-marcel-office-cli` 2.8.0
([docs/request-group-planner-plans.md](docs/request-group-planner-plans.md)). `--plan <id>` reaches
one plan without the picker, the id being what the address bar shows.

Tasks have no delta, so every run lists the buckets and the tasks again and reads every task's
details, the description having an etag of its own that the card does not carry; a task is
rewritten when either etag moved or its page belongs under another lane now, put aside when it
left the plan, and the board is drawn again whenever any page was. A plan with hundreds of tasks
costs hundreds of calls a run.

An update reads the title of each plan by its id. When you rename a plan, ask-marcel-office-sync writes its pages
and its board in the folder of the new title. Then it moves the pages from the folder of the title
before the change to `_archive/`. It also moves the state, the cursor, the board and the report of
that folder. If only the letter case of the title changes, the plan stays in its folder.

If the folder of the new title has a different plan, ask-marcel-office-sync stops the plan with an error. If ask-marcel-office-sync
cannot read the state in that folder, it stops the plan with the cause of the error.

If a different plan has the folder, give one of the two plans a different title.

### What a Teams sync writes

A Team is chosen the way a site is, and then asked which of its channels to take the way a site is
asked about its libraries. Each channel gets a folder, and each root post in it one markdown file:

```yaml
---
source: https://teams.microsoft.com/l/message/19%3Aabc%40thread.tacv2/1757491200000
team: Northwind Leadership
channel: General
subject: Venue for the offsite
author: Jane Doe
created: "2026-09-10T08:00:00Z"
last_modified: "2026-09-10T09:30:00Z"
team_id: team-1
channel_id: "19:abc@thread.tacv2"
post_id: "1757491200000"
reply_ids:
  - "1757493000000"
synced_at: "2026-09-11T14:00:00Z"
---

### 2026-09-10 08:00 · Jane Doe

**Venue for the offsite**

Three options, see below.

> **Dana Farrow · 2026-09-10 09:30**
> The second one.
```

The thread under the front matter is rendered by the library itself, the way a mail
message is: the Teams HTML converted, @mentions flattened to their names, attachment placeholders
resolved to links, each reply quoted beneath the post oldest first, with `_(edited)_`,
`_message deleted_` and `_reactions: 👍 2_` markers where they apply. A picture pasted into a post
is not fetched: `[image: a picture is in this post, open it in Teams]` stands in its place.

ask-marcel-office-sync files a post under the day of the first post, which the id of the post also holds. A reply
moves the `lastModifiedDateTime` of the root post, so ask-marcel-office-sync writes the whole thread again at the
same path. Before the write, ask-marcel-office-sync moves the earlier version to `_archive/<day of the run>/`. A post
that you delete in Teams goes to `_archive/` too, and the `_sync-report.md` of the team names it.
When a channel is read whole and a post of the copy is not in it, ask-marcel-office-sync asks Teams for that post, and moves it
only if Teams says that it was deleted or does not have it. A whole read goes back eight months at most, so
an older post is not compared.
If Teams answers that you have no access to the post (HTTP 403), that does not say that it was deleted, and its note stays.
If a run is stopped by force after it wrote the note of a post or of an event and before it saved its state, and
the item is deleted before the next run, that note can stay: delete it by hand.
ask-marcel-office-sync names a post by its subject. Most posts have no subject, and then ask-marcel-office-sync names the post by
its first line.

The `_index.md` file of each channel lists the posts, with the latest activity at the top. Each line
shows the day of that activity, the title as a link, and the author.

`post_id` and `reply_ids` are the ids that the rows of the change file name. `reply_ids` lists the
replies that a reader sees, oldest first, and leaves out a deleted reply.

A post whose replies Microsoft 365 refused is not written: the report names it as failed, the next run asks for it
again, and the note from before stays as it is. A note holds the 500 newest replies of a post at most. When there are
more, its last line says so, the report names the post, and `reply_ids` has only the replies of the note.

Each channel keeps a delta cursor of its own, so a re-run asks Graph only for what changed. The delta
holds the replies of each post. The first run after an upgrade from a version that read the delta
without the replies reads each channel again from the start, one time. It writes no post that did
not change. The
cursor moves only once every post the delta reported has landed: a post that would not render is
named in the report, and the channel re-reads its delta next run to try it again, skipping by
`lastModifiedDateTime` everything that already landed.

Graph does not give the posts of some channels, and answers `Parameter 'DeltaToken' not supported`.
The `_sync-report.md` of the team then names that channel as failed, and ask-marcel-office-sync keeps no cursor for
it. The other channels and sources continue, and the run ends with exit code 3. The next run tries
that channel again. Only an expired sign-in stops the run.

If Graph refuses the posts of a channel with status 403, you do not have access to that channel.
The report names the channel in the list of items that ask-marcel-office-sync left in place, with the reason
`no access`. This is not a failure, and the run does not end with exit code 3 for this cause. Each
run sends one request for that channel again. A channel that you chose and that was never copied is different:
it counts as missing until Graph refused it with 403 on three different days.

Only the channels of Teams you are a member of are offered, and only their standard, private and
shared channels as Graph lists them. Teams chats (one-to-one, group and meeting chats) are a
different source: see What a Teams chats sync writes.

### What a Teams chats sync writes

Your Teams chats are one source, as your mailbox is. Press `h` at the picker, or use `--chats all`,
to follow each chat: one-to-one chats, group chats and the chats of meetings. Use `--chat <name>` to
follow one chat. The name is the topic of the chat, the name of a person in it, or its id. If the
name agrees with more than one chat, ask-marcel-office-sync stops and shows the chats that agree. ask-marcel-office-sync keeps the
list of followed chats in `kb/Chats/.sync-state.json`, and `update` refreshes those chats.

Each chat has a folder. The folder has the name of the topic, the title of the meeting, or the names
of the other people in the chat. The folder name does not change when you rename the chat, and the
`_index.md` files show the new name. Each day of a chat is one markdown file:

```yaml
---
source: https://teams.microsoft.com/l/message/19%3Aabc%40thread.v2/1794536130123
chat: Budget review
kind: group
members:
  - Jane Doe
  - Li Wei
day: "2026-11-13"
messages: 2
synced_at: "2026-11-14T01:00:00Z"
---

# Budget review, 2026-11-13

### 10:15 · Jane Doe

Here is the budget.

- [Budget.xlsx](2026-11-13/_linked/Budget.xlsx.md)

### 10:20 · Li Wei

Look: ![picture](2026-11-13/_inline/1794536430123-1.png)
```

The day and the hour of a message are in the zone of the knowledge base (see Time zone). ask-marcel-office-sync does
not write the entries that Teams adds (a call, a member added, a topic change). A chat that has only
these entries gets no file.

A file shared in a chat is in the OneDrive of the person who sent it, or in SharePoint. ask-marcel-office-sync
downloads it and converts it as it does for a file linked from a mail: the original, its text and a
card go in `<day>/_linked/`, and the note links to the card. A file that ask-marcel-office-sync cannot get is named in
the note and in `kb/Chats/_sync-report.md`, and the note is written. A file that you do not have
access to is named with the reason `no access`, and ask-marcel-office-sync does not try the chat again for it.

If Teams refuses the messages of a full chat with status 403, you do not have access to that chat.
An example is a meeting chat that you are not in. The report names the chat in the list of items that
ask-marcel-office-sync left in place, with the reason `no access`. This is not a failure, and the run does not end
with exit code 3 for this cause. Each run sends one request for that chat again.

The text of a message is markdown. A reply that quotes a message shows the quote as a markdown
quote, and bold text, lists, tables and code keep their format. ask-marcel-office-sync converts the messages of one
chat together, in one conversion for each read. If the conversion fails or takes too long, the
messages of that read keep their words, links and line breaks, with no other format.

A picture pasted in a message is saved in `<day>/_inline/`, and the note shows it at its position.
A picture that does not download is named in the report.

ask-marcel-office-sync tries a chat with a file or a picture that did not arrive again on the next run, three runs
in all for the same last message. Then the report names it as given up, and ask-marcel-office-sync tries it one time a
day, or when the chat gets a new message.

A chat whose messages Teams does not give is different: ask-marcel-office-sync never gives it up. Examples of the
cause are too many requests, no answer, or a sign-in that is not valid. Each run asks for the chat again and
names it as failed, and ends with exit code 3, until Teams gives the messages. No new message is
necessary for this. When two runs in a row could not read a chat, the next runs start with one request for it, without the usual
wait, so that such a chat does not make each run slow. When Teams answers that request, the run reads the chat
with the usual waits, so a long chat arrives too.

Each run reads the list of your chats. It reads the messages only of a chat with a new last message,
from the day before the last day that it filed. If Teams gives a message late, with a time on that day
before (or, west of UTC, in the evening of the day before that one), ask-marcel-office-sync reads the chat again from one day earlier and writes the note of the day with the message. Before ask-marcel-office-sync writes the note of a day again, it
moves the earlier version to `_archive/<day of the run>/`. A day whose messages are all deleted goes
to `_archive/` too.

Limits:

- Teams gives chat messages only through an internal service, not Microsoft Graph, and this service
  can change. `ask-marcel-office-auth login` gets the tokens of this service when it gets the token
  of Graph. If the service refuses the sign-in, only the chats fail: the report names them, the other
  sources continue, and the run ends with exit code 3. When a new sign-in can correct the error, the
  message tells you to run `ask-marcel-office-auth login`. Then run ask-marcel-office-sync again.
- ask-marcel-office-sync does not see an edit or a deletion of a message in a day before the last filed day of its
  chat.
- When Teams gives a message late, with a time before the last message of its chat, ask-marcel-office-sync files it
  only when the chat gets its next new message.
- ask-marcel-office-sync does not file a message that Teams gives late, with a time more than one day before the last
  filed day of its chat, counted in UTC. An example is old chats that an administrator imports into
  a chat that ask-marcel-office-sync follows already.
- A pasted picture is at most 800 pixels on its long side, because the library downloads the small
  view that Teams makes (see `docs/request-teams-chat-library.md`).
- The `--since` day is counted in UTC for a chat, as for mail. To write the note of that day again, ask-marcel-office-sync reads
  the chat from the day before it. It files nothing from before the `--since` day.

### What a group inbox sync writes

The same, in a folder of its own:

```
kb/
  Group inboxes/
    Leadership Team/
      .sync-state.json              what has been filed, and the newest post it reaches
      threads/2026-07-20-abc1234567-bi-monthly-leadership-meeting/
        bi-monthly-leadership-meeting.md             every post, oldest first
```

A Microsoft 365 group is three things wearing one name: a SharePoint site holding files, an inbox
holding conversations, and a Teams team. The picker offers the first two separately, and the shelf
is what keeps them apart on disk: both carry the group's name, one under `SharePoint sites/`, the
other under `Group inboxes/`.

Only the groups you belong to can be read. Access is decided by membership rather than by any
permission this tool can ask for, so a group the directory lists but you have not joined refuses
every read, and it is not offered.

A post attachment gets everything a mail attachment gets: a deck is rendered to a PDF beside its
text, a diagram inside an attached Word or Excel file is extracted and read, and a SharePoint link
in a post body is pulled into `_linked/`. The three commands this needs arrived in
`ask-marcel-office-cli` 2.6.0; before it, each answered with an honest empty.

Group threads are not tracked by a delta the way a mailbox folder is, because Graph offers none.
Each run lists a group's threads newest first and stops at the newest post it already holds, so a
thread that has been replied to comes back and an untouched one does not.

The first run after the upgrade to the version that keeps the quoted part writes each thread of the
group again one time. This is the same as in the mailbox. The time of each note file changes, and
the change file gets no row.

Each run gets the list of all the threads of the group. When a thread that ask-marcel-office-sync wrote is not in
the list, the group no longer holds it. ask-marcel-office-sync then moves its note and its files to
`kb/_archive/<day of the run>/`, and the report names it with `no longer at the source`. When the
list has no thread at all, ask-marcel-office-sync moves no file, because an empty list can be an error. ask-marcel-office-sync does
not see a post that is deleted from a thread that stays, until the thread gets a new post.

Files that a thread no longer holds go to `_archive/` as in the mailbox. When the note or a
different file of a group thread does not move, ask-marcel-office-sync does the same steps as for the mailbox.

A thread that could not be written is remembered and asked for again on the next run, three tries
in all, whatever the dates say. It has to be remembered rather than found again: a thread that
failed records nothing, so a newer thread that did land carries that stopping point past it, and
no reading of the dates alone would ever reach it. The same holds for a thread that lands while one
of the files it carried does not. After the third try the thread is named once under the heading
that starts with `Failed 3 times.`, by its topic rather than its id.

A thread folder is self-contained: everything a conversation carried or pointed at sits inside
it, beside a card that says how it arrived. The one exception is a picture pasted into a message,
which lives in `_inline/` for the whole mailbox, because a signature logo rides on every message
its sender ever wrote and a copy per thread would write the same hundred kilobytes two hundred
times. Everything else is written into every thread that received it. That is the trade this
layout makes on purpose: a report sent to ten threads is stored ten times, and no folder has to
reach into another to be read.

The card and the file share a name. `Contrat.docx.md` carries what belongs to the arrival, who
sent it, when, under which message, and the text read out of the file, so a reader opening the
folder finds one document per thing rather than a card and an extract saying the same. When the
file itself was kept, a Word document, a workbook, a PDF or a large CSV file, the card names it under `original:` and links it. Two
files of one name in a single thread, a form resent after correction being the usual way, are
both kept and the second is numbered. A card is still written for a file too large to fetch or of
a kind nothing reads, since it is the only record that the thread depended on something the
knowledge base does not hold; a file nothing can read that is also named by a machine id, the
icons a sharing notification is built from, is dropped without a card, a line or a report entry,
there being no fact left to record.

One file per conversation, not per message, in a folder named once and never renamed: the day of
its **first** message, a ten-character id, and a readable slug of its subject. A reply appends to
the document and leaves the folder alone, so a path into `kb/` keeps working. Recency lives in
`last_message` in the front matter, not in the path.

The id is a hash of the thread's root `Message-ID`, taken from the `References` header of its
oldest message, rather than Graph's `conversationId`. `conversationId` is scoped to one mailbox,
so a shared mailbox and a personal one see different values for the same message, and Graph
reassigns it when an external party replies from outside Exchange.

That last case is why it matters: Graph opens a **second conversation for the same exchange**, and
both resolve to the same root, so both are written into one document. Every conversation a thread
was assembled from is listed as `conversation_id` in the front matter, and nothing is keyed on it.

Which thread a conversation belongs to is settled once, before anything is written, and never
revisited. A message arriving late, older than anything already held, would otherwise answer with
a different root and rename a folder already on disk. A conversation whose headers cannot be read
is not filed under a guess. The run names it as failed, keeps it in its state, and each next run asks for it
again until it is filed. When Microsoft 365 is busy for three conversations in a row, the run asks for no
more of them and keeps the rest for the next run. New conversations come first. When Microsoft 365 answers that
it does not have the message, the next run asks one more time before the message counts as deleted.

Version 0.3.0 could miss such a conversation and did not write down which one. So the first run of a later
version looks one time for mail that is missing. It reads the list of each folder from the start, or from the
day of `--since`, with one question for 100 messages: about 500 questions for 50,000 messages. It files each
conversation that is not in the knowledge base, and it does not write again the ones that are there. When it
ends, a line on the screen says how many conversations were missing. If the run is stopped, the next one goes on.
If Microsoft 365 refuses a folder, or the list of the folders inside it, the run names that folder as failed, and
each next run reads it again. A dry run does not make this search.

The day is the day in the zone of the knowledge base (see Time zone). Every
timestamp Graph returns is UTC, so a message received at 16:40Z is the next day in a UTC+8 tenant,
and the folder name is written once.

Every folder is swept except Outbox, which means **the mail you sent is included**: Sent Items is
a folder like any other, and a conversation is assembled from every folder its messages landed in.
Drafts, Deleted Items and Junk Email are read too. Junk Email can hold mail that tries to mislead a
reader, and a note of such a mail looks like each other note. ask-marcel-office-sync finds Outbox by its name in
English and in French. Each message keeps its quoted part below a marker line (see The quoted part
of a message).

A SharePoint file a mail merely points at is pulled too, into the thread's own `_linked/`, flat,
beside its card. The card records the address at the source, when the document last changed and
who changed it, and carries its text, so a thread can be traced to a version of a document and
not only to its name. A linked deck arrives as a PDF as well as its text, and a linked file above
the size cap is left where it is with a card saying so. What somebody shares is as often a folder
as a file: a folder gets a card that says a folder was shared, and no entry in the report, since
nothing went wrong.

When Microsoft 365 refuses a link for now, because it is busy or the sign-in lapsed, the report names the link as
failed, and the next run asks for it again. A link that does not open for a reason of its own is named with the
reason, under the files that were left in place: no access, deleted at the source, or a file of another organization.
The first two can change: ask-marcel-office-sync asks for such a file one time on each of the next two days, and then
only when it writes the thread again. The same is true for a file that is shared in a chat. While the file stays
refused, no note is written again. A copy that came before stays in `_linked/`, and the reason in the report says
that it can be older than the file.
ask-marcel-office-sync opens the first 25 links of a message, and the report says how many it did not open.

A share link that is attached to a message has no bytes in Microsoft 365. ask-marcel-office-sync gives it a card and
does not try to get its bytes. The card tells that it is a link to a shared file. When the text of
the message also links to the file, the card of the file is in `_linked/`. The report does not show a
share link as a failure.

A sender can attach a file to a message and also link to it. When the linked file has the same name
and the same bytes as the attachment, ask-marcel-office-sync keeps only the attachment. Then the card in `_linked/`
links to the card of the attachment. ask-marcel-office-sync compares the bytes only when the linked file is not
larger than the size cap.

When ask-marcel-office-sync writes a thread again, for example for a new message or a new flag, it reads the
metadata of each linked file. If the source has the version that the thread holds, ask-marcel-office-sync keeps the
card and the files. It does not get or convert the file again. If the file has a new version, ask-marcel-office-sync
gets the new version. ask-marcel-office-sync also gets each file that it did not get before. If the record of the
thread has no versions, ask-marcel-office-sync gets each linked file again. If Microsoft 365 refused the pictures or
the scanned pages of a linked file, its card says what is missing, the report names the file as failed, and the
next write gets it again.

Each message's own section names the files that message carried, linking each card, so a reader
following a conversation sees what arrived with which reply rather than one list at the head of
the file. A picture pasted into a message is shown where it stood, or after the text when the
conversion lost the placeholder that said where, and never listed as a file somebody sent. The
picture has nothing below it.

ask-marcel-office-sync keeps a picture of a message body one time for the mailbox, in `kb/Mailbox/_inline/`. A
subsequent run does not get the picture again. When threads of one run show the same new picture,
ask-marcel-office-sync gets it one time. This is also correct for the threads of a group inbox.

When the name of a file has no extension, ask-marcel-office-sync adds the extension of its content type, for example
`Scan.jpg`. A picture can have the extension of a different type, for example a GIF file with the
name `logo.png`. Then ask-marcel-office-sync uses the extension that the bytes at the start of the file show. A file
keeps the name that its thread gave it before. The report shows the name that the sender gave.

A PDF that is attached to a message can have no text layer. Then ask-marcel-office-sync gets the picture of each page,
as for a PDF in a library. The pictures of the pages go in the `.media` folder adjacent to the
document, and the document has a link to each page below a note. If ask-marcel-office-sync cannot get the pages, the
document has the note only.

A saved email attached to a message is unpacked into a folder of its parts, and its card shows
its pictures where the message showed them, and lists every file it carried
under **Carried by this message:**, linking the reading where one was made and the file where it
was not.

ask-marcel-office-sync reads the text of a saved email in the character set that the email gives, for example
ISO-8859-1. If ask-marcel-office-sync cannot read that character set, it uses UTF-8 when the text is correct UTF-8, and
Windows-1252 when it is not. This is also correct for a saved email in a library.

Every link a message carries is written as the address the sender sent. Outlook rewraps each one
through its own scanner with a per-recipient tracking blob after it, and measured across one
mailbox that wrapper was a third of everything written and left no link readable. Unwrapping
means a click from the vault reaches the destination without Outlook's check at click time; this
is an archive of what was sent, and what was sent is the destination.

ask-marcel-office-sync also removes this wrapper from these texts:

- the body of a calendar event
- the text of a file that an event carried
- the notes of a To Do task
- the text of a saved email (`.eml`) in a library
- each document in a zip file.

The files that a saved email carried keep the wrapper.

The head of each thread names where the file itself lives under `path:`, so a thread pasted into
a context window can still be resolved and traced back, and lists every participant with the
address you would reply to, also the people in Cc. The heading of each message gives the names, and
the line of data under it gives the addresses.

`_sync-report.md` holds only what a reader should look into. A run in which every file arrived
writes the counts and the line "Nothing was left behind." A file left out says which kind it was,
a `.mp4` this tool does not read, or that its name had no extension so nothing could tell. A name
with no extension gets the extension of the content type, when ask-marcel-office-sync knows that type.

A conversation that could not be written is remembered and rendered again on the next run, the same
three tries a SharePoint document gets, and named by its subject under the same two headings: the one
that promises another run, then the one that says there will not be another. One that failed before
ask-marcel-office-sync kept subjects goes by its thread id, since that is all the state file holds for it. A reply
arriving on a thread that had run out of tries starts it over.

A thread that lands while one of the files it carried does not is remembered the same way, and the
whole thread is written again on the next run to fetch that one file. It costs the conversions of
the files that already worked, which land on the same paths they landed on before, and there is no
narrower way back: the folder cursors moved on when the messages were swept. After the third try the
file is named once as given up and the thread is left alone; the card in the thread's own
`_attachments` folder goes on saying what happened to it.

A file can also land without a part of it, when Microsoft 365 refuses only that part: the text of a PDF,
the pages of a scanned PDF, or the pictures of a Word or Excel file. ask-marcel-office-sync keeps what it
got, and names the file as failed. The card says above its text what is missing, in a line that starts with
"Not all of it was read:". The next runs ask for the file again, as for a file that did not arrive. A card that
has the whole text already stays as it is.

A first mailbox run is slow: Outlook hands back a folder a hundred messages at a time, and only
because every page asks for it again, since the size is honoured only on the request that carries
it. A mailbox with tens of thousands of messages takes hundreds of round trips, and every
conversation written for the first time costs one more, to find the thread it belongs to. Later runs
are cheap, reading only what changed. The kept day narrows what gets *written*, not what gets swept.

While it works, a counter on the terminal shows how far it has got, so a long run is never silent. A
header row carries the count, and every item still being read from the source gets a row of its own
beneath it, naming the step it is on:

```
SW Project (Fabrikam instance) / 文档  4/25 (8 running)
  Projets/PT Findings.xlsx · reading picture 3/6
  General/04_IT_Security_overview/Overview.docx · rendering the slides
```

A mailbox counts twice before it writes anything: its folders as they are read, each with the
messages read so far, then the conversations it has not seen before, by subject, while it finds the
thread each belongs to. Once it writes, each conversation's row names the attachment or linked
document it is reading. The row shows `saving` for a picture, because ask-marcel-office-sync keeps the picture
and does not read it. A first run spends most of
its time on the first two:

```
Mailbox, reading folders 3/14
  Inbox · 1200 messages read
```

The block rewrites itself where it stands as items come and go, so one slow file does not look like
the run has stopped while its `--concurrency` siblings finish around it. Set `--concurrency` higher
than the terminal has rows and the overflow collapses into a single `…and N more` row, so the block
never outgrows the screen. It draws only when stderr is a terminal, so piping the output to a file or
running headless leaves no counter behind.

## Re-running

Each run stores the cursor Graph gives it, so a second run reads only what changed: an unchanged
library converts nothing. State is written after every single file, so stopping a run mid-way
(Ctrl-C) loses at most the file in flight, and the next run picks up from the same place. ask-marcel-office-sync
converts a file that you rename or move in SharePoint again at its new path. The earlier files of
that file, the files of a deleted file and the earlier version of an edited file go to
`kb/_archive/<day of the run>/`.

If no source records a file and ask-marcel-office-sync cannot move it to `_archive/`, ask-marcel-office-sync writes its path and the
cause in `kb/.sync-aside.json`. For example, a program on Windows can hold the file of an item open
after you delete the item at the source. ask-marcel-office-sync also records a checksum of the text in the file. At
the start of each run, ask-marcel-office-sync tries again to move each file in that list, but only if its checksum
did not change. If the checksum changed, ask-marcel-office-sync removes the path from the list and does not move the
file, because a different file is at that path. A dry run does not move these files.

The section `## Could not be moved to the archive` of `kb/_sync-report.md` names each file that
stays in the list. It gives the cause and the day of the first failure, in the time zone of the kb.
If ask-marcel-office-sync cannot read a file when it writes the file in the list, the report tells you, and no run
moves that file. You must then move the file to `_archive/`.

A prune writes in the same list each file that it cannot delete, with `"action": "delete"`. At the
start of each run, ask-marcel-office-sync deletes such a file, but only if its checksum did not change. The report
says that the next run deletes the file.

If ask-marcel-office-sync cannot read `kb/.sync-aside.json`, it does not change the file. The section then names only
the files of that run, and ask-marcel-office-sync does not add them to the list. Repair or delete
`kb/.sync-aside.json`.

When an edit must go to the path of its earlier version, and that version does not move, ask-marcel-office-sync
does not write the edit. A write at that path replaces the earlier version. The source keeps the
earlier version and its record, and the report of the source names the item as failed. The next
run tries the item again, three runs in all. This applies to documents, To Do tasks and Teams
posts. When the edit goes to a new path, ask-marcel-office-sync writes the edit, and the earlier file goes into the
list.

Microsoft Graph can refuse an old cursor (HTTP 410). Then ask-marcel-office-sync reads the source again from the
start: a mail folder, a library or the calendar. For a library, ask-marcel-office-sync then moves to `_archive/` each
recorded document that is not in the new list. For the calendar, it asks first for each event that is not in
the new list (see above).

Graph can refuse to list the documents of a library, for example with an access error. Then the
`_sync-report.md` of the site names that library as failed, and ask-marcel-office-sync keeps its record and cursor.
The other libraries and sources continue, and the run ends with exit code 3. The next run tries that
library again. Only an expired sign-in stops the run.

You can copy or move the kb to a different folder, or open it through a different path. Each
`.sync-state.json` records the folder of the kb that wrote it. When ask-marcel-office-sync reads a state, it changes
the start of each recorded path to the current folder. A state from an earlier version does not
record the folder, so ask-marcel-office-sync finds the folder from the paths in the state.

ask-marcel-office-sync does not read, write or move a file outside the folder of the kb. An entry of
`kb/.sync-aside.json` that points outside this folder stays in the list, and the report names it.
Move that file to `_archive/` yourself, or remove the entry from the list.

A run that finds nothing new at the source changes no file in `kb/`, with two exceptions. The first
is the `.sync-cursor.json` beside each `.sync-state.json`. That file holds the time of the last run
and the delta cursors, which change on each run. The second is `kb/.last-update.json`, which each
`update` and each named run that gets to the end writes (see Run). A run in which you choose sources also writes
your choice in `kb/.chosen-sources.json` and takes it out again, so that file ends with the same words. Such a run writes no file in
`kb/_runs/`, but it can delete the `_runs/` folders older than `--keep-runs`. If the cursor file is lost or does not agree with the
state, the next run reads the source whole one time. For a library, ask-marcel-office-sync then also moves to
`_archive/` each recorded document that is not in the new list.

ask-marcel-office-sync writes a file only when its content changes. The `synced_at` line does not count, so
`synced_at` gives the time of the last real change. ask-marcel-office-sync writes each file beside its place and
then renames it over the old file. Thus a stopped run leaves no half file in the place of a file. When
the state of a source is so large that one save takes a moment, ask-marcel-office-sync saves it less often. If
such a run is killed, the next run reads the last items again, and the change file can give them two times. If
a run stops during a write, a file with a name that ends in `.~` and six characters can stay beside
the file. It can also lie in `_archive/`, with no file beside it. You can delete this file.

### A record that cannot be read, or is damaged

`.sync-state.json` is the record of what was copied from a source. When it is there and cannot be read, for example
because another program has it open or you have no right to read it, ask-marcel-office-sync leaves the source as it is,
names the file and the reason, ends with exit code 3, and tries again in the next run. The same is true for its
`.sync-cursor.json`. When the `_agenda.jsonl` of the calendar cannot be read, the events are still updated, but the
agenda is not written over and is named as failed. When `kb/.sync-settings.json` cannot be read, or is
damaged (empty, cut off or not JSON), each command stops before it copies, moves or deletes anything, names the file and
ends with exit code 2. For a damaged one, put an earlier version back. If you
have none, delete it, and let the next run be `ask-marcel-office-sync update --since <day>` with each other choice that you
had made: `--timezone`, `--prune-older-than` with `--prune-skip` and `--prune-keep-folder`, `--todo-lists all`. Prune only
after it: without the file, a prune leaves out only what its own options name. A value of `pruneDays`, `pruneSkip` or
`pruneKeepFolders` that ask-marcel-office-sync does not know, for example a kind with a typing error, stops a run in the same
way, until you correct it or run `update --prune-older-than off`.
A `_sync-report.md` that cannot be read is not written over.

When the record is damaged (empty, or cut off), the next run that is not a dry run copies it to `_archive/<day of the run>/`, reads the
whole source again, and says so on the screen and in `kb/_sync-report.md`. A large source can need several runs for
that, as its first copy. Until then, a copy of each note that you wrote into goes to `_archive/` before the note is
written again. This does not hold for the pages that the tool draws itself, such as `_board.md` and `_index.md`: do not
keep words of your own in them. Five things are different after that:

- A note that a prune deleted can come back.
- A note of something that was deleted at the source since the last good run stays in `kb/`. Delete it yourself.
- A site gets the libraries, and a Team gets the channels, that have a folder in the copy. If one is missing, for example because it
  was renamed at the source, choose it again.
- What names a source is kept a second time, in its `.sync-cursor.json`. When both files say nothing any more, only the
  mailbox, the calendar and the people are known by their folder. The files of any other source stay, and each `update`
  names it and ends with exit code 3 until you choose the source again. If the source has another name in Microsoft 365
  now, choose it under that name and move the old folder out of the copy. When you choose a source again, its notes say
  if the folder is of this source. If they do not say it, or name another source, nothing is written into the folder, and
  the message says what to do.
- While the source is read again, a note that only changed at the source can be taken for one that you wrote into. Then
  `_archive/` has one copy more than it needs. A note that Microsoft 365 refuses for days can be written later
  without such a copy.

`kb/` is generated content and is gitignored.

## Keep a copy in git (optional)

ask-marcel-office-sync does not need git and does not read git. The old versions are in `_archive/`, and the
reports are in `_sync-report.md`. To keep a history of each change, you can make the export folder a
git repository:

1. In the export folder, run `git init`.
2. Add a `.gitattributes` file with the line `* -text`. Then git keeps each file as ask-marcel-office-sync wrote it.
3. Add a `.gitignore` file with the lines `.sync-cursor.json`, `.note-texts.json` and `*.~??????`. The cursor file
   changes on each run, and the second file when a note changes. The pattern is for a file that can stay after a stopped write.
4. On Windows, run `git config core.longpaths true` and `git config core.quotepath false`.
5. For the originals and the pictures, use Git LFS, for example
   `git lfs track "*.pdf" "*.docx" "*.xlsx" "*.pptx" "*.png" "*.jpg" "*.gif" "*.zip"`.

Then make a commit after each run that finished, with exit code 0 or 3. In PowerShell:

```powershell
ask-marcel-office-sync update
if ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq 3) { git add -A; git commit -q -m "ask-marcel-office-sync update $(Get-Date -Format yyyy-MM-dd)" }
```

In a POSIX shell:

```bash
ask-marcel-office-sync update; code=$?
if [ "$code" -eq 0 ] || [ "$code" -eq 3 ]; then git add -A && git commit -q -m "ask-marcel-office-sync update $(date +%F)"; fi
```

A run that found nothing new changes no file that git keeps, so git has nothing to commit.

## Configuration

Read once at startup, in `src/composition/config.ts`:

| Variable | Meaning | Default |
|---|---|---|
| `KB_ROOT` | Folder the knowledge base is written to. `--out` has priority over it | `kb` |
| `KB_LOG_LEVEL` | Winston level; logs go to stderr, output to stdout. Each log line is JSON and has a `timestamp` in UTC | `error` |

## Development

[CHANGELOG.md](CHANGELOG.md) says what a caller has to change for each version. A change that a caller
can see adds its line there, under `Unreleased`.

This repo follows the atelier standard: Clean Architecture, TDD with hand-written fakes,
`Result<T, E>` at every IO boundary. See `CLAUDE.md`.

```bash
bun test                       # test suite, in a new random order on each run
bun run lint                   # fast rules, zero warnings allowed
bun run lint:strict            # adds the type-aware rules (pre-commit gate)
bun run typecheck              # tsc --noEmit
bun run coverage               # per-tier gate: 100% domain and use-cases, 80% elsewhere
bun run mutate                 # Stryker over everything, break threshold 90; hours, so nothing runs it by itself
bun run mutate:changed         # Stryker over what changed since your last push, each file held to 90
bash scripts/first-copy-random.sh # 3000 random first copies: nothing that was chosen gets lost
bash scripts/verify-commits.sh # every commit since origin/main typechecked and tested on its own
```

`bun test` runs the tests in a new random order each time, because `bunfig.toml` sets
`randomize = true`. A run that fails prints `--seed=<n>`. `bun test --seed=<n>` runs the tests again
in the same order.

Stryker breaks on the total of the files it mutates, so one weak file passes while the others carry
it. `mutate:changed` and `mutate:staged` follow the run with `scripts/check-mutation-files.ts`,
which reads the report the run just wrote and fails on any single file under the break.

CI tests only the changed lines, those of the pull request or of the pushed range, on every pull request
and push. `scripts/changed-lines.ts` finds them, and every fault that touches one is put in, also one that
starts or ends on an old line. `scripts/mutation-plan.ts` spreads the files over one to eight pieces that
run side by side. In each piece `scripts/mutate-lines.ts` stops Stryker after 25 minutes and holds each
file to the break with what was measured. The faults that did not fit in the time are named in the summary
of the job and are no failure. They are tried one of each file in turn, spread over the file, so a large
file never drops out as a whole. The check `gates` waits for all pieces and is red when one fails, is
cancelled or does not run.

The full sweep is never a commit gate and has no schedule: `.github/workflows/mutation.yml` runs only when
somebody starts it, in eight shards (`scripts/mutation-shard.ts` takes every eighth file of the scope), each
held to the break per file as well.

The pre-push hook runs `scripts/verify-commits.sh` over what is being pushed: each commit is checked
out alone in a detached worktree and has to typecheck and pass the suite there, since the pre-commit
hook only ever sees the working tree. A commit touching only prose (`*.md`, `.claude/`, `docs/`) is
skipped. A commit that is already on `origin/main` is left out, so a rebased branch builds only its own
commits. A clone with no `origin/main`, or a push to another remote, builds the whole range.

How GitHub protects `main` is kept as a file, `scripts/host-ruleset.json`: a pull request with the
`gates` check green, linear history, no force push, no deletion. `python3 scripts/check-host.py`
reads the repository on GitHub and names each setting that differs; it writes nothing.
`.github/workflows/branches.yml` runs it every morning, after `scripts/check-branches.sh`, which
fails on a branch left on GitHub after it landed or one more than a day old.
`.github/workflows/audit.yml` runs `bun audit --audit-level=high` every day, so a new advisory in a
dependency nobody touched turns a run red. So does a vendored standard under `.agents/skills/atelier/`
that is behind its own repository (`scripts/check-skill-pin.sh`). To bring it up to date, run
`bunx skills add vdelacou/atelier -p -s '*' -a claude-code codex --symlink`, read what changed, and
commit it with `skills-lock.json`.

Nobody presses merge. When `ci` passes on a pull request, `.github/workflows/land.yml` runs
`scripts/land-on-green.sh` from `main`: it waits for the other checks on the head, refuses a pull
request that is behind `main`, then lands it by rebase and deletes its branch. A draft, a pull
request from a fork, a Dependabot branch, and the repository variable `LAND_ON_GREEN=off` are left
alone: the weekly pull requests of Dependabot (`.github/dependabot.yml`) wait for the owner, who
merges each one by hand. A refusal is a
red `land` run under Actions; rebase onto `main` and push, and CI runs again and lands it. A merge
made this way starts no `ci` run on `main`, so the run on the pull request is the one that counts.

Lint holds every function to a complexity of 10 and every layer to the imports the dependency rule
allows: the domain imports no other layer, the use cases nothing beyond the domain and their own
layer, the presenter only the domain, infra neither the presenter nor the composition root, and no
production file reaches the test fakes, which themselves never wrap an adapter. It refuses a
`class`, an inline `type` import, a curried arrow other than a `createX` factory, a `try` in a use
case, `node:fs` in `src/` outside infra, the fakes and the tests, a `@ts-` comment and another tool's
ignore marker, and `toEqual([])` in a test, which passes on `[undefined]`; a comment disabling a rule
does nothing but get reported itself.
`eslint.config.test.ts` lints a violation of each gate through the real config, so a gate that
stops firing turns the suite red. Stryker runs the tests of `src/` only, which leaves those
fixtures out: they exercise the config, not a line of `src/`. For each fault that it puts in, it runs the tests
that reach the changed file first, and all others only when these pass (`scripts/run-mutant.sh`).

### Layout

```
src/
  domain/        pure logic: paths, front matter, conversion planning, delta diffing, state
  use-cases/     orchestration against ports; ports/ holds the port types
  infra/         adapters: the Graph library, the conversion child process, Bun filesystem,
                 Winston, stdin, stdout
  presenter/     pure renderers, handed to the use cases through a port
  composition/   option parsing, configuration, dependency wiring
  test-helpers/  hand-written fakes and builders
  main.ts        entry point, the one top-level catch
```

## Verify

In a clone, after `bun install`, this command shows that the CLI starts. CI runs it on each pull
request and push with `scripts/check-docs.sh`, so a command here that stops working turns CI red.

```bash
bun run sync --help
```
