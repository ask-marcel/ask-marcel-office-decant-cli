import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';
import type { ConvertFile } from './convert-file.ts';
import type { MailReaderError } from './ports/mail-reader.ts';
import { createRenderThread } from './render-thread.ts';
import type { SourceRun } from './sync-site.ts';
import { createSyncChats } from './sync-chats.ts';
import { createSyncGroup } from './sync-group.ts';
import { createSyncMailbox } from './sync-mailbox.ts';
import type { SyncMailboxDeps } from './sync-mailbox.ts';

const URL_OF_FILE = 'https://contoso.sharepoint.com/sites/team/Venue.docx';
const URL_OF_OTHER = 'https://contoso.sharepoint.com/sites/team/Other.docx';
const SENT = '2026-09-08T09:00:00Z';
const REPLIED = '2026-09-08T10:00:00Z';
const REPLIED_AGAIN = '2026-09-08T11:00:00Z';
const FILE: DriveItem = { id: '01ABC', name: 'Venue.docx', kind: 'file', size: 10, path: 'Venue.docx', lastModified: SENT, cTag: 'c1', webUrl: URL_OF_FILE };
const LINK = { url: URL_OF_FILE, driveId: 'b!one', itemId: '01ABC', name: 'Venue.docx' };
const NO_ACCESS: MailReaderError = { kind: 'permanent', status: 403, message: 'accessDenied' };
const GONE: MailReaderError = { kind: 'permanent', status: 404, message: 'itemNotFound' };
const BUSY: MailReaderError = { kind: 'throttled', message: 'busy' };
const LIMITS = { maxBytes: 1024 * 1024, concurrency: 1, dryRun: false };

// One run on a disk: when, and what the source answers for the linked file. `whole` says that the link
// itself is refused, before anybody knows which file it leads to, `changed` is the size of a
// new version, and `other` a second file in the same message, whose link is refused.
type Turn = {
  readonly files: FilesFake;
  readonly now: string;
  readonly refused?: MailReaderError;
  readonly whole?: boolean;
  readonly dryRun?: boolean;
  readonly reply?: boolean;
  readonly second?: boolean;
  readonly changed?: number;
  readonly other?: boolean;
};
type Ran = { readonly run: SourceRun; readonly probes: ReadonlyArray<string> };
type Source = { readonly name: string; readonly run: (turn: Turn) => Promise<Ran> };

const lastOf = (turn: Turn): string => {
  if (turn.second === true) return REPLIED_AGAIN;
  return turn.reply === true ? REPLIED : SENT;
};

const mailOf = (turn: Turn): Parameters<typeof createMailReaderFake>[0] => {
  const message = {
    id: 'm1',
    conversationId: 'conv',
    subject: 'Budget',
    received: SENT,
    hasAttachments: false,
    from: { name: 'Jane Doe', address: 'jane@example.com' },
    to: [],
    isDeleted: false,
  };
  const reply = { ...message, id: 'm2', received: REPLIED };
  const second = { ...message, id: 'm3', received: REPLIED_AGAIN };
  const held = [message, ...(turn.reply === true ? [reply] : []), ...(turn.second === true ? [second] : [])];
  const refusedLink = turn.whole === true && turn.refused !== undefined ? [{ url: URL_OF_FILE, name: URL_OF_FILE, error: turn.refused }] : undefined;
  const otherLink = turn.other === true ? { unopened: { m1: [{ url: URL_OF_OTHER, name: URL_OF_OTHER, error: NO_ACCESS }] } } : {};
  return {
    folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
    pages: [{ messages: turn.files.written.has('kb/Mailbox/.sync-state.json') ? held.slice(1) : held, skipped: 0, deltaLink: 'cursor' }],
    conversations: { conv: held, 'g1|conv': held },
    bodies: { m1: `See ${URL_OF_FILE}`, m2: 'Thanks', m3: 'Fine' },
    ...(refusedLink === undefined ? { links: { m1: [LINK] }, ...otherLink } : { unopened: { m1: refusedLink } }),
  };
};

