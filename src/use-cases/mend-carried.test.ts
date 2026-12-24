import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { mendCarried, unmended } from './mend-carried.ts';
import type { MendCarriedDeps, Mended } from './mend-carried.ts';
import type { Files } from './ports/files.ts';

const CUT = '_\\[Quoted reply chain removed — pass --keep-quoted true to include it\\]_';
const WHOLE = 'Yes, that works.\n\nOn Monday, Bo wrote:\n> Shall we meet?';

const MAIL = 'kb/Docs/Fwd.eml/Offsite.msg';
const noteOf = (stamp: string, body: string): string => `---\nsource: https://example.com/x\n${stamp}\n---\n\n${body}\n`;
const MAIL_NOTE = noteOf('original: ./Offsite.msg', `Yes.\n\n${CUT}`);

type Reads = Partial<MendCarriedDeps['reader']>;

const mend = async (
  files: Files,
  held: ReadonlyArray<string>,
  reads: Reads = {}
): Promise<{ readonly done: Mended; readonly read: ReadonlyArray<string>; readonly warned: ReadonlyArray<unknown> }> => {
  const read: string[] = [];
  const logger = createLoggerFake();
  const reader: MendCarriedDeps['reader'] = {
    localMarkdown: async (path) => {
      read.push(path);
      return reads.localMarkdown?.(path) ?? ok(WHOLE);
    },
    localArchive: async (path) => {
      read.push(path);
      return reads.localArchive?.(path) ?? ok([]);
    },
  };
  return { done: await mendCarried({ files, logger, reader }, held), read, warned: logger.calls };
};

const holding = (texts: Readonly<Record<string, string>>, seed: FilesFakeSeed = {}): FilesFake => createFilesFake({ ...seed, texts });

const carried = (note = MAIL_NOTE, seed: FilesFakeSeed = {}): FilesFake => holding({ [MAIL]: 'raw', [`${MAIL}.md`]: note }, seed);

const HELD = [MAIL, `${MAIL}.md`];

describe('a mail that a saved mail carried, with its quoted mails cut', () => {
  it('gets its whole text from the disk under the stamp it has, one time', async () => {
    const files = carried();

    expect((await mend(files, HELD)).done).toEqual({ mended: 1, refused: [] });
    expect(files.written.get(`${MAIL}.md`)).toBe(noteOf('original: ./Offsite.msg', WHOLE));
    expect((await mend(files, HELD)).read).toStrictEqual([]);
  });

  it('is not read when its note is whole, when the file is no mail, or when a part is not on record', async () => {
    const sheet = 'kb/Docs/Fwd.eml/Costs.xlsx';
    const files = holding({ [MAIL]: 'raw', [`${MAIL}.md`]: noteOf('a: b', 'whole'), [`${sheet}.md`]: MAIL_NOTE });

    expect((await mend(files, [...HELD, sheet, `${sheet}.md`])).read).toStrictEqual([]);
    expect((await mend(carried(), [`${MAIL}.md`])).read).toStrictEqual([]);
    expect((await mend(carried(), [MAIL])).read).toStrictEqual([]);
  });

  it('keeps its note when the new text is empty or lacks the same part', async () => {
    for (const text of [' \n', CUT]) {
      const files = carried();
      const { done } = await mend(files, HELD, { localMarkdown: async () => ok(text) });
      expect(done).toEqual({ mended: 0, refused: [] });
      expect(files.written.get(`${MAIL}.md`)).toBe(MAIL_NOTE);
    }
  });

  it('gets a longer text also when a mail in it speaks of a cut part itself', async () => {
    const files = carried();
    const text = `${WHOLE}\n> ${CUT}`;

    expect((await mend(files, HELD, { localMarkdown: async () => ok(text) })).done.mended).toBe(1);
    expect(files.written.get(`${MAIL}.md`)).toContain('Shall we meet?');
  });

  it('keeps its note when the file cannot be read, and that is only logged', async () => {
    const files = carried();
    const { done, warned } = await mend(files, HELD, { localMarkdown: async () => err({ kind: 'permanent', message: 'damaged' }) });

    expect(done).toEqual({ mended: 0, refused: [] });
    expect(JSON.stringify(warned)).toContain('mend.unread');
    expect(files.written.get(`${MAIL}.md`)).toBe(MAIL_NOTE);
  });

  it('leaves a note with no stamp, and one that is gone', async () => {
    const files = carried(CUT);

    expect((await mend(files, HELD)).done).toEqual({ mended: 0, refused: [] });
    expect(files.written.get(`${MAIL}.md`)).toBe(CUT);
    expect((await mend(holding({ [MAIL]: 'raw' }), HELD)).done).toEqual({ mended: 0, refused: [] });
  });

  it('is told to the caller when the disk does not give or does not take its note', async () => {
    const noWrite = await mend(carried(MAIL_NOTE, { failWritesMatching: MAIL }), HELD);
    const noRead = await mend(carried(MAIL_NOTE, { failReadWith: { kind: 'read-failed', path: MAIL, message: 'locked' } }), HELD);

    expect(noWrite.done).toEqual({ mended: 0, refused: [{ note: `${MAIL}.md`, reason: `write-failed: cannot write ${MAIL}.md` }] });
    expect(noRead.done.refused).toEqual([{ note: `${MAIL}.md`, reason: 'read-failed: locked' }]);
    expect(unmended('kb', noRead.done.refused)).toEqual([{ path: 'Docs/Fwd.eml/Offsite.msg.md', reason: 'the quoted mails could not be put in its note: read-failed: locked' }]);
  });
});
