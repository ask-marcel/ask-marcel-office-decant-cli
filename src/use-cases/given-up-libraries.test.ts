import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { withGivenUpAgain } from './given-up-again.ts';

const PATH = 'kb/Sites/Contoso/.sync-state.json';

const readBack = async (state: object): Promise<unknown> => {
  const read = await withGivenUpAgain(createFilesFake({ texts: { [PATH]: JSON.stringify(state) } })).readText(PATH);
  return read.ok ? JSON.parse(read.value) : undefined;
};

describe('the documents of a site that version 0.3.0 gave up', () => {
  it('get a day long ago when they can still arrive: the disk refused the write, or Microsoft did not answer', async () => {
    const retry = {
      disk: { attempts: 3, reason: 'write-failed: disk full' },
      busy: { attempts: 3, reason: 'transient: timeout' },
      damaged: { attempts: 3, reason: 'unrenderable: no text' },
      open: { attempts: 2, reason: 'write-failed: disk full' },
      unsaid: { attempts: 3 },
    };

    expect(await readBack({ version: 1, drives: { one: { name: 'Documents', retry }, two: { name: 'Pages' }, odd: 'x' } })).toStrictEqual({
      version: 1,
      drives: {
        one: { name: 'Documents', retry: { ...retry, disk: { ...retry.disk, asked: '1970-01-01' }, busy: { ...retry.busy, asked: '1970-01-01' } } },
        two: { name: 'Pages' },
        odd: 'x',
      },
    });
  });

  it('are left as they are when the state holds no libraries', async () => {
    expect(await readBack({ version: 1, drives: ['one'] })).toStrictEqual({ version: 1, drives: ['one'] });
  });
});
