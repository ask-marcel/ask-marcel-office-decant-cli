import { extensionOf } from './conversion-plan.ts';
import { MAX_CONVERSION_ATTEMPTS } from './retry-policy.ts';

export type ReportEntry = {
  readonly path: string;
  readonly reason: string;
  // For the problem file of the run only: no report shows these. Where the item is (the chat, or the
  // thread note), the day of a chat, the item by itself, the message that shared it, and its link.
  readonly place?: string;
  readonly day?: string;
  readonly item?: string;
  readonly messageId?: string;
  readonly url?: string;
  // The full chat, or the full channel, that the line is about: two chats can have one name.
  readonly chatId?: string;
  readonly teamId?: string;
  readonly channelId?: string;
};

// What one source left behind. Named here rather than beside the use-case that fills it, so both the
// per-source report and the global one draw the same four lists from the same shape.
export type ReportNotes = {
  readonly skipped: ReadonlyArray<ReportEntry>;
  readonly failed: ReadonlyArray<ReportEntry>;
  // Held apart from `failed` because the two promise a reader different things, and one heading
  // covering both would go on saying "next run" about a file no run will pick up again.
  readonly givenUp: ReadonlyArray<ReportEntry>;
  // The part of `givenUp` that ran out of tries in this run, absent when none did. A source's own
  // report is a log of runs, so it names an item once, in the run that gave up on it. The report
  // of the whole run names every item still given up, from `givenUp`, so the list stays current.
  readonly gaveUp?: ReadonlyArray<ReportEntry>;
  readonly archived: ReadonlyArray<ReportEntry>;
  // How many old notes were copied under the archive since somebody had written in them, and where.
  readonly putAside?: string;
  // The command that asks again for what failed, for a source that no later run asks for by itself.
  readonly askAgain?: string;
};

export type ReportRun = ReportNotes & {
  readonly source: string;
  readonly at: string;
  readonly counts: string;
};

// Two different things were both reported as "a kind of file this tool does not read", and neither
// told a reader what to do about it. A sharing notification carries icons named by a machine id with
// no extension at all, so nothing could work out what they were; a recording is a kind we know and
// do not convert. The first is not worth chasing, the second might be, and the line has to say which.
export const unnamedTypeReason = (name: string): string => `no extension on "${name}", so nothing could tell what kind of file it is`;

export const unsupportedReason = (name: string): string => {
  const extension = extensionOf(name);
  return extension === undefined ? unnamedTypeReason(name) : `a .${extension} file, which this tool does not read`;
};

export const PROTECTED_REASON = 'locked with a password, so nothing could be read from it';

// Graph answers 403 for a file the signed-in person cannot open, the browser too: no run of ask-marcel-office-sync
// changes that, only its owner can. So it is left in place with this reason, and not tried again.
export const NO_ACCESS_REASON = 'no access: you cannot open it at the source, ask its owner to share it with you';

// A link into an organization whose files this tool does not read, whether the person is a guest there or not.
export const OTHER_ORGANIZATION_REASON = 'it is in another organization, whose files this tool does not read';

// The file a link led to is no longer there: deleted, moved, or no longer shared by that link.
export const GONE_REASON = 'the link leads to no file: it was deleted or moved at the source, or the link was withdrawn';

// A refused file that came before keeps its text, and nobody may take that for the text of today.
export const withLastRead = (reason: string): string => `${reason}. A copy that came before stays, and it can be older than the file`;

// The same when the link itself was refused: nobody knows which file it leads to, so also not if a copy came.
export const withPerhapsLastRead = (reason: string): string => `${reason}. If a copy came before, it stays, and it can be older than the file`;

// Whether a reason says no access, with or without a word on the copy that stays.
export const saysNoAccess = (reason: string): boolean => reason.startsWith(NO_ACCESS_REASON);

// The library reads the first members of a larger archive and leaves the rest in it; no run reads
// more, so the archive is said once, with what it left, rather than tried again.
export const cutArchiveReason = (read: number, total: number): string =>
  `${total - read} of its ${total} files ${total - read === 1 ? 'stays' : 'stay'} in the archive: the converter read the first ${read}`;

