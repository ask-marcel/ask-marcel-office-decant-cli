import { expect, it } from 'bun:test';
import type { DriveState } from '../domain/site-state.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { shownLacking } from './lacking-notes.ts';

const known: DriveState = {
  name: 'Documents',
  pending: [],
  items: { a: { path: 'a.csv', cTag: 'c1', outputs: ['a.csv.md'] }, b: { path: 'b.csv', cTag: 'c1', outputs: [] } },
  retry: {},
  lacking: ['a', 'b', 'gone'],
};

it('a document that has no note is not looked for on the disk', async () => {
  const disk = createFilesFake({ texts: { 'a.csv.md': 'Caf\uFFFD' } });
  const looked: string[] = [];
  const files = {
    readText: async (path: string): ReturnType<typeof disk.readText> => {
      looked.push(path);
      return disk.readText(path);
    },
  };

  expect([...(await shownLacking(files, known))]).toEqual(['a']);
  expect(looked).toStrictEqual(['a.csv.md']);
});
