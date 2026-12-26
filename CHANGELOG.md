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

### Changed

- **A site named alone in a run with `--yes` gives all its libraries**, as it does beside another source. Before, the run asked
  which ones to take, nobody answered, and nothing was copied.
- A run that stops because nothing has the name of `--team`, `--todo-list`, `--notebook`, `--plan`, `--group-id` or `--lists`
  now says how to see the right names.
- **The board of a plan counts the cards that it shows.** After a prune, `tasks` in `_board.md` still had the number from
  before. Now it is the number of the cards that are left, and a board with none says `_No tasks._`.
- **A run that was cut off no longer blocks the knowledge base after a restart of the computer.** `.sync.lock` holds the
  id of its process, and the computer can give that id to another program. Then each run ended with exit code 4. The
  file now also holds the start of the process (`process`) and a short code for its computer and container (`where`), so
  the next run in the same place sees that it is another program and goes on. In doubt the lock stays.
  A lock of 0.3.0 does not hold them: delete such a file by hand if it stays.
- Two computers, or two containers, that share one knowledge base no longer write at the same time. A run moves the time of
  its lock while it works. A run in another place waits for up to 5 minutes, and takes the lock only when this time stands still.
  A computer that slept in the middle of its run, and lost its lock, writes nothing more and stops with exit code 4.
- Two runs that start at the same moment after a run that was cut off no longer both write: only one of them gets the lock.
- **After a stopped run, the change file names the older version again.** Before, when a run was stopped after it moved a
  note to `_archive/` and before it saved its state, the next row of that note had no `archive_path`, and a note that
  could not be written again stayed away from its place. Now the next run finds the copy in `_archive/`, names it, and
  puts it back when the new version does not come.
- **If you made your copy with 0.3.0, a source can be missing from it, and nobody told you.** This happened when
  Microsoft 365 was busy during the first copy. 0.3.0 did not keep what you chose, so this version cannot see each such
  hole. Do this one time: run the same command as for your first copy again, or choose the same sources again. It
  brings what is missing, and does not copy again what is there. A site or a team with nothing in the copy is named by
  each `update`, with what to do; if it has only one library or channel, the update takes it.
- **A list of sites that came without a part is no longer taken as the whole list.** With `--sites all`, a site that
  only the refused part names was missing for good. Now the question stays open until the list came whole. The picker
  says when a list can be short, and a short list does not replace a longer stored one.
- **A chat that Teams refuses for some time is no longer given up.** Before, a chat whose messages could not be read
  in three runs in a row (too many requests, no answer, or a sign-in that is not valid) was not asked for again until
  it had a new message, and its unread messages were missing. Now each run asks again and names the chat as
  failed, with exit code 3, until its messages come. A long chat arrives too when Teams refuses some of the requests. If you used 0.3.0, you have nothing to do: the first run of
  this version reads the chats that 0.3.0 gave up.
- **An item that failed three times is tried again one time a day.** Before, a document, a mail thread, a post, a
  notebook page or an event that Microsoft 365 did not give in three runs was missing until it changed at the source.
  Now a run asks for it one time a day until it arrives. A file that cannot be converted still waits for a change.
  If you used 0.3.0, you have nothing to do: the first run asks again for what 0.3.0 gave up. It finds a file of a mail
  or of a group inbox thread by the card of the file, which holds the reason. Two cases do not come back by themselves.
  A mail or a post whose list of files, or whose list of links, was refused has no card: the first run finds it only
  when the `problems.jsonl` of that day is still in `_runs/`. Else its files come when the thread gets a new message,
  or, for a mail, with `ask-marcel-office-sync get` and its address. A document waits until somebody changes it, if
  ask-marcel-office-sync could not convert it. When Microsoft 365 is busy for three such items of one source in a row,
  the run stops these tries for that source, and the next run goes on. Each document library of a site counts for
  itself.
- **A mail, a group inbox post or an event with many files gets all of them.** 0.3.0 read only the first page of a list
  of files, and said nothing of the rest. This version reads each page. The first run after the update repairs your
  copy, one time. Microsoft does not say how long a page of these lists is. For mail, its smallest default page is 10, so
  the run reads again each thread that has a mail or a post with 10 files or more. The pictures inside its texts count
  too. For an event it reads the list again when the copy holds at least one of its files, and the files only when one
  is missing. Three cases cannot be known from the copy: a list that was cut before the tenth file, a mail whose list
  held a file that 0.3.0 left out because its name is a machine id, and an event whose first page held only pictures and
  archives. Their files come when the thread or the event changes.
