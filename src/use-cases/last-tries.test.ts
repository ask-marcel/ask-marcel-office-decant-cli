import { describe, expect, it } from 'bun:test';
import { canPass } from '../domain/retry-policy.ts';
import { ASKED_SOURCES } from '../test-helpers/ask-again-sources.ts';
import type { AskedSource } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLastTries } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';

const counting = (): { readonly hurried: () => number; readonly lastTries: LastTries } => {
  let hurried = 0;
  const lastTries = createLastTries(async (work) => {
    hurried += 1;
    return work();
  });
  return { hurried: () => hurried, lastTries };
};

const answers = async (lastTries: LastTries, said: string): Promise<ReadonlyArray<string | undefined>> => {
  const given: (string | undefined)[] = [];
  for (const word of said.split(' ')) {
    given.push(
      await lastTries(
        async () => word,
        (answer) => (answer === 'unsure' ? undefined : answer === 'busy')
      )
    );
  }
  return given;
};

describe('the last tries of a run', () => {
  it('are made without waits, and end after three busy answers in a row', async () => {
    const { lastTries, hurried } = counting();

    expect(await answers(lastTries, 'busy busy busy busy good')).toEqual(['busy', 'busy', 'busy', undefined, undefined]);
    expect(hurried()).toBe(3);
  });

  it('go on when Microsoft answers in between, and an answer that cannot tell does not count', async () => {
    expect(await answers(counting().lastTries, 'busy busy good busy busy good')).toEqual(['busy', 'busy', 'good', 'busy', 'busy', 'good']);
    expect(await answers(counting().lastTries, 'busy busy unsure busy good')).toEqual(['busy', 'busy', 'unsure', 'busy', undefined]);
  });

  it('are counted again from zero for each source', async () => {
    const lastTries = createLastTries(async (work) => work());
    const source = lastTries.fromZero(async (said: string) => answers(lastTries, said));

    expect(await source('busy busy busy busy')).toEqual(['busy', 'busy', 'busy', undefined]);
    expect(await source('busy good')).toEqual(['busy', 'good']);
  });

  it('keep the waits for a read of many pages', async () => {
    const { lastTries, hurried } = counting();

    expect(
      await lastTries(
        async () => 'pages',
        () => false,
        true
      )
    ).toBe('pages');
    expect(hurried()).toBe(0);
  });
});

const GIVEN_UP_DAY = '2026-09-10';

const givenUp = async (source: AskedSource): Promise<FilesFake> => {
  const files = createFilesFake();
  for (const hour of ['10', '11', '12']) await source.run({ files, now: `${GIVEN_UP_DAY}T${hour}:00:00Z`, refused: true, first: hour === '10' });
  return files;
};

const landed = (files: FilesFake, source: AskedSource): boolean => [...files.written.keys(), ...files.binary.keys()].some((path) => path.endsWith(source.landed));

// What the disk refuses is written each day from what the run read already: it asks Microsoft nothing.
const ASKING = ASKED_SOURCES.filter((source) => !source.name.endsWith('the disk refuses'));

const leaving: LastTries = async () => undefined;

describe('an item out of tries, asked for on a later day', () => {
  for (const source of ASKING) {
    it(`${source.name}: is left as it is when the tries of the run are over, and the next run of the day asks for it`, async () => {
      const files = await givenUp(source);

      const left = await source.run({ files, now: '2026-09-11T10:00:00Z', refused: false, first: false, lastTries: leaving });
      expect(left.ok && left.value.summary.failed).toBe(0);
      expect(left.ok && left.value.notes.givenUp.length).toBe(1);
      expect(landed(files, source)).toBe(false);

      await source.run({ files, now: '2026-09-11T11:00:00Z', refused: false, first: false, lastTries: createLastTries(async (work) => work()) });
      expect(landed(files, source)).toBe(true);
    });

    it(`${source.name}: is no last try while it has tries left`, async () => {
      const files = createFilesFake();

      await source.run({ files, now: `${GIVEN_UP_DAY}T10:00:00Z`, refused: false, first: true, lastTries: leaving });

      expect(landed(files, source)).toBe(true);
    });
  }
});

// The refusals of the test sources that say Microsoft is busy; an event, a post and a page are refused
// for good there.
const SAYS_BUSY = ASKING.filter((source) => !['an event that cannot be read', 'a post of a channel', 'a page of a notebook'].includes(source.name));

describe('the last try of an item', () => {
  const heard = async (source: AskedSource, refused: boolean): Promise<ReadonlyArray<boolean | undefined>> => {
    const files = await givenUp(source);
    const said: (boolean | undefined)[] = [];
    const lastTries: LastTries = async (work, busy) => {
      const answer = await work();
      said.push(busy(answer));
      return answer;
    };
    await source.run({ files, now: '2026-09-11T10:00:00Z', refused, first: false, lastTries });
    return said;
  };

  for (const source of ASKING) {
    it(`${source.name}: tells that Microsoft is busy only when it is`, async () => {
      expect((await heard(source, true)).includes(true)).toBe(SAYS_BUSY.includes(source));
      expect((await heard(source, false)).includes(true)).toBe(false);
    });
  }
});

describe('a cause that can pass', () => {
  it('is a busy or silent Microsoft, a sign-in that ended, or a disk that refused the write', () => {
    for (const reason of [
      'transient: timeout',
      'throttled: 429',
      'auth: expired',
      'write-failed',
      'write-failed: disk full',
      'the pictures could not be read: transient: busy',
      'Plan.pdf: write-failed: disk full',
    ])
      expect(canPass(reason)).toBe(true);
  });

  it('is not a file that cannot be converted, or a word inside another one', () => {
    for (const reason of ['unrenderable: no text', 'permanent: not found', 'permanent: a write-failed-note', 'nontransient: x', 'rewrite-failed'])
      expect(canPass(reason)).toBe(false);
  });
});
