import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import type { MailAttachmentSeed, MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { BUSY, message, SOURCES } from '../test-helpers/thread-sources.ts';
import type { Ran, ThreadSource } from '../test-helpers/thread-sources.ts';

const filesUpTo = (count: number): ReadonlyArray<MailAttachmentSeed> =>
  Array.from({ length: count }, (_, at) => ({ id: `a${at}`, name: `Part ${at}.docx`, contentType: '', size: 10, isInline: false }));

const PICTURE: MailAttachmentSeed = { id: 'p1', name: 'logo.png', contentType: 'image/png', size: 10, isInline: true, contentId: 'logo' };

// The copy as version 0.3.0 left it: it holds what the first page listed, and no mark.
const leftBy030 = async (source: ThreadSource, seed: MailReaderSeed, change: (thread: object) => object = (thread) => thread): Promise<FilesFake> => {
  const files = createFilesFake();
  await source.run(files, { now: '2026-09-10T10:00:00Z', refused: seed, first: true });
  const state = JSON.parse(files.written.get(source.state) ?? '');
  const threads = Object.fromEntries(Object.entries<object>(state.threads).map(([id, thread]) => [id, change(thread)]));
  files.written.set(source.state, JSON.stringify({ ...state, threads, picturesBrought: undefined }));
  return files;
};

const asked = (ran: Ran): boolean => ran.calls.some((call) => call.startsWith('attachments:m1'));

const cards = (files: FilesFake): number => [...files.written.keys()].filter((path) => /\/_attachments\/Part \d+\.docx\.md$/.test(path)).length;

describe('a list of files that version 0.3.0 read only the first page of', () => {
  for (const source of SOURCES) {
    const later = async (files: FilesFake, now: string, refused: MailReaderSeed): Promise<Ran> => {
      await source.bring(files);
      return source.run(files, { now, refused });
    };

    it(`of ${source.name} is read whole one time, and the files after the page come`, async () => {
      const files = await leftBy030(source, { attachments: { m1: filesUpTo(10) } });
      expect(cards(files)).toBe(10);

      const first = await later(files, '2026-09-11T10:00:00Z', { attachments: { m1: filesUpTo(25) } });

      expect([asked(first), cards(files), first.run.summary.failed]).toEqual([true, 25, 0]);
      expect(files.moves).toStrictEqual([]);
      expect(asked(await later(files, '2026-09-12T10:00:00Z', { attachments: { m1: filesUpTo(25) } }))).toBe(false);
    });

    it(`of ${source.name} is not asked for with nine files, which were all there were`, async () => {
      const files = await leftBy030(source, { attachments: { m1: filesUpTo(9) } });

      expect(asked(await later(files, '2026-09-11T10:00:00Z', { attachments: { m1: filesUpTo(9) } }))).toBe(false);
    });

    it(`of ${source.name} with ten files that were all there were changes nothing`, async () => {
      const files = await leftBy030(source, { attachments: { m1: filesUpTo(10) } });

      const first = await later(files, '2026-09-11T10:00:00Z', { attachments: { m1: filesUpTo(10) } });

      expect([asked(first), cards(files), files.moves.length]).toEqual([true, 10, 0]);
      expect(asked(await later(files, '2026-09-12T10:00:00Z', {}))).toBe(false);
    });

    it(`of ${source.name} is named, asked for one time a day and keeps its files while Microsoft is busy`, async () => {
      const files = await leftBy030(source, { attachments: { m1: filesUpTo(10) } });
      const busy = { attachments: { m1: filesUpTo(11) }, failAttachmentList: BUSY };

      const first = await later(files, '2026-09-11T10:00:00Z', busy);

      expect([first.run.notes.gaveUp?.length, cards(files), files.moves.length]).toEqual([1, 10, 0]);
      expect(asked(await later(files, '2026-09-11T11:00:00Z', busy))).toBe(false);
      await later(files, '2026-09-12T10:00:00Z', { attachments: { m1: filesUpTo(11) } });
      expect(cards(files)).toBe(11);
    });
  }

  const [mail] = SOURCES;

  it('counts a picture of the text with the files, since it stood in the same list', async () => {
    const seed = { attachments: { m1: [...filesUpTo(9), PICTURE] }, bodies: { m1: '<p><img src="cid:logo"></p>' } };
    const files = await leftBy030(mail, seed);
    await mail.bring(files);

    expect(asked(await mail.run(files, { now: '2026-09-11T10:00:00Z', refused: seed }))).toBe(true);
  });

  // The thread keeps the two as one, and the note shows both.
  it('counts a picture that a mail holds two times as the two entries it was', async () => {
    const shown = Array.from({ length: 9 }, (_, at) => ({ ...PICTURE, id: `p${at}`, name: `logo${at}.png`, contentId: `logo${at}` }));
    const seed = {
      attachments: { m1: [...filesUpTo(1), ...shown] },
      attachmentRaw: Object.fromEntries(shown.map(({ id }, at) => [id, `bytes ${Math.max(1, at)}`])),
      bodies: { m1: shown.map(({ contentId }) => `<p><img src="cid:${contentId}"></p>`).join('') },
    };
    const files = await leftBy030(mail, seed);
    const [thread] = Object.values<{ inlineImages: ReadonlyArray<string> }>(JSON.parse(files.written.get(mail.state) ?? '').threads);
    expect(thread?.inlineImages).toHaveLength(8);
    await mail.bring(files);

    expect(asked(await mail.run(files, { now: '2026-09-11T10:00:00Z', refused: seed }))).toBe(true);
  });

  it('does not count a picture two times that the note shows one time', async () => {
    const seed = { attachments: { m1: [...filesUpTo(8), PICTURE] }, bodies: { m1: '<p><img src="cid:logo"></p>' } };
    const files = await leftBy030(mail, seed);
    await mail.bring(files);

    expect(asked(await mail.run(files, { now: '2026-09-11T10:00:00Z', refused: seed }))).toBe(false);
  });

  it.each([
    [9, 1],
    [8, 0],
  ])('counts by the record alone when the note is not there: %i files and a picture', async (count, owed) => {
    const seed = { attachments: { m1: [...filesUpTo(count), PICTURE] }, bodies: { m1: '<p><img src="cid:logo"></p>' } };
    const files = await leftBy030(mail, seed);
    const [thread] = Object.values<{ file: string }>(JSON.parse(files.written.get(mail.state) ?? '').threads);
    files.written.delete(`kb/Mailbox/${thread?.file ?? ''}`);
    await mail.bring(files);

    expect(Object.keys(JSON.parse(files.written.get(mail.state) ?? '').retry)).toHaveLength(owed);
  });

  it('counts each mail for itself, since each has a list of its own', async () => {
    const reply = { ...message, id: 'm9', received: '2026-09-08T10:00:00Z' };
    const second = filesUpTo(10).slice(5);
    const seed = { conversations: { c1: [message, reply] }, attachments: { m1: filesUpTo(5), m9: second } };
    const files = await leftBy030(mail, seed);
    expect(cards(files)).toBe(10);
    await mail.bring(files);

    expect(asked(await mail.run(files, { now: '2026-09-11T10:00:00Z', refused: seed }))).toBe(false);
  });

  it('counts all files of a conversation that an older version kept without its mails', async () => {
    const seed = { attachments: { m1: filesUpTo(10) } };
    const files = await leftBy030(mail, seed, (thread) => ({ ...thread, messages: undefined }));
    await mail.bring(files);

    expect(JSON.parse(files.written.get(mail.state) ?? '').retry).not.toStrictEqual({});
  });
});
