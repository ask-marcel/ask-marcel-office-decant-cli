import { expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { whileRunning } from './watch-sources.ts';

it('each read of a source counts as work, and each change goes through the one that can hold it back', async () => {
  const through: string[] = [];
  const files = whileRunning(createFilesFake({ texts: { 'kb/a.md': 'words' } }), {
    here: async (work) => {
      through.push('read');
      return work();
    },
    onDisk: async (change) => {
      through.push('change');
      return change();
    },
  });

  expect(await files.readText('kb/a.md')).toMatchObject({ ok: true, value: 'words' });
  await files.readBytes('kb/a.md');
  await files.listDirectoryNames('kb');
  expect(await files.exists('kb/a.md')).toMatchObject({ ok: true, value: true });
  expect(through).toEqual(['read', 'read', 'read', 'read']);

  await files.writeText('kb/b.md', 'new');
  await files.writeBytes('kb/c.bin', new Uint8Array([1]));
  await files.move('kb/b.md', 'kb/d.md');
  expect(through.slice(4)).toEqual(['change', 'change', 'change']);
  expect(await files.readText('kb/d.md')).toMatchObject({ ok: true, value: 'new' });
});
