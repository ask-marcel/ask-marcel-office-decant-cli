import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { version } from '../package.json';
import { QUOTED_PART_MARKER } from '../src/domain/quoted-part.ts';

// The changelog is what a caller reads before an upgrade, so each version keeps one form: its number
// and date, and what a caller has to change. A version of package.json with no section, as every one
// was until 2026-12-22, tells nobody what is in it.

type Section = { readonly title: string; readonly body: string };

const sections = async (): Promise<ReadonlyArray<Section>> => {
  const text = await Bun.file(join(import.meta.dir, '..', 'CHANGELOG.md')).text();
  return text
    .split(/^## /m)
    .slice(1)
    .map((section) => ({ title: section.split('\n', 1).join(''), body: section }));
};

describe('the changelog', () => {
  it('starts with what is not released yet, then one section for each version with its number and its date, the newest first', async () => {
    const [first, ...released] = (await sections()).map(({ title }) => title);

    expect(first).toBe('Unreleased');
    expect(released.filter((title) => !/^\d+\.\d+\.\d+ \(\d{4}-\d{2}-\d{2}\)$/.test(title))).toStrictEqual([]);
    const dates = released.map((title) => title.slice(-11, -1));
    expect(dates).toEqual(dates.toSorted().toReversed());
  });

  it('has the version of package.json as its newest release', async () => {
    expect((await sections())[1]?.title.split(' ', 1)).toEqual([version]);
  });

  it('says in the section of what comes next what a caller has to change', async () => {
    expect((await sections())[0]?.body).toContain('\n### Changes for callers\n');
  });

  // The library marks the same place with a line of its own, and a caller who cut the notes at that one
  // would find it in none of them.
  it('gives the marker of the quoted part as the notes hold it', async () => {
    expect((await sections()).map(({ body }) => body).join('')).toContain(QUOTED_PART_MARKER);
  });
});
