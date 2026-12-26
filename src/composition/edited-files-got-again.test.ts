import { expect, it } from 'bun:test';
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

const FILES = ['Plan.docx', 'Table.xlsx', 'Paper.pdf'].map((name, at) => ({ id: `a${at}`, name, contentType: '', size: 10, kind: 'file' as const, isInline: false }));

const get = async (files: FilesFake, day: string, version: string): Promise<boolean> => {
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
      attachmentTexts: Object.fromEntries(FILES.map(({ id }) => [id, 'Text.'])),
      attachmentRaw: Object.fromEntries(FILES.map(({ id }) => [id, `${id} ${version}`])),
    }),
    api: { graph: {}, fs: {}, sleep: async () => undefined, commands: {} },
  });
  return (await getOne({ target: { kind: 'mail', id: 'm1' }, maxBytes: 1_000_000 })).ok;
};

it('the files of a mail that is fetched by hand again have a copy each as somebody changed them, and none when nobody did', async () => {
  const files = withFolders(createFilesFake());
  expect(await get(files, '10', 'v1')).toBe(true);
  expect(await get(files, '11', 'v2')).toBe(true);
  const originals = [...files.binary.keys()];
  expect(originals).toHaveLength(FILES.length);
  expect(originals.filter((path) => !path.startsWith('kb/Picked/'))).toStrictEqual([]);

  for (const path of originals) files.binary.set(path, new TextEncoder().encode(`mine ${path}`));
  expect(await get(files, '12', 'v2')).toBe(true);

  const copies = [...files.binary].filter(([path]) => path.includes('/_archive/')).map(([path, held]) => [path, new TextDecoder().decode(held)]);
  expect(copies).toEqual(originals.map((path) => [path.replace('kb/', 'kb/_archive/2026-09-12/'), `mine ${path}`]));
  expect(originals.filter((path) => !new TextDecoder().decode(files.binary.get(path)).endsWith('v2'))).toStrictEqual([]);
});
