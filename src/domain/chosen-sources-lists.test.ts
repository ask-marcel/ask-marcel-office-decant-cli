import { describe, expect, it } from 'bun:test';
import { NOTHING_CHOSEN, missingOfSource, sourceOfKey, withListed, withSource } from './chosen-sources.ts';
import type { ChosenSource } from './chosen-sources.ts';
import { sourceKey } from './sync-state.ts';

// What is chosen of one site at different times, while its list of libraries is still to be read.
const SITE: ChosenSource = { kind: 'site', id: 'site-1', name: 'Projects', since: '2026-10-12' };
const DOCS = { id: 'drive-1', name: 'Documents' };
const PLANS = { id: 'drive-2', name: 'Drawings' };
const DAYS = ['2026-10-12', '2026-10-13', '2026-10-14'];

const both = (first: Partial<ChosenSource>, second: Partial<ChosenSource>): ChosenSource | undefined =>
  withSource(withSource(NOTHING_CHOSEN, { ...SITE, ...first }), { ...SITE, ...second }).sources[0];

const afterList = (held: Partial<ChosenSource>, answered: Partial<ChosenSource>): ChosenSource | undefined =>
  sourceOfKey(withListed({ sources: [{ ...SITE, ...held }], asked: [] }, { ...SITE, ...answered }, [DOCS]), sourceKey(SITE));

describe('two choices of one site', () => {
  it.each([
    ['two libraries are both named', { wanted: ['drive-1'] }, { wanted: ['drive-2'] }, { wanted: ['drive-1', 'drive-2'] }],
    ['all of them holds the one that was named before', { wanted: ['drive-1'] }, {}, { wanted: undefined, open: undefined, unlisted: undefined }],
    ['all of them holds the one that is named after', {}, { wanted: ['drive-1'] }, { wanted: undefined, open: undefined, unlisted: undefined }],
    ['a question stays beside a library that is named', { open: true }, { wanted: ['drive-1'] }, { wanted: ['drive-1'], open: true }],
    ['all of them stays to be listed beside a library that is known', { parts: [DOCS] }, {}, { parts: [DOCS], unlisted: true }],
  ] as const)('%s', (_name, first, second, wish) => {
    expect(both(first, second)).toMatchObject(wish);
  });
});

describe('a list that came', () => {
  it('ends the refusals of the list, and keeps those of a library', () => {
    const refusal = { refused: DAYS.slice(0, 2), asked: '2026-10-13', reason: 'Access denied' };
    const after = afterList({ ...refusal, unlisted: true, parts: [{ ...PLANS, ...refusal }] }, {});

    expect(after).toMatchObject({ refused: undefined, asked: undefined, reason: undefined, unlisted: undefined });
    expect(after?.parts).toEqual([{ ...PLANS, ...refusal }, DOCS]);
  });

  it('leaves what was chosen at another time to a later list', () => {
    expect(afterList({}, { wanted: ['drive-1'] })).toMatchObject({ parts: [DOCS], wanted: undefined, unlisted: true });
    expect(afterList({ wanted: ['drive-1', 'drive-2'] }, { wanted: ['drive-1'] })).toMatchObject({ parts: [DOCS], wanted: ['drive-2'], unlisted: true });
    expect(afterList({ open: true, wanted: ['drive-1'] }, { open: true })).toMatchObject({ open: undefined, wanted: ['drive-1'] });
  });
});

describe('what the copy misses of a site whose list has no access', () => {
  it.each([
    ['its known library, when only the list has none', { unlisted: true, parts: [DOCS] }, ['Projects (Documents)']],
    ['nothing, when the site itself has none', { parts: [DOCS] }, []],
    ['nothing, when no library is known', {}, []],
  ] as const)('%s', (_name, entry, misses) => {
    expect(missingOfSource({ ...SITE, ...entry, refused: DAYS })).toEqual([...misses]);
  });
});