- **A picture inside a mail that does not come keeps one card.** Before, each new try gave its card another name and
  put the card of the try before under `_archive/`. Now the card stays until the picture comes. A picture that 0.3.0
  gave up, and that is still refused at the first run of this version, changes its card one last time.
- **A Planner task that Microsoft 365 refuses for some time costs one question a day.** Before, each run asked for it
  again with all the waits, and after three runs it said nothing. Now a task that failed in three runs is asked for one
  time a day, with no wait, and named on each day that refuses it. Its note comes when Microsoft 365 answers.
- **A thread of a group inbox that never arrived costs one question a day.** Before, a thread that failed in three runs
  was asked for in every run when no newer thread was in the copy. Each of these runs ended with exit code 3, and its
  problem file did not name the thread. Now the thread is asked for one time a day and named each time, and at once when it has a new post.
- **A meeting that is not in the calendar any more goes to `_archive/`, also when Microsoft 365 never says that it was
  deleted.** This happens when it could not be read in three runs, and Microsoft 365 answers on a later day that it
  does not have it.
- **One mail folder that Microsoft 365 refuses no longer stops the whole mailbox.** Now the mail of the other folders
  comes, the refused folder is named as failed in each run, and its mail comes when it answers. When every folder is
  refused, the mailbox itself is named as failed, one time in a run. When Microsoft 365 refuses the list of the folders
  inside a folder, the run names that folder, and still reads the folders inside it that it knows. The folders that a
  busy run did not ask for are the first ones of the next run.
- **An event or a channel post that was deleted while the first copy was not complete goes to `_archive/`.** Before, its
  note stayed for ever, because Microsoft 365 names a deleted item only after the first complete read. Now such a
  read is compared with the copy, and ask-marcel-office-sync asks for each item that is not in it before the note moves.
- **A new mail conversation is no longer lost when Microsoft refuses its headers.** Before, the run said nothing, ended
  with exit code 0, and the mail was missing until a new message arrived in that conversation. Now the run names the
  conversation as failed, with exit code 3, and each next run asks for it again until it is filed. A message that
  Microsoft 365 does not find is asked for one more time in the next run, before it counts as deleted.
- **The first update repairs older notes that lack a part, one time.** In libraries, 0.3.0 left out the table of a CSV file
  with more than 50,000 cells, and the quoted earlier mails of a mail that is a file. These files are asked for again, and so
  are those that were attached to a mail, a post or a meeting, or that a mail, a post or a chat linked to. A mail in
  a zip or in a saved mail is read again from your disk, for libraries, mails, group inboxes and chats. If you used 0.3.0,
  you have nothing to do. A line on the screen gives the number, and the change file has no row for them. When this update
  is stopped before its end, the next one finishes the repair. When the disk refuses to save the start of the repair, the
  report names the source as failed, with exit code 3, and the next update does it. A large CSV file
  in a zip or in a saved mail is not read again: it is on your disk in full, and its note says so in plain words.
- **A saved mail (`.eml`) keeps each text file that it carried**, for example a `.csv`, a `.txt`, an `.ics` or an `.html` file,
  a second text, and a second file of the same name. Before, they were missing without a word. The first update asks one time for each
  saved mail of a library, a mail, a post or a chat again.
- **A saved mail (`.eml`) keeps the first paragraph of a part that came with no header lines.** Before, it was
  missing without a word. Most mail programs write those lines.
- **A zip that a saved mail carried has a note with the text of each file in it.** Before, that note was empty. A zip that does not
  open has a note that says so. The first update fills the empty notes from your disk.
- **An invitation (`.ics`) in a saved mail has a note as one on any mail**: what it is called, when, where, who was asked and what
  it says. Before, its note held the raw calendar.
- **A note with no text says what is true.** It says that the file is empty, or that nothing could be read from it and where to open
  it. Before, some notes were blank, and others named a file beside the note that was not there. Notes that you have stay as they are.
- **The note of a saved mail (`.eml`) in a library names each file that the mail carried**, as on a mail. Both say now which of them
  could not be read, and why: a password, an empty file, or a file that did not come whole.
- **The note of a saved mail (`.eml`) that is written in HTML only can be read now.** Before, it held the raw HTML. The first
  update repairs those that you have.
- **The first update after 0.3.0 looks one time for mail that 0.3.0 did not copy.** It reads the list of the whole
  mailbox, with one question to Microsoft 365 for 100 messages, and files each conversation that is missing. It does
  not write again the mail that is there. A line on the screen says how many conversations were missing. A run that is
  stopped goes on in the next one, and a folder that Microsoft 365 refuses is named as failed and read again.
