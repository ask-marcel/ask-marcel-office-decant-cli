# Changelog

What a person or a program that runs ask-marcel-office-sync has to know about each version. The reason for each
change is in `git log`.

Each version has one section: its number and its date, then `Changes for callers`, what a script or a
reader of `kb/` has to change, or `None`, then what is new. A change that a caller can see adds its
line under `Unreleased` in the same pull request. A release gives that section the number of
`package.json` and its date, and starts a new `Unreleased`.

## Unreleased

### Changes for callers

None.

## 0.4.0 (2026-12-26)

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

- **What failed three times is tried one time a day**, until it arrives, and not only when it changes. A file
  that cannot be converted waits until somebody changes it, and a damaged PDF is no longer downloaded again in each run.
- **A busy Microsoft 365 no longer holds up the whole run.** A source that gets no good answer for ten minutes stops and
  is named as failed. The other sources go on, and the next run continues.
- **Large copies are much faster**, because the state is written less often. A save that the disk refuses in between is tried
  again. When the last one is refused too, the run names the source as failed.
- **The lock.** After a restart of the computer, a lock that a killed run left no longer blocks the next one. Two
  computers or containers that share one folder no longer write at the same time: the second one waits for up to 5 minutes. A
  computer that slept in the middle of its run and lost its lock writes nothing more and stops with exit code 4. Of two runs
  that start at the same moment after a killed run, only one gets the lock.
- A Word, PowerPoint or PDF file with a password is named as such, and not as damaged or as a PDF with no text.
- A picture inside a mail that does not come keeps one card, and a picture is shown by its whole name, such as `pic.png`.
- A file of a conversation that Microsoft 365 refuses for good has three tries, and then one with each new message.
- The card of an attachment gets no more second heading, and a file inside an attached zip or saved mail has the day and
  the sender of its own mail.
- A Planner card shows the name of a person, and not an id, when the name comes later, and it keeps its labels when they cannot be
  read for a moment. The board counts the cards it shows.
- **A mail that is a file keeps the earlier mails that it quotes**: a mail attached to a mail, a post or a meeting, an Outlook
  file (`.msg`), and a mail inside a zip or a saved mail. Before, one line stood in their place, and the report said nothing.
- **A sheet of more than 50,000 cells, which is too large for a note, is named in the report.** The original of a CSV of that
  size is now kept beside its note.
- **Comments, headers, footers and deleted tracked text of an Office file** are now also in its note when the file comes from a
  group post, a zip or a saved mail. A library had them already.
- **The note of a calendar file (`.ics`) has more of what a person wrote in it**: the description, the link, the attachments, the
  comments, the categories, the length, the days that a series leaves out and the tasks. Before, they were missing without a word.
- **A text file in an old character set is read correctly.** Excel and Notepad on Windows often write Windows-1252 or
  UTF-16. Before, accents became `�`, a UTF-16 table had gaps between its letters, and a text or XML file was refused.
- **The note of a saved mail in a library lists the files of the mail**, and says why one of them has no text.
- An empty file says `This file is empty.` in its note, and a note no longer points to a file that is not beside it. An older
  note keeps its old sentence until the file changes.
- The note of a web page over 1 MB says that the addresses of its links and the texts of its pictures are not in it. Inside a
  `.msg` or an attached mail it does not say so.
- What a note leaves out of a file is said in plain words, with no option or command that this tool does not have.
- A person whom Microsoft 365 gives without a name is listed in `_members.md` and in the note of a chat, with the mail address
  or the id. So is an attendee of a meeting who has a name and no address.
- A picture in a post of a Teams channel is not copied, as before. The note now says so in words that help: open the post in
  Teams. A note that exists keeps its old words until its post changes.
- Places that Microsoft 365 refuses while it lists the sites are named, and so is the number of sites that are locked or
  that the search did not find.
- A meeting that is not in the calendar any more goes to `_archive/`, also when Microsoft 365 never says that it was
  deleted.
