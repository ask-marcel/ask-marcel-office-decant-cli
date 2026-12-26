# Changelog

What a person or a program that runs ask-marcel-office-sync has to know about each version. The reason for each
change is in `git log`.

Each version has one section: its number and its date, then `Changes for callers`, what a script or a
reader of `kb/` has to change, or `None`, then what is new. A change that a caller can see adds its
line under `Unreleased` in the same pull request. A release gives that section the number of
`package.json` and its date, and starts a new `Unreleased`.

## Unreleased

Version 0.3.0 could leave something out of your copy and say nothing. This version names what it did not get, asks for
it again, and brings most of what 0.3.0 left out. And it copies a note or a file that you may have changed in the copy to
`_archive/`, before it writes over it.

### How to update from 0.3.0

The three most important points:

- **Stop all runs before you update.**
- **Update each computer that uses the folder.** Do not use 0.3.0 on it any more.
- **If you copied all your sites with 0.3.0, run that first command one more time** after the first `update`. A site can be
  missing, and `update` cannot know it.

And know what happens to your own words and changes:

- When you wrote into a note, or changed a file in the copy, the old one goes to `_archive/<day>/` before a new one takes its
  place. The new one does not have your change. It is safer to keep your remarks in a file of your own.
- **`prune` deletes old notes and files, also those in `_archive/`, with your words and changes in them, and makes no copy.**
- A save of yours can be lost when it comes in the very moment in which the tool writes the same note or file.
- Your files in Microsoft 365 are never touched.

Before the update:

1. **Stop all runs, and each job that starts one, on each computer that uses the folder.** Version 0.3.0 can take the lock
   away from a run of 0.4.0 on another computer or in a container, and then both write at the same time.
2. When no run works any more and the file `kb/.sync.lock` is still there, delete it.
3. Look at your scripts. See `Changes for callers`, above all for exit code 3, for `--people`, and for a flag that a command
   gives two times.
4. Install 0.4.0 on each computer, as the README says under `Install`.

The first update:

1. **Run `ask-marcel-office-sync update` one time.** If you use one folder on two computers, do it first on the one that
   knows the time zone of the knowledge base. This run can take longer than the next ones. It looks for mail that 0.3.0
   missed, with one question for 100 messages, asks again for what 0.3.0 gave up, and reads again older files whose note
   lacks a part. If it is stopped before its end, the next one finishes the repair.
2. **The first updates make more copies in `_archive/` than later ones.** Version 0.3.0 did not write down what it had put into
   a note. So each old note that a repair writes over is copied first, also when you wrote nothing into it, and so is a note
   that changes for the first time. In our tests, with nothing deleted in Microsoft 365, the first update of a copy with 5,217
   notes put 74 notes into `_archive/`, 0.2 MB in all, and four small copies got 1 to 54 files. The number follows from the
   notes that the repairs write again, mostly those of attachments, and not from the size of the copy. What was deleted at the
   source goes there too. A second update with no news made none. A file that is not a note gets a copy only when other bytes
   come for it. The screen and the report say how many copies there are, and where.
3. **A source can be missing from a copy that 0.3.0 made**, when Microsoft 365 was busy or refused something in the first
   run. `update` cannot know these gaps, because 0.3.0 did not write them down: it ends with exit code 0 and does not name
   them. To close them, run the command of your first copy again, or choose the same sources again. It does not copy again
   what is there. With the Ask Marcel skill, you need not look for the command: it asks you one time and shows it.
   - With `all`, this also brings what you got access to since. And it brings back each site, plan, notebook, team or group
     inbox, and the lists of a site, whose folder you deleted from the copy by hand. `update` leaves them away, but it
     brings back a To Do list, as 0.3.0 did.
   - If that command gives a flag two times, for example `--team North --team South`, 0.3.0 copied only the last one. Now
     run it one time for each name.
4. **The copy needs more disk space from now on**, because the original of each new or changed Word file is kept.
5. **On Windows, close the files of the copy before each update.** See `Known limits`.

### Changes for callers

- **A Word file (`.docx`, `.docm`, `.doc`) stays beside its note**, in a library, behind a link, and on a mail, a group inbox post
  or a chat message. Before, only the note was in the copy. This is for new and changed files: the first update does not
  download all your Word files. Only when it asks again for a whole mail or meeting because one of its files needs a repair, the
  Word files of that mail or meeting come too. The copy needs more disk space. Not kept are a file with a password, a damaged
  file, and a file inside an Outlook file (`.msg`) or inside a mail that is attached to another mail.
