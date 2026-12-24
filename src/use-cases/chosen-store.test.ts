import { describe, expect, it } from 'bun:test';
import type { Chosen } from '../domain/chosen-sources.ts';
import { NOTHING_CHOSEN } from '../domain/chosen-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createChosenStore } from './chosen-store.ts';

const PATH = 'kb/.chosen-sources.json';
const CHOSEN: Chosen = { sources: [{ kind: 'team', id: 'team-1', name: 'Sales' }], asked: [] };

describe('the file of what was chosen, on the disk', () => {
  it('gives back what was saved, and nothing chosen before there is a file', async () => {
    const store = createChosenStore(createFilesFake(), 'kb');

    expect(await store.load()).toEqual({ ok: true, value: NOTHING_CHOSEN });
    expect(await store.save(CHOSEN)).toEqual({ ok: true, value: undefined });
    expect(await store.load()).toEqual({ ok: true, value: CHOSEN });
  });

  it('stops the run when it is damaged, names the file, and says what to do', async () => {
    const store = createChosenStore(createFilesFake({ texts: { [PATH]: '{' } }), 'kb');

    const message = `${PATH} is damaged (it is not JSON). Nothing was copied, and your copy stays as it is. Put an earlier version of this file back. If you have none, delete the file and choose your sources again.`;

    expect(await store.load()).toEqual({ ok: false, error: { step: 'loadChosen', cause: 'malformed', message } });
  });

  it('stops the run when the disk does not give it: that is not the same as no file', async () => {
    const files = { ...createFilesFake(), readText: async () => ({ ok: false as const, error: { kind: 'read-failed' as const, path: PATH, message: 'EIO' } }) };

    const message = `${PATH} cannot be read (EIO). Nothing was copied, and your copy stays as it is. Close each program that uses this file, then run again.`;

    expect(await createChosenStore(files, 'kb').load()).toEqual({ ok: false, error: { step: 'loadChosen', cause: 'read-failed', message } });
  });

  it('says when it cannot be written', async () => {
    const store = createChosenStore(createFilesFake({ failWritesMatching: '.chosen-sources.json' }), 'kb');

    expect(await store.save(CHOSEN)).toMatchObject({
      ok: false,
      error: { step: 'saveChosen', cause: 'write-failed', message: expect.stringContaining(`${PATH} will not write: `) },
    });
  });
});