// How much of an archive the library read: the first `read` of its `total` files.
export type ArchiveCut = { readonly read: number; readonly total: number };

// The files after the first `read`: one file, or a range of them.
const keptBack = (cut: ArchiveCut): string => (cut.total === cut.read + 1 ? `file ${cut.total}` : `files ${cut.read + 1} to ${cut.total}`);

// The report line of such an archive, in the list of what was left in place with nothing written. It
// names the files that stay in the archive, and not the archive, whose first files were written.
export const cutArchiveEntry = (path: string, cut: ArchiveCut): ReportEntry => ({
  path: `${path}, ${keptBack(cut)}`,
  reason: `the converter reads the first ${cut.read} files of an archive`,
});

// The report line of a file whose note leaves out a sheet, named the same way: by the sheets.
const largeSheetsEntry = (path: string, sheets: ReadonlyArray<string>): ReportEntry => ({
  path: `${path}, ${sheets.join(', ')}`,
  reason: 'its note was written without it, since it is too large: open the file itself to read it',
});

// The lines of a file that was read, for the parts of it that no note holds.
export const partEntries = (path: string, parts: { readonly leftOut?: ArchiveCut; readonly tooLarge?: ReadonlyArray<string> }): ReadonlyArray<ReportEntry> => [
  ...(parts.leftOut === undefined ? [] : [cutArchiveEntry(path, parts.leftOut)]),
  ...(parts.tooLarge === undefined ? [] : [largeSheetsEntry(path, parts.tooLarge)]),
];

export const DAMAGED_PDF_REASON = 'the PDF seems to be damaged: it was kept, and nothing could be read out of it';

// Why a PDF that was kept has a note in place of its text.
export type Unread = 'protected' | 'damaged';

export const unreadReason = (unread: Unread): string => (unread === 'damaged' ? DAMAGED_PDF_REASON : PROTECTED_REASON);

// The line of a Teams post with more replies than the library reads, named the same way: by what is not
// in the note. A read that did not count them says so with no number.
export const cutPostEntry = (path: string, newest: number, older: number): ReportEntry => ({
  path: older === 0 ? `${path}, older replies` : `${path}, older replies (${older})`,
  reason: `the note holds the ${newest} newest replies of a post`,
});

export const LOCK_FILE_REASON = 'a file Office leaves beside a document while it is open, holding no content of its own';

export const tooLargeReason = (maxBytes: number): string => `larger than the ${Math.round(maxBytes / 1024 / 1024)} MB cap`;

// Why a file was left out. Three of these are decided before a byte is read, from the name and the
// size; the last only once the source refused to open what it sent.
export type SkipReason = 'unsupported-type' | 'too-large' | 'protected' | 'lock-file';

const REASONS: Readonly<Record<Exclude<SkipReason, 'unsupported-type' | 'too-large'>, string>> = {
  protected: PROTECTED_REASON,
  'lock-file': LOCK_FILE_REASON,
};

export const skipReason = (reason: SkipReason, maxBytes: number, name: string): string => {
  if (reason === 'too-large') return tooLargeReason(maxBytes);
  if (reason === 'unsupported-type') return unsupportedReason(name);
  return REASONS[reason];
};

export const reportHeading = (source: string): string => `# What did not reach the knowledge base: ${source}`;

// `permanent` names the class of a Graph error: no try of this run asks again. The next run asks
// again all the same, until the item runs out of tries, so the word goes against both headings it
// can stand under. It is dropped where a reason is read, which also covers the reasons a state file
// kept from an older run: at the start, and after a first cause (`the pictures could not be read:`).
// The Graph code after it stays, for a report to the maintainer.
const PERMANENT = /(^|: )permanent: /g;

export const withoutPermanent = (reason: string): string => reason.replaceAll(PERMANENT, '$1');

