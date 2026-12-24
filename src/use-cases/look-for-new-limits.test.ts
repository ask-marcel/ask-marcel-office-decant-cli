import { describe, expect, it } from 'bun:test';
import { FIRST, NEW_TEAM, STORE, afterFirst, createStoreFiles, day, item, lookAt, lookWith, openWith } from '../test-helpers/look-for-new-harness.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { FILE } from '../test-helpers/look-for-new-harness.ts';

const GROUPS = Array.from({ length: 200 }, (_, index) => item(`g${index}`));
const plansOf = (ids: ReadonlyArray<{ readonly id: string }>): ReadonlyArray<string> => ids.map(({ id }) => `plans:${id}`);

describe('the end of a look', () => {
  it('comes after a time limit, when Microsoft does not answer', async () => {
    const waits: number[] = [];
    // The time is over when the two questions of the look hang.
    const wait = async (ms: number): Promise<void> => {
      waits.push(ms);
      while (calls.filter((call) => call.startsWith('plans:g')).length < 3) await Bun.sleep(1);
    };
    const { look, calls, logger } = lookWith(await afterFirst(), day(2), openWith({ groups: GROUPS, refused: ['plans:g0'], hanging: plansOf(GROUPS.slice(1)) }), STORE, wait);
    const seen = await look.ask({ concurrency: 2 });
    const sources = seen === undefined ? undefined : await look.keep(seen);

    expect(waits).toEqual([180_000]);
    // Two at a time: no question after the two that hang.
    expect(calls.filter((call) => call.startsWith('plans:g'))).toHaveLength(3);
    expect(sources).toMatchObject({ lookedAt: day(2), nextLookAt: day(2, '14:00:00') });
    expect(sources?.failed).toContain('plan');
    expect(logger.calls).toEqual([
      { level: 'info', event: 'new-sources.unlisted', meta: { kind: 'plan', cause: 'permanent' } },
      // 199 groups, the plans of the person, the channels, the libraries, and two lists of notebooks.
      { level: 'warn', event: 'new-sources.cut-short', meta: { unanswered: 204 } },
    ]);
  });

  it.each(['sites', 'teams', 'groups', 'address:g1'])('leaves what it did not hear (%s) for a later look, where it is not new', async (hanging) => {
    const files = createStoreFiles();
    const { look, calls } = lookWith(files, day(1), openWith({ hanging: [hanging] }), STORE, async () => {
      while (!calls.includes(hanging)) await Bun.sleep(1);
      await Bun.sleep(5);
    });
    const seen = await look.ask({ concurrency: 2 });
    const first = seen === undefined ? undefined : await look.keep(seen);

    expect(first?.nextLookAt).toBe(day(1, '14:00:00'));
    expect(first?.answered['site']).toBeUndefined();
    expect((await lookAt(files, day(2), FIRST)).sources).toMatchObject({ new: [], waiting: [], failed: [], nextLookAt: day(3) });
  });

  it('comes after three failures in a row', async () => {
    const files = await afterFirst();
    const { sources, calls } = await lookAt(files, day(2), openWith({ groups: GROUPS, failing: plansOf(GROUPS) }));

    expect(calls.filter((call) => call.startsWith('plans:g')).length).toBeLessThanOrEqual(4);
    expect(sources?.nextLookAt).toBe(day(2, '14:00:00'));
  });

  it('does not come for failures with a refusal between them, which is an answer', async () => {
    const files = await afterFirst();
    const failing = plansOf(GROUPS.filter((_, index) => index % 2 === 0));
    const refused = plansOf(GROUPS.filter((_, index) => index % 2 === 1));
    const { sources, calls } = await lookAt(files, day(2), openWith({ groups: GROUPS, failing, refused }));

    expect(calls.filter((call) => call.startsWith('plans:g'))).toHaveLength(200);
    expect(sources?.nextLookAt).toBe(day(3));
  });

  it('puts what it cut off first in the next look', async () => {
    const files = createStoreFiles();
    await lookAt(files, day(1), openWith({ failing: ['libraries:s1', 'notebooks:own', 'notebooks:s1'] }));
    const { calls } = await lookAt(files, day(1, '14:00:00'), FIRST);

    expect(calls.slice(3, 6)).toEqual(['libraries:s1', 'notebooks:own', 'notebooks:s1']);
  });

  it('with no answer at all keeps what is known, and the next look waits six hours', async () => {
    const failing = ['sites', 'teams', 'groups', 'channels:t1', 'libraries:s1', 'notebooks:own', 'notebooks:s1'];
    const files = createStoreFiles();
    expect((await lookAt(files, day(1), openWith({ failing }))).sources).toMatchObject({ lookedAt: '', nextLookAt: day(1, '14:00:00'), known: [] });
    expect((await lookAt(files, day(1, '13:59:59'), FIRST)).calls).toHaveLength(0);

    expect((await lookAt(files, day(1, '14:00:00'), FIRST)).sources?.firstLook).toEqual({ at: day(1, '14:00:00'), notCopied: 9 });
    const { sources } = await lookAt(files, day(3), openWith({ failing }));
    expect(sources).toMatchObject({ lookedAt: day(1, '14:00:00'), nextLookAt: day(3, '14:00:00'), firstLook: { notCopied: 9 } });
  });
});

describe('what a look keeps', () => {
  it('takes in what the person refused while Microsoft answered', async () => {
    const files = await afterFirst();
    const { look } = lookWith(files, day(2), NEW_TEAM);
    const seen = await look.ask({ concurrency: 2 });
    const kept = JSON.parse(files.written.get(FILE) ?? '{}') as Record<string, unknown>;
    await files.writeText(FILE, JSON.stringify({ ...kept, never: [{ kind: 'team', ...item('t3') }] }));

    expect(seen === undefined ? undefined : await look.keep(seen)).toMatchObject({ lookedAt: day(2), new: [], never: [{ id: 't3' }] });
  });

  it('is nothing when another look came between, or when a later version of the program wrote the file', async () => {
    const files = await afterFirst();
    const { look } = lookWith(files, day(2, '08:01:00'), openWith({ teams: [] }));
    const seen = await look.ask({ concurrency: 2 });
    await lookAt(files, day(2), NEW_TEAM);
    const written = files.written.get(FILE);
    expect(seen === undefined ? undefined : await look.keep(seen)).toMatchObject({ lookedAt: day(2), new: [{ id: 't3' }] });
    expect(files.written.get(FILE)).toBe(written ?? '');

    await files.writeText(FILE, '{ "version": 2 }');
    expect(seen === undefined ? 'nothing seen' : await look.keep(seen)).toBeUndefined();
    expect(files.written.get(FILE)).toBe('{ "version": 2 }');
  });

  it.each([
    ['the knowledge base', { failListWith: { kind: 'read-failed' as const, path: 'kb', message: 'no access' } }],
    ['a folder that is not there', { directories: {} }],
  ])('is nothing, and nobody asks Microsoft, when %s cannot be read', async (_, seed) => {
    const files = createFilesFake(seed);
    const { calls, logger } = await lookAt(files, day(1), FIRST);

    expect([calls, files.writeLog]).toEqual([[], []]);
    expect(logger.calls).toEqual([{ level: 'warn', event: 'new-sources.store-unreadable', meta: undefined }]);
  });
});