- **A meeting keeps its Word files, its workbooks and its large CSV files.** Before, only their notes were in the copy. This is
  for new meetings and for meetings that change. A large CSV file comes for older meetings too, and so do the Word files and
  workbooks of a meeting that the first update writes again.
- **Exit code 3 comes more often**, because a run now names what it did not get:
  - Until everything you chose is in the copy, each run ends with 3 and prints `the first copy is not complete: ` with the
    names. A refused source no longer stops the sources after it. A run in which you chose only one source still ends
    with 1 when that source is refused.
  - A note or a file that could not be copied before a new one takes its place, or a page of the tool that could not be drawn,
    ends the run with 3.
  - A run that could not write its `problems.jsonl` ends with 3. `kb/.last-update.json` then has `"problems": "unwritten"`.
- **`update` no longer refreshes the people directory**, because it cost one call for each person in each run. The pages
  stay as they are. To refresh them, run `ask-marcel-office-sync --people`, `update --people` or `update --only people`.
  `all` in the picker does not take the directory.
- **A flag that takes one value is refused when a command gives it more than once**, with exit code 2, and so is
  `--site-id` beside `--site-url`. Before, one of the two was lost without a word.
- **A site named alone in a run with `--yes` gives all its libraries.** Before, nothing was copied.
- **New lines in the output**: `start: `, `wait: `, `still: `, `busy: ` and `stop: ` say where a run stands, and
  `warning: ` names a time zone that the computer does not know. Find each line by its start.
- **New file `kb/.chosen-sources.json`**: what you chose and is not in the copy yet. Its form is in
  `docs/chosen-sources-file.md`.
- **New files `.note-texts.json`** in the folder of each source, in `kb/` and in `kb/Picked/`. They hold a short code of the
  last content that the tool wrote into each note and each file. When one is lost, there are more copies, never fewer. If you
  keep the copy in git, add `.note-texts.json` to `.gitignore`.
- **More files under `_archive/<day>/`**: a copy of each note in which somebody may have written, and of each other file that
  somebody may have changed, before a new one takes its place. The screen and the report say how many, and where. They count
  notes and other files apart. The copies need room on the disk.
- **`prune` says that it deletes what you wrote into the notes**, also in a dry run.
- **New fields**: `folder_role` in `Mailbox/_meta/messages.jsonl` (`deleted`, `junk` or empty); `chat_id`, `team_id` and
  `channel_id` in the lines of `problems.jsonl` for a full chat or channel, so two with one name give two lines.
- **`who` in the change file can be `unknown`**, when Microsoft 365 did not say who you are. Before, it said `other`.
- **A `no-access` row can come for each kind of source**, one time, on the third day of a refusal. A refused channel
  gives a `failed` row and exit code 3 on the two days before.
- **A calendar event whose note cannot be written is named by its subject** in the report and in `problems.jsonl`, and no
  longer by its Microsoft id.
- **The completed day of a Planner task is counted in the zone of the knowledge base**, not in UTC. The first update
  writes the notes with a wrong day again, with no row in the change file.
- **After a change of the time zone, the heading of a chat message can have a day before its hour**:
  `### 2026-12-22 23:40 · <name>`.
- **Chats that were filed in a zone the computer does not know stop**, and the other sources go on. The run says what to do.

### Repaired: what was missing, and nobody said it

**Comes by itself with the first update:**

- Mail conversations whose headers Microsoft 365 refused one time.
- Mail folders after the first 200, To Do lists after the first 200, groups after the first 100, and what stood after the
  first page of posts, list columns, plans and notebooks.
- Chats, events, posts, notebook pages and conversations that 0.3.0 gave up after three tries. A document comes back when
  Microsoft 365 was the cause, and not the file.
- Files of a mail or a group conversation that 0.3.0 gave up after three tries.
- Mails, group posts and events with many files: 0.3.0 read only the first page of the list of files.
- Pictures of workbooks and scanned PDFs from mails, group posts and chats. They come from the files on your disk.
- The true note of a PDF on a mail, a group post or a chat: its text, that a password closes it, or that it is damaged. Before, the
  note could say that the PDF carries no text layer.
- The note of an invitation (`.ics`) inside a saved mail, which was the raw calendar.
- The table of a CSV with more than 50,000 cells: the original stands beside its note now, also for a meeting.
- The earlier mails that a mail quotes, when that mail is a file (`.msg`, `.eml`, attached, or inside a zip or a saved mail).
- The text files inside a saved mail (`.eml`), and the note of a saved mail that is written in HTML only, which was raw HTML.
- The first paragraph of a part of a saved mail (`.eml`) that came with no header lines.
- The note of a zip that a saved mail carried. It was empty.
- CSV and HTML files in an old character set (Windows-1252, or a CSV in UTF-16): the accents are right now.
- PDFs of a library that a password closes: they get a note that says so.
- Text and XML files of a library that 0.3.0 refused. Such a file of a meeting comes only when the meeting changes.

