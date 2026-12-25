import { describe, expect, it } from 'bun:test';
import { SHARED, SOURCES, WHOLE, copiesOf, holding, isMarked, run, waiting, worldOf } from '../test-helpers/repair-world.ts';

describe('the words that somebody wrote into a note of version 0.3.0, after the first update', () => {
  for (const source of SOURCES) {
    it(`are below the text or in a copy of the old note: ${source.name}`, async () => {
      const added = await holding(source, (note) => `${note}\nAsk Ben\n`);
      await run(added.files, {}, worldOf(WHOLE));
      expect(added.files.written.get(added.path)).toEndWith('Yes.\n\n> Shall we meet?\n\nAsk Ben\n');
      expect(copiesOf(added.files)).toEqual([added.held]);
      expect(added.files.written.get('kb/_sync-report.md')).toContain(
        '\n1 note in which somebody had written was written again. A copy of it, as it was, is in _archive/2026-09-10/.\n'
      );

      for (const change of [(note: string): string => note.replace('Yes.', 'Yes, says Ben.'), (note: string): string => note.replace('\n---\n', '\nmy note: mine\n---\n')]) {
        const { files, path, held } = await holding(source, change);
        await run(files, {}, worldOf(WHOLE));
        expect(files.written.get(path)).toContain('> Shall we meet?');
        expect(files.written.get(path)).not.toMatch(/Ben|mine/);
        expect(copiesOf(files)).toEqual([held]);
        expect(path.replace('kb/', 'kb/_archive/2026-09-10/')).toBe([...files.written.keys()].find((one) => one.includes('/_archive/')) ?? '');
      }
    });
  }
});

const MARKED = SOURCES.filter(({ note, state }) => note.endsWith('.msg') && !state.includes('SharePoint'));

describe('the mark of a note that a repair still has to write', () => {
  for (const source of MARKED) {
    it(`goes away with the write, which keeps the words: ${source.name}`, async () => {
      const { files, held } = await waiting(source);
      await run(files, {}, worldOf(WHOLE));

      expect(isMarked(files, source)).toBe(false);
      expect(copiesOf(files)).toContain(held);
    });
  }

  it.each([
    ['a mail', { mail: { failMessages: { m1: { kind: 'auth', message: 'the sign-in ended' } } } }],
    ['a mail', { mail: { failAttachmentList: { kind: 'throttled', message: 'busy' } } }],
    ['a mail', { mail: { failAttachmentList: { kind: 'permanent', message: 'no access' } } }],
    ['a group inbox', { mail: { failAttachmentList: { kind: 'throttled', message: 'busy' } } }],
    ['a meeting', { calendar: { ...worldOf(WHOLE).calendar, failEvents: ['e1'] } }],
    ['a meeting', { calendar: { ...worldOf(WHOLE).calendar, failListing: ['e1'] } }],
    ['a chat links to', { chat: { failLinks: { [SHARED]: { kind: 'throttled', message: 'busy' } } } }],
  ] as const)('stays while the file of %s was not looked at, also after its three tries, so the words are safe in the later one', async (kind, refused) => {
    const source = MARKED.find(({ name }) => name.endsWith(kind)) ?? MARKED[0];
    if (source === undefined) throw new Error('no source');
    const { files, path, held } = await waiting(source);
    for (const day of ['10', '11', '12', '13']) {
      await run(files, {}, { ...worldOf(WHOLE), ...refused, now: `2026-09-${day}T10:00:00Z` });
      expect([isMarked(files, source), files.written.get(path)]).toEqual([true, held]);
    }

    await run(files, {}, { ...worldOf(WHOLE), now: '2026-09-14T10:00:00Z' });

    expect(isMarked(files, source)).toBe(false);
    expect(copiesOf(files)).toContain(held);
  });

  it.each([
    ['a mail', { mail: { conversations: {} } }],
    ['a meeting', { calendar: { ...worldOf(WHOLE).calendar, changes: [{ id: 'e1', removed: true }] } }],
  ] as const)('goes away with %s that is gone at the source, whose note goes to the archive as it is', async (kind, gone) => {
    const source = MARKED.find(({ name }) => name.endsWith(kind)) ?? MARKED[0];
    if (source === undefined) throw new Error('no source');
    const { files, held } = await waiting(source);
    await run(files, {}, { ...worldOf(WHOLE), ...gone });

    expect(isMarked(files, source)).toBe(false);
    expect(copiesOf(files)).toContain(held);
  });
});