- **An attachment that Microsoft 365 gives only in part is named, and is asked for again.** Before, a refused text of a
  PDF gave a card with the false sentence "This PDF carries no text layer", and refused pictures of a Word or Excel
  file, or pages of a scanned PDF, were missing with no word in the report. Now the report names the file as failed, its
  card says what is missing, and the next runs ask for it again. A PDF that has no text keeps its sentence. This is
  for the attachments of mails and of group inbox posts. A card that has the whole text of its file is not replaced by
  one that has less. A PDF that 0.3.0 gave the false sentence, also above pictures of its pages, gets its text when its
  conversation is written again.
- The card of a PDF attachment that a password closes says "This PDF is protected by a password". Before, it said that the
  PDF carries no text layer. The PDF stays beside its card, and a card of an older version is put right when its
  conversation is written again.
- **The card of an attachment gets no more second heading.** Before, each time a conversation was written again, for
  an answer for example, the card of each file got one more heading above its text. A card that has more than one is
  right again when its conversation is written the next time.
- The note of a file inside an attached zip or saved mail has the day and the sender of the mail that brought it. Before,
  it could have those of the last mail of the conversation. A note that exists keeps its old values: it is not
  written again for this.
- A picture in the text of a mail or a post is shown by its whole name, also when Microsoft 365 did not give the names
  to the converter. Before, `pic.png` could be shown as `pic`.
- **A day of a chat that the disk refused is no longer lost.** Before, when the note of one day could not be written
  (for example, the file was open in another program) and a later day of the same chat was, no run wrote the
  first one any more, and only the first run named it. Now each run names the day until it is written, also
  after three runs. A day that 0.3.0 lost this way does not come back by itself.
- **A Word or PowerPoint file that a password closes is named as such**, in a library, a mail, a group post and behind a
  link, as an Excel file already was. It is left out and not tried again until somebody changes it. Before, it was
  named as a failed or a damaged file. An old `.doc` with a password gave a note full of unreadable signs. Such a note
  of an older version stays until the file changes at the source. The note of a file on a mail or on a group inbox post does
  not change any more: delete it by hand if you do not want it.
- `_members.md` never holds only a part of the owners of a site. When Microsoft 365 refuses a part of that list, the
  page of the last run stays.
- **A person whom Microsoft 365 gives without a name is no longer left out** of `_members.md` or of the members in the note
  of a chat. The mail address stands in place of the name, or the id when there is none. An attendee of a meeting with
  a name and no address is listed too. A chat day or a meeting that is already written gets this when it is written again.
- A picture in a post of a Teams channel, which is not copied, now says `[image: a picture is in this post, open it in Teams]`.
  Before, the note named an option that this tool does not have. A post that is already written gets this when it is
  written again.
- **A mail that is a file keeps the earlier mails that it quotes.** This is for a mail attached to a mail, a post or a
  meeting, for an Outlook file (`.msg`), and for a mail inside a zip or a saved mail. Before, the note had one line in
  place of them, and the report said nothing.
- **A sheet that is too large for a note is named in the report.** This is for a sheet of more than 50,000 cells. Before,
  only its note said that it is missing. The original of a CSV of that size is now kept beside its note, as a workbook always
  was: before, its table was nowhere in the copy.
- **What a note leaves out of a file is said in plain words.** This is for a sheet of more than 50,000 cells, and for a
  picture, an old PowerPoint file or a scanned PDF inside a zip or a saved mail. Before, the note named options and commands
  that this tool does not have. A note that is already written gets this when it is written again.
- **The comments, headers, footers and deleted tracked text of an Office file are in more notes.** A note of a library or of
  a mail always had them. Now they are also in the note of a file in a group inbox post, in a zip and in a saved mail. A note
  that is already written gets this when the file changes.
- **A Word file (`.docx`, `.docm`, `.doc`) stays beside its note.** A note does not hold a chart, a SmartArt drawing, a formula
  or whether a box is ticked, and before only the note was in the copy. This is for new files and for files that change, in a
  library, behind a link, and on a mail, a group inbox post or a chat message. The copy gets larger. A file that
  is already copied keeps its note alone until it changes: the first update does not download all your Word files. The
  exception: when the first update asks again for a whole mail or meeting because one of its files needs a repair, the Word
  files of that mail or meeting get their originals too. Not kept are a file that a password closes, a damaged file, and a
  file inside an Outlook file (`.msg`) or inside a mail that is attached to another mail. When Microsoft refuses the file
  itself, the note comes and the next run asks for the file again.