**The first update writes some notes again although nothing changed at the source**: large tables, cut quoted mails, saved mails,
wrong letters, refused texts, a wrong day of a Planner task, and a Planner card that shows a person by an id. Each old note that
such a repair writes over first goes to `_archive/<day>/`, also when you wrote nothing into it. Later tries of a repair keep your
words in the same way. It does not matter where your words are: in the text, in the head, in the title or inside a tag of a web
page. Lines below the end of the text also go into the new note, when they cannot be taken for a line of the file, but not for good:
the next time that the note is written, for example because its source changed, they are gone from it. The copy stays in `_archive/`
until a prune deletes that day of the archive. A note that the disk does not give, in a repair or in any other run, is not written
over: it stays as it is, the report names it, and a later run writes it. The same holds when the copy cannot be saved.

**An ordinary update keeps your words too.** When something changes at its source, for example a mail, a meeting, a plan, a page
of a notebook, a list or a person, the note is written again with the new text. When you wrote in the old one, a copy of it first
goes to `_archive/<day>/`. Before, your words were gone, also in the notes of files that had not changed themselves, when their
thread or meeting got something new. This holds for every note and for the pages that the tool draws, such as `_index.md` and
`_board.md`. In doubt there is a copy. The new note does not have your words: take them from the copy, or keep your remarks in a
file of your own. When the disk refuses the copy, the note stays as it is, the report names it, and the next run tries again.

**A file that you changed in the copy is kept too**: a Word file, a workbook, a CSV, a PDF, a zip or a picture, from a mail, a group
post, a chat, a meeting or a library, or from `get`. It goes to `_archive/<day>/`, byte for byte, before a new one takes its place.
Before, only a new version of a file in a library did that, and all others were written over with no copy. When the disk refuses the
copy, your file stays, the report names it, and the next run tries again.

**No longer happens:**

- A source, a site, a mail folder, a library or a channel that is refused one time was never asked for again.
- A linked file, a picture, the pages of a PDF or the replies of a post were missing with no word. Now the report names
  them, and later runs ask again. A linked file with no access is asked for on two more days.
- An empty answer of Microsoft 365 took the place of good text.
- An unreadable new version of a linked file (a password, damage, too large) took the place of the good one. Now the good
  one goes to `_archive/`.
- A day of a chat that the disk refused was lost, and the first day of `--since` was written only one time.
- A stopped update, or one that could not save its record, left new notes that the record did not name. What you then wrote
  into such a note was lost in the next run. Now that run puts a copy of the note into `_archive/` before it writes over it.
- A chat message that Teams gave late, with a time on the day before the last filed day, was left out.
- A prune deleted a conversation, an event or a task that a sync still had to write, or the files of a library to which a
  group inbox links, when the record of that inbox could not be read.
- The board of a plan or the org chart was missing or old after a stopped run, until something changed again.
- With little free memory, the system could end an update at a large file. The file was not named, and the sources after it were
  not reached. A test with a PDF of 49 MB and a limit of 2 GB showed it, on day after day. Version 0.3.0 has the same fault. A
  large file needs far less memory now: with the same limit, this update comes to its end, and it takes less than 1 GB.
- A full disk could lose the note of a saved mail (`.eml`) for good. A stopped run could put a second copy of a done To Do task
  into `_archive/`.
- `update --prune-older-than <days>` with only a new number forgot the sources and folders that you had told it to leave out, and
  pruned them in the same run. Now the list stays until you change it, and `prune --older-than` follows it too.
  `--prune-older-than off` still takes everything away.
- Settings that could not be read, or were damaged, or had a typing error in the list of what a prune leaves out, were passed over.
  Now each command stops before it changes anything, and names the file and the reason.
- After a prune, notes that it deleted could come back in later updates, when somebody had once given an earlier `--since` day
  and one channel, library or chat could not be read back to that day.
- A stopped run or a full disk could lose a problem, damage a row of the change file, or leave out its `archive_path`.
- A change of the time zone could leave a chat message only in `_archive/`, or in two notes.
- The state of a source that could not be read, for example because the disk refused it, counted as no state, and the source
  started again from nothing. Now that source stops and is named, and the others go on. A damaged state goes to `_archive/`,
  and its source is read again whole. A new file is written through to the disk before it takes the place of the old one.
