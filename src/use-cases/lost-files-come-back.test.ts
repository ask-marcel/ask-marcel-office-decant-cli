import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { BUSY, DENIED, message, SOURCES } from '../test-helpers/thread-sources.ts';
import type { Ran, ThreadSource } from '../test-helpers/thread-sources.ts';
import type { MailReaderError } from './ports/mail-reader.ts';

const cardOf = (files: FilesFake): string => [...files.written].find(([path]) => path.endsWith('/_attachments/Budget.docx.md'))?.[1] ?? '';

// Three runs that are refused, and the state as version 0.3.0 left it after them: no entry, no mark.
const leftBy030 = async (source: ThreadSource, error: MailReaderError): Promise<FilesFake> => {
  const files = createFilesFake();
  for (const hour of ['10', '11', '12']) await source.run(files, { now: `2026-09-10T${hour}:00:00Z`, refused: { failCalls: { attachmentBytes: error } }, first: hour === '10' });
  const state = JSON.parse(files.written.get(source.state) ?? '');
  const threads = Object.fromEntries(Object.entries<object>(state.threads).map(([id, thread]) => [id, { ...thread, spent: undefined }]));
  files.written.set(source.state, JSON.stringify({ ...state, threads, retry: {}, picturesBrought: undefined }));
  return files;
};

const asked = (ran: Ran): boolean => ran.calls.some((call) => call === 'attachments:m1');

describe('a file that version 0.3.0 gave up', () => {
  for (const source of SOURCES) {
    const later = async (files: FilesFake, now: string, refused?: MailReaderSeed): Promise<Ran> => {
      await source.bring(files);
      return source.run(files, { now, refused });
    };

    it.each([
      ['Microsoft was busy', BUSY],
      ['Microsoft refused it', DENIED],
    ])(`of ${source.name} comes with the first run when %s`, async (_, error) => {
      const files = await leftBy030(source, error);
      expect(cardOf(files)).toContain(error.message);

      const ran = await later(files, '2026-09-11T10:00:00Z');

      expect(cardOf(files)).toContain('converted a1');
      expect(ran.run.summary.failed).toBe(0);
      expect(JSON.parse(files.written.get(source.state) ?? '').retry).toStrictEqual({});
      expect(asked(await later(files, '2026-09-12T10:00:00Z'))).toBe(false);
    });

    it(`of ${source.name} is named, and asked for one time a day, while Microsoft is busy`, async () => {
      const files = await leftBy030(source, BUSY);
      const refused = { failCalls: { attachmentBytes: BUSY } };

      const first = await later(files, '2026-09-11T10:00:00Z', refused);

      expect(first.run.notes.gaveUp?.map((entry) => entry.item)).toEqual(['Budget.docx']);
      expect(asked(await later(files, '2026-09-11T11:00:00Z', refused))).toBe(false);
      expect(asked(await later(files, '2026-09-12T10:00:00Z', refused))).toBe(true);
    });

    it(`of ${source.name} is named and asked for one time when it stays refused for good`, async () => {
      const files = await leftBy030(source, DENIED);
      const refused = { failCalls: { attachmentBytes: DENIED } };

      const first = await later(files, '2026-09-11T10:00:00Z', refused);
      const second = await later(files, '2026-09-12T10:00:00Z', refused);

      expect(first.run.notes.gaveUp?.map((entry) => entry.item)).toEqual(['Budget.docx']);
      expect([asked(first), asked(second), second.run.summary.failed]).toEqual([true, false, 0]);
    });
  }

  it('of a mail that is gone at the source goes under the archive with its note, as each deleted mail', async () => {
    const [mail] = SOURCES;
    const files = await leftBy030(mail, BUSY);
    const note = [...files.written].find(([path]) => path.includes('/threads/') && !path.includes('/_attachments/')) ?? ['', ''];
    await mail.bring(files);

    const ran = await mail.run(files, { now: '2026-09-11T10:00:00Z', refused: { conversations: {} } });

    expect(ran.run.summary).toMatchObject({ archived: 1, failed: 0 });
    expect(files.moves.map((move) => move.from)).toContain(note[0]);
    expect([...files.written].filter(([path]) => path.startsWith('kb/_archive/')).map(([, text]) => text)).toContain(note[1]);
    expect(JSON.parse(files.written.get(mail.state) ?? '')).toMatchObject({ threads: {}, retry: {} });
  });

  it('leaves the rest of a conversation as it is when only the mail with the file is gone', async () => {
    const [mail] = SOURCES;
    const files = await leftBy030(mail, BUSY);
    await mail.bring(files);

    const reply = { ...message, id: 'm9', received: '2026-09-08T10:00:00Z', hasAttachments: false };
    const ran = await mail.run(files, { now: '2026-09-11T10:00:00Z', refused: { conversations: { c1: [reply] } } });

    expect(ran.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(files.moves.map((move) => move.from.split('/').at(-1))).toEqual(['Budget.docx.md']);
    expect(JSON.parse(files.written.get(mail.state) ?? '').retry).toStrictEqual({});
  });
});
