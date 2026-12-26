import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { message } from '../test-helpers/repair-world.ts';
import { withFolders } from '../test-helpers/whole-copy-world.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

const FILES = ['Seats.csv', 'Doc.docx', 'Letter.pdf', 'Talk.msg'].map((name, at) => ({
  id: `a${at + 1}`,
  name,
  contentType: '',
  size: 10,
  kind: 'file' as const,
  isInline: false,
}));

const get = async (files: FilesFake, day: string): Promise<boolean> => {
  const { getOne } = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt: createPromptFake([]),
    logger: createLoggerFake(),
    progress: createProgressFake(),
    clock: createClockFake(`2026-09-${day}T10:00:00Z`),
    reader: createDriveReaderFake({}),
    mail: createMailReaderFake({
      conversations: { c1: [message] },
      bodies: { m1: 'Hello.' },
      attachments: { m1: FILES },
      attachmentTexts: Object.fromEntries(FILES.map(({ id, name }) => [id, `The text of ${name}.`])),
    }),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  return (await getOne({ target: { kind: 'mail', id: 'm1' }, maxBytes: 1_000_000 })).ok;
};

describe('a mail that is fetched by hand a second time', () => {
  it('has a copy of each note that somebody wrote in, as it was, and no copy without words of a person', async () => {
    const files = withFolders(createFilesFake());
    expect(await get(files, '10')).toBe(true);
    const mine = [...files.written].filter(([path]) => path.endsWith('.md')).map(([path, text]) => [path, `${text}\nAsk Ben.\n`] as const);
    expect(mine).toHaveLength(FILES.length + 1);
    for (const [path, text] of mine) files.written.set(path, text);
    expect(await get(files, '11')).toBe(true);

    const copies = new Map([...files.written].filter(([path]) => path.startsWith('kb/_archive/')));
    expect(mine.filter(([path, text]) => copies.get(path.replace('kb/', 'kb/_archive/2026-09-11/')) !== text)).toStrictEqual([]);
    expect([...copies].filter(([, text]) => !text.includes('Ask Ben.'))).toStrictEqual([]);
  });
});