- Two sources with one name were written into the same folder: two group inboxes, To Do lists, Teams, plans or lists of sites, and
  a site or a notebook when the record of the first one was empty. Now each one has a folder of its own, for example
  `To Do/Tasks-4f1c09ab/`, and the report names the new folder one time. The first update separates two Teams that 0.3.0 mixed. The
  notes of the second Team that are in the old folder also stay there. A missing group inbox, To Do list, plan or list of a site
  comes when you choose it again. No note is deleted.
- After the knowledge base moved to another folder, a prune did not delete the old days of the chats, and an earlier
  version of a day was not kept.
- An event or a post that was deleted while the first copy was not complete kept its note for ever.
- A document in a renamed folder could stay at its old place.
- An all-day event on the first day of `--since` was left out in a zone west of UTC.

### Changed

- **A busy Microsoft 365 does not hold up the whole run.** Before, a run waited as long as Microsoft 365 asked, with no
  limit and no word. Now a source goes on while good answers come between the waits. One that gets none for ten minutes,
  or is asked for waits of more than five minutes, is named as failed. What is saved stays, the other sources go on, and
  the next run continues.
- **The output says where a run stands.** It gives a line when a source starts (`start: `), when a wait is longer than
  ten seconds (`wait: `) or too long to make (`busy: `), and when a source has to stop (`stop: `), with the time and the
  kind of source only. A source that works for long gives a line each five minutes (`still: `).
- **A record that cannot be read no longer makes a source start from nothing.** When another program held the
  `.sync-state.json` of a source open, or you had no right to read it, 0.3.0 took it for missing: it read the source
  whole, wrote the record over, or `update` left the source out without a word. Now the source stays as it is, the file
  and the reason are named, the exit code is 3, and the next run tries again. Settings that cannot be read, or that
  are damaged, stop each command before it changes anything: before, `prune --older-than` went on without what the settings
  leave out, and could count the days in another time zone. The same is true for a kept prune value with a typing error, for
  example `"pruneSkip": ["mailbx"]`: before, it was passed over, and the prune deleted what it was to leave out.
  `prune --older-than` now follows the kept `pruneSkip` and `pruneKeepFolders` also when `pruneDays` is gone from the settings.
  `update --prune-older-than <days>` keeps them too: before, a new number without `--prune-skip` dropped the kept list, and the
  same run pruned those sources. Only what you name again changes, and `--prune-older-than off` still takes everything away.
  A report or an agenda that cannot be read is not written over.
  A prune keeps the files of a library while the record of a group inbox cannot be read or is damaged, since a thread can link
  to them: before, it did not look at that group inbox and deleted them.
- **A damaged record no longer loses anything without a word.** When a `.sync-state.json` was empty or cut off, 0.3.0
  forgot what it had copied and read only what was new. Now the damaged file goes to `_archive/`, the whole source is
  read again, and the report says so. Known limits: a note that a prune deleted can come back, and a note of something
  deleted at the source since then stays. When nothing says any more which source a folder is of, `update` names it
  until you choose the source again. See the README.
- **Two sources with one name no longer write into the same folder.** When the record of the first site or notebook of a
  name was empty, the second one was written into its folder. The second group inbox, To Do list, Team, plan or lists of a
  name was always mixed with the first, or took its place. Now each one has a folder of its own, for example
  `To Do/Tasks-4f1c09ab/`, and the report names the new folder one time. Names that differ in capitals only count as one
  name. The first run finds two Teams that 0.3.0 mixed and separates them; no note is deleted. If you chose two group
  inboxes, To Do lists, plans or lists of sites with one name before, choose the missing one again. A prune finds each of them.
- **The board of a plan and the org chart are drawn again after a run that was stopped.** Before, a run that was killed
  after its last note and before the page left the page missing or old until something changed again.
- **A run that stops part way no longer loses a problem.** Before, an item that you cannot open, or that was given up,
  was saved as done, and when the run stopped after it (a full disk, a sign-in that ended, a killed run) no
  `problems.jsonl` named it, in this run or a later one. Now its row is in the file before the item is saved, and
  `kb/_sync-report.md` names it too when the source stops. The line on the screen that says how many files of an older
  version were read again comes too when the source stops, since no later run says it.
- A chat message that Teams gives late, with a time on the day before the last filed day, is now filed. Before, it was
  left out. This works in each time zone, also west of UTC.
- **The first day of `--since` stays up to date in the chats.** Before, the note of that day was written one time only:
  a message of the afternoon did not come after a run in the morning, and a picture that failed one time stayed
  "picture not saved".
