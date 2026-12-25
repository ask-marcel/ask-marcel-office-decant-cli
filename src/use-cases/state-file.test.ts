import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { readState } from './state-file.ts';

const PATH = 'kb/Mailbox/.sync-state.json';

const text = (raw: unknown): ReturnType<typeof ok<string>> | { readonly ok: false; readonly error: { readonly kind: string; readonly message: string } } =>
  typeof raw === 'string' ? ok(raw) : err({ kind: 'malformed', message: 'no text' });

const reading = async (held: string | undefined): Promise<{ readonly read: Awaited<ReturnType<typeof readState<string>>>; readonly told: ReadonlyArray<string> }> => {
  const told: string[] = [];
  const read = await readState(createFilesFake({ texts: held === undefined ? {} : { [PATH]: held } }), PATH, text, ({ kind }) => told.push(kind));
  return { read, told };
};

describe('what a source recorded before', () => {
  it('is nothing when it has no state yet, and is told as unusable when it is no JSON or no state', async () => {
    expect(await reading('"a state"')).toEqual({ read: ok('a state'), told: [] });
    expect(await reading(undefined)).toEqual({ read: ok(undefined), told: [] });
    expect(await reading('')).toEqual({ read: ok(undefined), told: ['invalid-json'] });
    expect(await reading('7')).toEqual({ read: ok(undefined), told: ['malformed'] });
  });

  it('stops the source with the name of the file and the likely reason when the disk refuses it', async () => {
    const files = createFilesFake({ failReadWith: { kind: 'read-failed', path: PATH, message: 'EBUSY: locked' } });

    expect(await readState(files, PATH, text, () => undefined)).toEqual(
      err({
        step: 'readState',
        cause: 'read-failed',
        message: `${PATH} cannot be read (EBUSY: locked). Another program can have it open, or you have no right to read it. The record of this source was not changed, and the next run tries again.`,
      })
    );
  });
});