const driveOf = (turn: Turn): DriveReaderSeed => ({
  items: { '01ABC': turn.changed === undefined ? FILE : { ...FILE, cTag: 'c2', size: turn.changed } },
  ...(turn.refused === undefined ? { links: { [URL_OF_FILE]: { driveId: 'b!one', itemId: '01ABC' } } } : { failWith: turn.refused }),
});

type Parts = {
  readonly drive: ReturnType<typeof createDriveReaderFake>;
  readonly probe: ReturnType<typeof createDriveReaderFake>;
  readonly deps: Omit<SyncMailboxDeps, 'reader' | 'renderThread'>;
  readonly convertFile: ConvertFile;
};

const partsOf = (turn: Turn): Parts => {
  const drive = createDriveReaderFake(driveOf(turn));
  const shared = { files: turn.files, clock: createClockFake(turn.now), logger: createLoggerFake(), progress: createProgressFake() };
  // Only what the run asks for the refused files, apart from what writing a note asks.
  const probe = createDriveReaderFake(driveOf(turn));
  const refusedLinks = { probe, files: turn.files, clock: shared.clock, logger: shared.logger };
  return { drive, probe, deps: { ...shared, kbRoot: 'kb', timezone: 'UTC', refusedLinks }, convertFile: createConvertFile({ ...shared, reader: drive }) };
};

const ranOf = (outcome: { readonly ok: true; readonly value: SourceRun } | { readonly ok: false; readonly error: unknown }, probes: ReadonlyArray<string>): Ran => {
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.error));
  return { run: outcome.value, probes };
};

const SOURCES: ReadonlyArray<Source> = [
  {
    name: 'a mail',
    run: async (turn) => {
      const { drive, probe, deps, convertFile } = partsOf(turn);
      const reader = createMailReaderFake(mailOf(turn));
      const renderThread = createRenderThread({
        ...deps,
        reader,
        drive,
        convertFile,
        convertAttachment: createConvertAttachment({ ...deps, reader, unpackArchive: drive.localArchive, convertLocal: drive.localMarkdown }),
        mailboxRoot: 'kb/Mailbox',
        sourceName: 'Mailbox',
      });
      return ranOf(await createSyncMailbox({ ...deps, reader, renderThread })({ ...LIMITS, dryRun: turn.dryRun === true }), probe.calls);
    },
  },
  {
    name: 'a post of a group inbox',
    run: async (turn) => {
      const { drive, probe, deps, convertFile } = partsOf(turn);
      const reader = createGroupReaderFake({
        ...mailOf(turn),
        threads: { g1: [{ id: 'conv', topic: 'Budget', lastDelivered: lastOf(turn), hasAttachments: false }] },
      });
      const renderThreadFor = (mailboxRoot: string, sourceName: string): ReturnType<typeof createRenderThread> =>
        createRenderThread({
          ...deps,
          reader,
          drive,
          convertFile,
          convertAttachment: createConvertAttachment({ ...deps, reader, unpackArchive: drive.localArchive, convertLocal: drive.localMarkdown }),
          mailboxRoot,
          sourceName,
        });
      const sync = createSyncGroup({ ...deps, reader, renderThreadFor });
      return ranOf(await sync({ ...LIMITS, dryRun: turn.dryRun === true, group: { id: 'g1', name: 'Finance', mail: 'finance@example.com' } }), probe.calls);
    },
  },
  {
    name: 'a message of a chat',
    run: async (turn) => {
      const { drive, probe, deps, convertFile } = partsOf(turn);
      const other = turn.other === true ? [{ name: 'Other.docx', url: URL_OF_OTHER }] : [];
      const reader = createChatReaderFake({
        chats: [{ id: '19:a@thread.v2', kind: 'group', topic: 'Budget', members: [], lastMessageAt: lastOf(turn) }],
        messages: {
          '19:a@thread.v2': [
            { id: 'm1', author: 'Jane Doe', sent: SENT, text: 'the venue', files: [{ name: 'Venue.docx', url: URL_OF_FILE }, ...other], pictures: 0, webUrl: '' },
            ...(turn.reply === true ? [{ id: 'm2', author: 'Jane Doe', sent: REPLIED, text: 'Thanks', files: [], pictures: 0, webUrl: '' }] : []),
            ...(turn.second === true ? [{ id: 'm3', author: 'Jane Doe', sent: REPLIED_AGAIN, text: 'Fine', files: [], pictures: 0, webUrl: '' }] : []),
          ],
        },
        ...(turn.whole === true && turn.refused !== undefined
          ? { failLinks: { [URL_OF_FILE]: turn.refused } }
          : { links: { [URL_OF_FILE]: LINK }, failLinks: { [URL_OF_OTHER]: NO_ACCESS } }),
      });
      return ranOf(await createSyncChats({ ...deps, reader, drive, convertFile })({ ...LIMITS, dryRun: turn.dryRun === true, all: true }), probe.calls);
    },
  },
];

