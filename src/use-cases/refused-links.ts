import { NO_ACCESS_REASON } from '../domain/report.ts';
import { isDue, keyOf, parseRefusedLinks, refusedNow, refusedOn, serializeRefusedLinks } from '../domain/refused-link.ts';
import type { LinkAddress, RefusedLink } from '../domain/refused-link.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import type { Result } from '../domain/result.ts';
import { dayOfRun, isBusyKind } from '../domain/retry-policy.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import { peekAt } from './peek-at.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import type { Clock } from './ports/clock.ts';
import type { DriveReader, DriveReaderError } from './ports/drive-reader.ts';
import type { Files } from './ports/files.ts';
import type { Logger } from './ports/logger.ts';

// Beside the state of its source.
const REFUSED_LINKS_FILE = '.refused-links.json';

export type LinkProbe = Pick<DriveReader, 'item' | 'fromLink'>;

type LinkAnswer = Result<unknown, DriveReaderError>;

// What the source said in this run of each refused file. Many threads can hold one link.
export type LinkAnswers = Map<string, LinkAnswer>;

export type RefusedLinksDeps = {
  readonly probe: LinkProbe;
  readonly files: Pick<Files, 'readText' | 'writeText'>;
  readonly clock: Clock;
  readonly logger: Logger;
  // How the one try a day is made. Absent, it is made like any other call.
  readonly lastTries?: LastTries;
  // The answers of this run, shared by its sources. Absent, each source keeps its own.
  readonly answers?: LinkAnswers;
};

// One note of a source as its state holds it: every file it keeps, the name of each file linked from it
// by item, and the version of each one that arrived.
export type LinkingNote = {
  readonly where: string;
  readonly files: ReadonlyArray<string>;
  readonly links: Readonly<Record<string, string>>;
  readonly versions: Readonly<Record<string, string>>;
};

export type RefusedLinks = {
  // The threads, or the days of a chat, with a file that was refused before and opens now.
  readonly opened: ReadonlyArray<string>;
  // What a note written now says of the files it links to.
  readonly note: (where: string, refused: ReadonlyArray<LinkAddress>) => Promise<void>;
};

const NOTHING_REFUSED: RefusedLinks = { opened: [], note: async () => {} };

// Version 0.3.0 kept no list, but the card of a file it had no access to says so. Each such file gets
// one more try, on the first run after the update: reading the cards costs no call.
const refusedBefore = async (deps: RefusedLinksDeps, notes: ReadonlyArray<LinkingNote>): Promise<ReadonlyArray<RefusedLink>> => {
  const found: RefusedLink[] = [];
  for (const note of notes) {
    for (const [key, name] of Object.entries(note.links).filter(([item]) => note.versions[item] === undefined)) {
      const card = note.files.find((path) => path.endsWith(`/_linked/${name}.md`));
      const text = card === undefined ? undefined : await peekAt(deps.files, card);
      if (text?.ok !== true || !text.value.includes(NO_ACCESS_REASON)) continue;
      // The id of a drive holds no colon.
      const at = key.indexOf(':');
      found.push({ where: note.where, link: { driveId: key.slice(0, at), itemId: key.slice(at + 1) }, days: 2, asked: '' });
    }
  }
  return found;
};

const loaded = async (deps: RefusedLinksDeps, path: string, notes: ReadonlyArray<LinkingNote>): Promise<ReadonlyArray<RefusedLink>> => {
  const text = await deps.files.readText(path);
  if (!text.ok) return text.error.kind === 'not-found' ? refusedBefore(deps, notes) : [];
  const parsed = parseJson(text.value);
  return parsed.ok ? parseRefusedLinks(parsed.value) : [];
};

type Asked = { readonly entry: RefusedLink; readonly opens: boolean };

// One call for one file, whatever number of notes link to it.
const answerOf = async (deps: RefusedLinksDeps, answers: LinkAnswers, link: LinkAddress): Promise<LinkAnswer | undefined> => {
  const known = answers.get(keyOf(link));
  if (known !== undefined) return known;
  const ask = async (): Promise<LinkAnswer> => ('url' in link ? deps.probe.fromLink(link.url) : deps.probe.item(link));
  const answer = await tried(deps.lastTries, true, ask, (given) => !given.ok && isBusyKind(given.error.kind));
  if (answer !== undefined) answers.set(keyOf(link), answer);
  return answer;
};

// A source that is busy, or a sign-in that lapsed, says nothing of the file.
const saysNothing = (error: DriveReaderError): boolean => isBusyKind(error.kind) || error.kind === 'auth';

// Asked once a day. Each refusal counts as a day, whatever its words. An answer that says nothing of the
// file counts for nothing, and the file is asked for on the next day. A file that was not asked for stays
// as it was.
const askOnce = async (deps: RefusedLinksDeps, answers: LinkAnswers, entry: RefusedLink, today: string): Promise<Asked> => {
  const answer = await answerOf(deps, answers, entry.link);
  if (answer === undefined) return { entry, opens: false };
  if (answer.ok) return { entry: { ...entry, asked: today }, opens: true };
  return { entry: saysNothing(answer.error) ? { ...entry, asked: today } : refusedOn(entry, today), opens: false };
};

// Asks again for the files that a source refused on fewer than three days, and keeps the list for the
// notes this run writes. No note is written for a file that stays refused.
export const askRefusedLinks = async (deps: RefusedLinksDeps | undefined, root: string, notes: ReadonlyArray<LinkingNote>): Promise<RefusedLinks> => {
  if (deps === undefined) return NOTHING_REFUSED;
  const path = `${root}/${REFUSED_LINKS_FILE}`;
  const today = dayOfRun(deps.clock.nowIso());
  const save = async (links: ReadonlyArray<RefusedLink>): Promise<void> => {
    const written = await deps.files.writeText(path, serializeRefusedLinks(links));
    if (!written.ok) deps.logger.warn('refused-links.unsaved', { cause: written.error.kind });
  };
  const held = new Set(notes.map((note) => note.where));
  const known = await loaded(deps, path, notes);
  const answers = deps.answers ?? new Map<string, LinkAnswer>();
  const asked: Asked[] = [];
  for (const entry of known.filter(({ where }) => held.has(where))) asked.push(isDue(entry, today) ? await askOnce(deps, answers, entry, today) : { entry, opens: false });
  let current: ReadonlyArray<RefusedLink> = asked.map(({ entry }) => entry);
  let onDisk = serializeRefusedLinks(known);
  const keep = async (links: ReadonlyArray<RefusedLink>): Promise<void> => {
    current = links;
    const text = serializeRefusedLinks(links);
    if (text === onDisk) return;
    onDisk = text;
    await save(links);
  };
  await keep(current);
  return {
    opened: [...new Set(asked.filter(({ opens }) => opens).map(({ entry }) => entry.where))],
    note: async (where, refused) => keep(refusedNow(current, where, refused, today)),
  };
};

// The threads of a mailbox or a group, as the notes that link to files.
export const linkingThreads = (threads: Readonly<Record<string, ThreadRecord>>): ReadonlyArray<LinkingNote> =>
  Object.entries(threads).map(([where, record]) => ({ where, files: record.files ?? [], links: record.links ?? {}, versions: record.linkedVersions ?? {} }));