- **The report says what to do when a file of the copy is open in another program.** Before, it gave only the code of the
  disk (`EBUSY`). Close the file, and a later run brings the new version.
- **A meeting keeps the Word files, the workbooks and the large CSV files that it carries.** Before, only their notes were in
  the copy, and the note of a large sheet named a file that was not there. This is for new events and for events that change.
  A meeting that the first update writes again, because the copy lacks a file of it or a part of one, gets its old Word files
  and workbooks too.
  A PDF on a meeting still gives only its text, and a picture or a zip on a meeting is still left out and named in the report.
- **The note of a calendar file (`.ics`) has more of what a person wrote in it.** Now it also gives the description, the link,
  the attachments, the comments, the categories, the length, the days that a series leaves out and the tasks. Before, they
  were missing without a word, and the file is not kept. When the mail or the event that brought it surely has the
  same text, the note says so and does not give it again. A note that is already written gets this when
  the file changes, or when the first update asks again for the whole mail or meeting that it came with.
- **The note of a web page over 1 MB says what it lacks.** Such a page is too large to keep its form, so the addresses of
  its links and the texts of its pictures are not in the note. Before, nothing said so. A page inside an Outlook file
  (`.msg`) or an attached mail still says nothing. A note that is already written gets the sentence when the file changes.
- **A text file that is not in UTF-8 is read correctly.** Excel and Notepad on Windows also write Windows-1252 and
  UTF-16. Before, an accent in such a CSV or HTML file became `�`, a UTF-16 table became letters with gaps, and a text
  or an XML file was refused. This is for a file by itself, wherever it comes from, and for a file in a saved email
  (`.eml`). A CSV or a text in another set, for example Windows-1251 or GBK, is read as Windows-1252, and its letters
  are then wrong. A file inside a zip, a `.msg` or an attached mail is still read as UTF-8. If you used 0.3.0, the
  first update asks one time again for each CSV and HTML file whose note has such wrong letters, and for each text or XML
  file of a library that 0.3.0 refused, but not for one of a meeting. The notes of a file inside a zip, a `.msg` or an
  attached mail stay as they are.
- **The repairs of the first update keep what you wrote into a note.** This is for all of them: large tables, quoted
  mails, saved mails, wrong letters, refused texts, and a wrong day of a Planner task. Each old note that a repair writes
  over is copied to `_archive/` first, also when you wrote nothing into it, since 0.3.0 did not keep what it had written.
  The report says how many, and where. Lines that you added below the end of
  the text also go into the new note, but only until the next time that the note is written, for example because its
  source changed. The copy stays in `_archive/` until a prune deletes that day of the archive. When the disk refuses to
  give the old note, or to save its copy, the note stays as it is, the report names it, and the next run tries again.
  The prune of the run that writes the note never deletes its only copy, also when the run works past midnight. A repair
  that needs more than one day keeps your words in each of its tries.
- **An ordinary `update` keeps what you wrote into a note too.** When a mail, a meeting, a plan, a page of a notebook, a
  SharePoint list or a person changes at its source, the note is written again. If you wrote in the old note, a copy of it
  goes to `_archive/` first. Before, it was written over with no copy. The new note does not have your words: take them
  from the copy, or keep your remarks in a file of your own.
- **A file that you changed in the copy goes to `_archive/` before a new one takes its place.** This is for each file that
  is not a note: a Word file, a workbook, a CSV, a PDF, a zip or a picture, from a mail, a chat, a meeting or a library, or
  from `get`. Before, only a new version of a file in a library did that, and all others were written over with no copy.
  The report counts these copies apart from the notes. They need room on the disk.
- **A note that the disk does not give is not written over.** Before, when the disk refused to give a note for a moment,
  for example because another program held it open, an update could take it for an empty one and write over it. The
  words that somebody had written in it were lost, and a card with all its pictures could be replaced by one that lacks
  some. Now such a file stays as it is for the whole run, whatever the reason of the write is. The failure is reported,
  and a later run writes the note.
- **A Planner card that shows a person by an id keeps your words when it gets the name.** Before, the card and the board
  of its plan were written over with no copy, although nothing had changed in Planner. Now a copy of each one in which
  somebody wrote goes to `_archive/` first.
- **A mail with a saved email (`.eml`) keeps its card when the disk refuses one write.** Before, a full disk could lose
  the note of that saved email for good, with no word in the report. Now the report names it, and the next run writes
  it.