- **The chats follow a knowledge base that you move or copy to another folder.** Before, the list of the chats kept the
  address of the old folder. `--prune-older-than` then said that it deleted old days, but their notes stayed, and the
  run ended with exit code 3. A day that changed was written over, with no earlier version in `_archive/`. Now the
  first run in the new folder corrects the list, also when 0.3.0 ran there before. It never changes the old folder. An
  old note that a prune of 0.3.0 left in the new folder stays there: delete it by hand if you do not want it.
- **A time zone that the computer does not know is no longer replaced without a word.** For a wrong value in
  `.sync-settings.json`, the run prints a line that starts with `warning: `, with the value and the zone it uses, and
  goes on.
- **Chats that were filed in a zone the computer does not know stop.** Before, their days were counted in UTC, and a
  message could stand in two notes or in none. The run names the chats as failed, with the zone and what to do, and goes
  on with the other sources. This works when the chats keep the name of their zone, and chats of 0.3.0 or older do not.
  So run this version one time on a computer that knows the zone, before you use the folder on another computer.
- **An empty answer of Microsoft 365 no longer takes the place of good text.** Sometimes Microsoft 365 says that a read
  went well and sends 0 bytes. Before, the note of such a document, or of a notebook page, was written without its
  words, a PDF or a picture of a chat was saved with nothing in it, and the run ended with exit code 0. Now this is a
  read that failed: the note and the files stay as they are, the run names the item, and a later run asks
  again. A document that is really empty, and a notebook page with nothing on it, are written as before. A document
  that comes shorter than its size is asked for a second time, but not a text that lacks only its byte order mark. What 0.3.0 wrote without its words comes back when
  the document or the page changes.
- **Each list of Microsoft 365 is read to its last page.** Before, only the first page of some lists was read, and
  the rest was missing without a word: the mail folders after the first 200 of the mailbox or of one folder, with all
  of their mail, the groups after the first 100, and attachments, posts of a group thread, columns of a list, plans
  and notebooks when Microsoft 365 gives them on more than one page. The first run of this version reads them. A page
  that is refused now fails the read, which is named and done again. When only the replies of one post, or the steps
  of one task, are refused, that post or task alone fails, and the others are filed.
- **A Teams post is never filed without its replies.** Before, when Microsoft 365 refused the replies of a post in one
  run, the post was filed without them, and nobody was told. Now the post is named as failed and asked for again, and a
  post that is in the copy keeps its note until then. A post with more than 500 replies says in its note and in the
  report that only the 500 newest ones are there.
- **A linked SharePoint file that does not come is named.** Before, when Microsoft 365 refused a link in a mail or in a
  post of a group, the file was missing without a word. Now it is named as failed and asked for again. A link that
  never opens (no access, deleted, another organization) is named one time, with the reason, and so are the links
  of a message after the first 25. A link into another organization says so, in a chat too: it does not tell you to sign
  in, and it does not hold up the run.
- **A linked file with no access is asked for on two more days.** One refusal can be wrong. A file that is linked in a mail,
  in a post of a group or in a chat, and that Microsoft 365 refuses or does not find, is named one time and asked for
  one time on each of the next two days. After that, only when its note is written again. A copy that came before stays.
  A file that 0.3.0 named as no access gets one more try. A chat file whose link itself was refused under 0.3.0 does not:
  it comes only when its note is written again.
- An all-day event on the first day of `--since` is no longer left out in a zone west of UTC.
- **A calendar event whose note cannot be written is named by its subject** in `_sync-report.md` and `problems.jsonl`.
  Before, both gave its long Microsoft id. An event with no subject is named as its note is: `event` and the id.
- **A change of the time zone loses no chat message.** The known limit of 0.3.0 is gone: after a change in
  either direction, each chat message is in one current note. When the old zone cannot be written down with the
  chats, the run stops before it writes anything. A message that 0.3.0 left in `_archive/` only stays there.
- **Both names of a time zone work.** Some zones have an old and a present name, such as `Asia/Calcutta` and
  `Asia/Kolkata`, and a Mac can know another one than Windows and Linux. `--timezone` takes both on each system, and a
  knowledge base that is used on two systems does not change its zone.
- When the first run after the change of the name was killed between the move of `.decant.json` and its notice,
  the next run writes the notice, so a forgotten `decant update` stops. A knowledge base that never had a
  `.decant.json` gets this small file too.
- **A list of chats that Teams cuts short is named as failed**, with exit code 3, when a chat that you follow can be
  missing. Before, the run said nothing. While the list stays cut, it is named one time, and after that only in the log,
  until you begin to follow all chats.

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
- The Microsoft 365 libraries are those of `ask-marcel-office-cli` 3.2.0. With no sign-in program on the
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
