import { expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { askRefusedLinks } from './refused-links.ts';
import { withUnwrittenPages } from './update-when-stale.ts';

it('a linked file that has no card is not looked for on the disk', async () => {
  const files = createFilesFake();
  const looked: string[] = [];
  const readText: FilesFake['readText'] = async (path) => {
    looked.push(path);
    return files.readText(path);
  };
  const note = { where: 't1', files: [], links: { 'd1:i1': 'Venue.docx' }, versions: {} };
  const deps = { probe: createDriveReaderFake(), files: { ...files, readText }, clock: createClockFake('2026-09-11T08:00:00Z'), logger: createLoggerFake() };

  expect((await askRefusedLinks(deps, 'kb/Mailbox', [note])).opened).toStrictEqual([]);
  expect(looked).toStrictEqual(['kb/Mailbox/.refused-links.json']);
});

it('the pages that could not be written after the sources are a line of their own, and none is there without one', () => {
  const outcome = withUnwrittenPages({ ok: true, value: [] }, 2);

  expect(outcome.ok ? outcome.value : []).toMatchObject([{ id: 'pages', kind: 'pages', source: 'pages', summary: { failed: 2 } }]);
  expect(withUnwrittenPages({ ok: true, value: [] }, 0)).toStrictEqual({ ok: true, value: [] });
});