- **A picture of a notebook page that Microsoft 365 refuses is named, and is asked for again.** Before, the note kept an
  address in place of the picture for good, with no word in the report. Now the note says under its title how many
  pictures are missing and why, the report names the page as failed, and the next runs ask for it again. A picture with no access, or that
  is not found, on three days is not asked for after that. A note does not lose a picture that it has. This is
  for your own notebooks. A page that 0.3.0 wrote in this way is written again when somebody changes it.
- **A PDF of a library, or one that a message links to, stays also when a password closes it.** Its note says so. Before,
  the PDF of a library was on the disk with no note and was not in the state. Such a PDF of an older version gets its note
  in the next run, with about three calls for each one.
- **A linked file that Microsoft 365 gives only in part is named, and is asked for again.** Before, refused pictures of a
  workbook, or refused pages of a scanned PDF, were missing with no word in the report. This is for the files that
  mails, group inbox posts and chats point at.
- **A damaged PDF is no longer downloaded again and again.** Its note says that the file seems to be damaged, and not that
  it carries no text layer. The report names it one time, and its text comes when somebody changes the file.
- **A good copy goes to `_archive/` before a version that nobody can read takes its place.** This is for a linked file that
  gets a password, is damaged, becomes too large, or that you can no longer open. Before, its card and its PDF were
  written over. The report says where the earlier version is, for a linked file and for a file of a library.
- A file of a conversation that Microsoft 365 refuses for good has three tries, and then one with each new message. Before,
  each new message started three new tries.
- **A full disk no longer damages the change file or hides a change.** Before, a part of a row could stay in
  `changes.jsonl` with the next row on the same line, and nobody could read either. In a group inbox, a thread whose
  row could not be written could be passed over for good. Now the part is taken back, the source stops, and the next
  run gives each of its changes.
- **The pictures that 0.3.0 left out of workbooks and scanned PDFs come from the files on your disk.** The first run of this
  version looks one time through the files of mails, group inbox posts and chats, and asks Microsoft 365 for nothing. A PDF
  there with a text, with a password, or damaged, gets the true card at the same time. Known limit: a Word attachment that
  0.3.0 left without its pictures cannot be found, because its card does not say so and no copy of the file is kept. If
  you miss such a picture, run `ask-marcel-office-sync get` with the id of the mail. A run that is stopped goes on from
  where it was. The report names a card that the disk refuses three times, and a file larger than 20 MB, whose
  pictures stay in the file: copy it out of the export folder and run `ask-marcel-office-sync get` with the path of the
  copy. A copy of Microsoft 365 that this version makes from its start needs none of this.
- `ask-marcel-office-sync get` says when Microsoft 365 refused the pictures or the scanned pages of the file, in a line on
  stderr. Before, nothing said it.
- **A Planner card no longer shows an id in place of the name of a person for good.** When Microsoft 365 did not give
  a name one time, the card kept the id until the task changed. Now the name is asked for again in the next run, and the
  card is written when the name comes. After three runs, it is asked for one time a day, with no wait. Labels that could not be read no longer go away from the cards,
  and a board that was drawn without them, or that the disk refused, is drawn again by the next run that can.
- **A document in a folder that was moved is no longer left at its old place without a word.** When Microsoft 365 did not
  let the tool read such a document, the note stayed under the old folder name for good. Now the document is named as failed
  under its new path and read again by the next runs. When it can be read, it moves, and only one note stays.
- **`who` in the change file no longer says `other` when it cannot know.** When Microsoft 365 did not say who you are, a
  group post or a mail of your own was marked as written by another person. Now the value is `unknown`, or `me` when the
  mailbox in the copy knows your addresses. In Teams, each channel asks again.
- **A prune after an earlier `--since` day is no longer undone.** While one channel, library or chat could not be read
  back to that day, or the calendar waited for a meeting, each update took the mark of the prune away. A channel or
  library read whole again, a chat with a new message, and the calendar then brought old notes back. Now a day takes the
  mark away one time. A copy that is in this state can get the old notes back one more time, in its first update.
- **A prune no longer deletes what a sync still has to write.** When Microsoft 365 was busy, a new reply in an old mail
  thread could not be written, and a prune in the same run deleted the thread by its old last day. The reply was then
  missing for good, with no word. Now a mail thread, a post, an event or a task that a sync must try again stays until
  it is written, as a group thread, a OneNote page and a library file already did.
- **A run with thousands of chats does not stand still.** After each chat, the whole state of the chats was written
  again, which takes seconds when there are thousands of them. Now the saves take a tenth of the time at most.
  A save that the disk refuses in between is tried again, and when the last one is refused too, the run names the source
  as failed.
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