- A linked file in another organization is named with that reason, and does not hold up the run.
- A list of chats that Teams cuts short is named as failed, when a chat you follow can be missing.
- `_members.md` never holds only a part of the owners of a site.
- `ask-marcel-office-sync get` says when pictures or scanned pages of a file did not come.
- A run that finds nothing with the name you gave says how to see the right names.
- `--timezone` takes the old and the present name of a zone, such as `Asia/Calcutta` and `Asia/Kolkata`.
- The Microsoft 365 libraries are those of `ask-marcel-office-cli` 3.2.0 with one later repair: a large file needs far less memory.

### Known limits

**From 0.3.0, does not come back by itself:**

- A Word attachment without its pictures. Run `ask-marcel-office-sync get` with the id of the mail.
- The files of a mail or a post when Microsoft 365 refused the whole list of its files, and the `problems.jsonl` of that day is
  no longer in `_runs/`. They come with the next new message. For a mail, `ask-marcel-office-sync get` with its address
  puts the mail and all its files in `kb/Picked/`.
- The rest of a list of files that was cut before its tenth file, and of an event whose first page held only pictures and
  archives. They come with the next new message, or when the event changes. We do not know that Microsoft 365 cuts such
  short lists.
- A document or a notebook page that 0.3.0 wrote without its words or pictures: it comes back when somebody changes it.
- A note full of unreadable signs, made from an old `.doc` with a password. In a library it stays until the file
  changes. From a mail it stays for good: do not use it.
- A day of a chat that the disk refused, and a chat message that stands only in `_archive/`.
- A note with "Nothing was read out of it.", which 0.3.0 wrote for a file of a mail, a group inbox or a chat when the disk did not
  give back the text for a moment. The first update does not find such old notes: they stay until the file is read again, for
  example because it changes. A saved mail (`.eml`) outside a meeting is asked for again in any case.
- An old chat note that a prune of 0.3.0 left after you moved the folder: delete it by hand if you do not want it.
- What 0.4.0 newly keeps or puts into a note comes to an old file only when that file changes: the original of a Word file,
  comments, headers, footers and deleted text, and the description of a calendar file. A file on a mail or a group post never
  changes, so its old note stays as it is, also when a new message arrives. The exception: when the first update asks again for a
  whole mail or meeting because one of its files needs a repair, the other files get it too. `ask-marcel-office-sync get` with
  the address of a mail puts the mail and all its files in `kb/Picked/`. A person without a name comes when the note is written
  again.

**In 0.4.0:**

- A chat message that Teams gives late, with a time before the last filed one, comes only with the next new message of
  that chat. One that is more than a day older than the last filed day does not come.
- A post with more than 500 replies has only the 500 newest, and only the first 25 links of a message are followed. The
  report says both.
- When you delete the note of a document by hand, an older version from `_archive/` can stand in its place until the
  document is read the next time.
- If you go back to 0.3.0, it forgets what this version still had to ask for, for example a day of a chat that the disk
  refused.
- A copy of 0.3.0 in which an earlier `--since` day already undid a prune can get the old notes back one more time, in its first
  update.
- When the record of a source is damaged and the source is read again whole, a note that a prune deleted can come back, and a note
  of something deleted at the source since then stays.
- When both record files of a source (`.sync-state.json` and `.sync-cursor.json`) are empty or damaged at the same time, `update`
  names the source and ends with exit code 3 until you choose it again. Its notes stay. If the source has another
  name in Microsoft 365 now, choose it under that name, and move the folder that the message names out of your copy.
- When this happens to a folder in which 0.3.0 mixed two Teams, a new choice alone is not enough. Move that folder out of your
  copy, as the message says, and choose the Teams again: each one is copied new into its own folder. What you wrote into the old
  notes is only in the folder that you moved.
