import { describe, expect, it } from 'bun:test';
import { ASKED_SOURCES } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';

describe('an item that stays refused for days', () => {
  for (const source of ASKED_SOURCES) {
    it(`${source.name}: leaves no copy of an unchanged note under the archive`, async () => {
      const files = createFilesFake();

      for (const day of ['10', '11', '12', '13', '14']) await source.run({ files, now: `2026-09-${day}T10:00:00Z`, refused: true, first: day === '10' });

      expect([...files.written.keys()].filter((path) => path.startsWith('kb/_archive/'))).toStrictEqual([]);
    });
  }
});