// A file that the disk does not let go: one of the copy that is open in Word, most often. A move gives the code
// alone, and a write gives the whole message. A path that is too long is no such case.
const HELD_BY_THE_DISK = /(?:(?:^|: )write-failed|the file could not be kept): (EBUSY|EPERM|EACCES)(?=:|$)(?!.*\(the path has )/;
const IS_OPEN = 'The file is probably open in another program: close it, and a later run brings the new version';
const IS_OPEN_OR_NO_RIGHT = 'The file is open in another program, or you have no right to write there: close it or get the right, and a later run brings the new version';

const withAdvice = (plain: string, code: string): string => `${plain}. ${code === 'EBUSY' ? IS_OPEN : IS_OPEN_OR_NO_RIGHT}`;

// The reason as a person reads it: in a report, and in the answer of `ask-marcel-office-sync get`, which must give
// the same words for the same failure. What a person can do comes after the cause, since the Ask Marcel skill
// knows a cause by its first words.
export const readableReason = (reason: string): string => {
  const plain = withoutPermanent(reason);
  const code = HELD_BY_THE_DISK.exec(plain)?.[1];
  return code === undefined ? plain : withAdvice(plain, code);
};

// Two inline images of one conversation can carry the same name and be left out for the same
// reason. Repeating the line tells the reader nothing the count above has not already said.
const list = (title: string, entries: ReadonlyArray<ReportEntry>): ReadonlyArray<string> => {
  const lines = [...new Set(entries.map((entry) => `- ${entry.path}: ${readableReason(entry.reason)}`))];
  return lines.length === 0 ? [] : ['', title, ...lines];
};

// Present only when something gave up in this run, so a run with nothing to say carries nothing.
export const withGaveUp = (notes: ReportNotes, gaveUp: ReadonlyArray<ReportEntry>): ReportNotes => (gaveUp.length === 0 ? notes : { ...notes, gaveUp });

// A run that converted everything writes nothing: the state file already records when it ran, and a
// report that repeats "all good" every night buries the runs that did leave something behind.
export const hasSomethingToReport = (run: ReportRun): boolean => run.skipped.length + run.failed.length + run.givenUp.length + run.archived.length > 0;

const failedTitle = (askAgain: string | undefined): string =>
  askAgain === undefined ? 'Failed, and will be tried again on the next run:' : `Failed, and no update tries again by itself. To try again, run ${askAgain}:`;

const givenUpTitle = (askAgain: string | undefined): string =>
  askAgain === undefined
    ? `Failed ${MAX_CONVERSION_ATTEMPTS} times. Tried again when the file changes, or once a day when it can still arrive:`
    : `Failed ${MAX_CONVERSION_ATTEMPTS} times, and no update tries again by itself. To ask for them again, run ${askAgain}:`;

// The four lists, in the order a reader wants them: what was left out on purpose, what failed and is
// worth another run, what has run out of runs, then what the source no longer has. A failure can be
// a read, a conversion or a write, and each reason starts with the kind of error that stopped it.
// Shared with the global report, so the same entry reads the same way whichever file it is opened in.
export const renderNoteLists = (notes: ReportNotes): ReadonlyArray<string> => [
  ...list('Left in place, nothing was written for these:', notes.skipped),
  ...list(failedTitle(notes.askAgain), notes.failed),
  ...list(givenUpTitle(notes.askAgain), notes.givenUp),
  ...list('No longer at the source, moved aside:', notes.archived),
  ...(notes.putAside === undefined ? [] : ['', notes.putAside]),
];

export const renderReportRun = (run: ReportRun): string => [`## ${run.at}`, '', run.counts, ...renderNoteLists(run), ''].join('\n');

// Newest run first, so the file opens on what happened last however long it grows.
export const appendReportRun = (existing: string | undefined, run: ReportRun): string => {
  const heading = reportHeading(run.source);
  const previous = (existing ?? '').replace(heading, '').trim();
  return [heading, '', renderReportRun(run), previous].join('\n').trimEnd().concat('\n');
};