- A source that got a new name in Microsoft 365 and that you choose again is copied a second time under the new name (not a plan).
- **The copy in `_archive/` does not cover everything:**
  - What you save in the short moment between the last look of the tool at a note or a file and its write can be lost. In our
    test this moment was a few thousandths of a second for a note, and up to three hundredths with a copy. A slow disk needs
    longer, and on Windows a note that another program holds open can add almost one second. Version 0.3.0 has the same moment.
  - `prune` deletes old notes and files with your words and changes in them, also the copies in `_archive/`, and makes no copy.
  - The `_sync-report.md` of a source gets no copy, because it only grows. The tables that the tool makes itself, such as
    `_agenda.jsonl`, get none either.
- A note can get a copy that is not needed, for example a file of a mail that you fetch again with `get`. In rare cases such a copy
  holds only a text of the tool itself. The PDF of a presentation can get one copy although nobody changed it, because Microsoft can
  make it with other bytes each time.
- Do not change the values in the head of a note. When you write a word behind `team_id:` in the posts of a Teams channel, `update`
  ends with exit code 3, most often on two days, and names a team that Microsoft does not know. New posts still come, and your word
  is in `_archive/`.
- A stopped run can leave a spare copy, and two computers that share one knowledge base can each make a copy of the same note.
- When the disk does not give the record of a source for a moment, that source waits for the next run, and the run ends with 3.
- A file with no ending that is called `_index`, at the top of a library, has the same place as the page `_index.md` of the tool.
  And a SharePoint list called `_index` or `_board` is not looked through when a repair reads its whole source again.
- With the Ask Marcel skill: on a day on which the disk refuses the copy of a note, the plan has no line about that note, and the
  skill can say that there is nothing new. The report of the sync names the note. The change comes with the next good run.
- In the first update, the screen and the report can say that somebody had written in a note although nobody had. This happens
  when a one-time repair writes a note again whose mail, chat or meeting also changed since the last run of 0.3.0, when
  Microsoft or the disk refuses the file, or when a repair changes the list of files at the top of a note. The note is copied to
  `_archive/`, and nothing is lost.
- A scanned PDF of many pages still needs much memory. An invented one of 20 pages and 21 MB took up to 1.8 GB in an update.
  With a limit of 4 GB, it took 3.3 GB in 0.3.0 and takes 1.7 GB now. A larger scan needs more, so with little free memory
  it could still end an update. We did not test a larger one.
- On Windows, while a Word or Excel file of a library in the copy is open in another program, its new version does not come,
  and its note keeps the old text. The report names the file and says to close it. The old version stays until the new one
  can be written. The next runs try again, and after three tries one time a day.
- A disk that does not let a run change the time of a file cannot protect the folder from a second computer.
- **The note of some files lacks a part, and does not say so.** The repair is planned for the next
  version of `ask-marcel-office-cli`. Until then, open the original in these cases, in Microsoft 365 when it is not in the copy:
  - Word: charts, SmartArt, formulas, whether a box is ticked, text that was moved with tracked changes, and the numbers of
    captions.
  - Old Word files (`.doc`): headers, footers, footnotes, comments and text boxes.
  - PDF: filled form fields, comments, a file inside the PDF, and a scanned page between pages with text.
  - Old PowerPoint files (`.ppt`): speaker notes, hidden slides and comments.
  - PowerPoint charts, and Excel text boxes and chart titles.
  - OpenDocument text: header, footer and the addresses of links. OpenDocument tables and old Excel files (`.xls`): comments.
  - An Outlook file (`.msg`) whose text is only in HTML: its note has no text.
- **Of some files only the note is in the copy**: a file inside a `.msg` or an attached mail, an OpenDocument text (`.odt`), and a
  PDF or a presentation on a meeting. A picture or a zip on a meeting is left out, and the report names it. For these, open the
  file, the mail or the meeting in Microsoft 365.
- A post in a channel only links to its files. They come with the library of the team, when you chose that site.
- A text file inside a zip, a `.msg` or an attached mail is read as UTF-8, so its accents can be wrong. A file in another old
  character set, for example Cyrillic or Chinese, is read as Windows-1252, and its letters are wrong.
- A saved mail (`.eml`) with no header lines at all loses its first paragraph when that paragraph has a line such as
  "Lunch: noon". And header lines that no empty line follows are shown as text.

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