const HELD = 'A copy that came before stays, and it can be older than the file';
const MAYBE_HELD = 'If a copy came before, it stays, and it can be older than the file';

const day = (at: number, hour = '08'): string => `2026-09-${String(10 + at)}T${hour}:00:00Z`;

const arrived = (files: FilesFake): boolean => [...files.written].some(([path, text]) => path.endsWith('/_linked/Venue.docx.md') && text.includes('converted 01ABC'));

const textsOf = (files: FilesFake): ReadonlyArray<readonly [string, string]> =>
  [...files.written].filter(([path, text]) => path.endsWith('/_linked/Venue.docx.md') && text.includes('converted 01ABC'));

const archived = (files: FilesFake): ReadonlyArray<string> => [...files.written.keys()].filter((path) => path.includes('/_archive/'));

const refusedNotes = ({ run }: Ran): ReadonlyArray<string> => [...run.notes.skipped, ...run.notes.failed, ...run.notes.givenUp].map(({ reason }) => reason);

for (const { name, run } of SOURCES) {
  describe(`a file linked in ${name} that the source refused`, () => {
    for (const whole of [false, true]) {
      const refusedPart = whole ? 'the link' : 'the file';

      it(`is asked for once on each of the next two days when ${refusedPart} is refused, named one time, and then left alone`, async () => {
        for (const refused of [NO_ACCESS, GONE]) {
          const files = createFilesFake();
          expect(refusedNotes(await run({ files, now: day(0), refused, whole }))).toHaveLength(1);
          const notes = [...files.written.keys()].filter((path) => path.endsWith('.md')).length;

          expect((await run({ files, now: day(0, '09'), refused, whole })).probes).toHaveLength(0);
          for (const later of [1, 2]) {
            const first = await run({ files, now: day(later), refused, whole });
            expect(first.probes).toHaveLength(1);
            expect(first.run.summary.converted).toBe(0);
            expect(refusedNotes(first)).toHaveLength(0);
            expect((await run({ files, now: day(later, '09'), refused, whole })).probes).toHaveLength(0);
          }
          expect((await run({ files, now: day(3), refused, whole })).probes).toHaveLength(0);
          expect(archived(files)).toHaveLength(0);
          expect([...files.written.keys()].filter((path) => path.endsWith('.md'))).toHaveLength(notes);
        }
      });

      it(`arrives on the day the source opens it again when ${refusedPart} was refused, and is not asked for after that`, async () => {
        const files = createFilesFake();
        await run({ files, now: day(0), refused: NO_ACCESS, whole });
        expect(arrived(files)).toBe(false);

        await run({ files, now: day(1) });
        expect(arrived(files)).toBe(true);
        expect((await run({ files, now: day(2) })).probes).toHaveLength(0);
      });
    }

    it('keeps its days when the source is only busy, and is asked for on the next day', async () => {
      const files = createFilesFake();
      await run({ files, now: day(0), refused: NO_ACCESS });
      await run({ files, now: day(1), refused: BUSY });
      await run({ files, now: day(2), refused: NO_ACCESS });

      expect((await run({ files, now: day(3) })).probes).toHaveLength(1);
      expect(arrived(files)).toBe(true);
    });

    it('is not asked for by a run that writes nothing', async () => {
      const files = createFilesFake();
      await run({ files, now: day(0), refused: NO_ACCESS });

      expect((await run({ files, now: day(1), dryRun: true })).probes).toHaveLength(0);
      expect(arrived(files)).toBe(false);
    });

    it('gets one more try after the update when version 0.3.0 named it as no access', async () => {
      const LIST = '.refused-links.json';
      for (const opens of [true, false]) {
        const files = createFilesFake();
        await run({ files, now: day(0), refused: NO_ACCESS });
        const list = [...files.written.keys()].find((path) => path.endsWith(LIST)) ?? '';
        files.written.delete(list);

        const after = await run({ files, now: day(5), ...(opens ? {} : { refused: NO_ACCESS }) });
        expect(after.probes).toEqual(['item:01ABC']);
        expect(arrived(files)).toBe(opens);
        expect((await run({ files, now: day(6), refused: NO_ACCESS })).probes).toHaveLength(0);
      }
    });

    it('leaves the copy in place when the file arrived before and the note is written again', async () => {
      for (const whole of [false, true]) {
        const files = createFilesFake();
        await run({ files, now: day(0) });
        const refusedAgain = await run({ files, now: day(1), refused: NO_ACCESS, reply: true, whole });

        expect(refusedAgain.run.summary.converted).toBe(1);
        expect(refusedNotes(refusedAgain)).toEqual([`${NO_ACCESS_REASON}. ${whole ? MAYBE_HELD : HELD}`]);
        expect(arrived(files)).toBe(true);
        expect(archived(files).filter((path) => path.includes('_linked'))).toHaveLength(0);
      }
    });

    it('is not said to have a copy when its link was refused each time, beside a file that came', async () => {
      const files = createFilesFake();
      const first = await run({ files, now: day(0), other: true });
      const again = await run({ files, now: day(1), other: true, reply: true });

      expect(refusedNotes(first)).toEqual([NO_ACCESS_REASON]);
      expect(refusedNotes(again)).toEqual([`${NO_ACCESS_REASON}. ${MAYBE_HELD}`]);
      expect([...files.written.keys()].filter((path) => path.includes('Other.docx'))).toHaveLength(0);
    });

    it('keeps the text in place, and what is in the archive, when it changed before it is refused', async () => {
      for (const [size, place] of [
        [10, '/_linked/'],
        [LIMITS.maxBytes + 1, '/_archive/'],
      ] as const) {
        const files = createFilesFake();
        await run({ files, now: day(0) });
        await run({ files, now: day(1), reply: true, changed: size });
        const texts = textsOf(files);
        expect(texts.some(([path]) => path.includes(place))).toBe(true);

        const refused = await run({ files, now: day(2), refused: NO_ACCESS, reply: true, second: true });

        expect(refused.run.summary.converted).toBe(1);
        expect(textsOf(files)).toEqual(texts);
      }
    });
  });
}

describe('a chat file of another organization', () => {
  it('is named one time, and never asked for again', async () => {
    const chat = SOURCES.find(({ name }) => name === 'a message of a chat');
    const files = createFilesFake();
    const elsewhere: MailReaderError = { kind: 'permanent', message: 'it is in another organization', elsewhere: true };

    const first = await chat?.run({ files, now: day(0), refused: elsewhere, whole: true });
    expect(first?.run.summary.failed).toBe(0);
    expect(first?.run.notes.skipped).toMatchObject([{ reason: 'it is in another organization', url: URL_OF_FILE }]);

    const next = await chat?.run({ files, now: day(1), refused: elsewhere, whole: true });
    expect(next?.probes).toHaveLength(0);
    expect(next === undefined ? [] : refusedNotes(next)).toHaveLength(0);
  });
});

describe('a mailbox that was stopped in the middle of its queue', () => {
  it('still writes the thread whose refused file opens now', async () => {
    const [mail] = SOURCES;
    const files = createFilesFake();
    await mail?.run({ files, now: day(0), refused: NO_ACCESS });
    const path = 'kb/Mailbox/.sync-state.json';
    files.written.set(path, JSON.stringify({ ...JSON.parse(files.written.get(path) ?? '{}'), pending: ['a-thread-with-no-mail'] }));

    await mail?.run({ files, now: day(1) });
    expect(arrived(files)).toBe(true);
  });
});
