import { describe, expect, it } from 'bun:test';
import { isChangedHead, partsOfCard, reasonsIn, reasonsSaid } from './card-head.ts';
import { renderLinkCard } from './link-card.ts';

const link = { threadId: 't', title: 'Prices.csv', url: 'https://contoso.sharepoint.com/a', inMessage: '2026-05-12T09:31:00Z', zone: 'UTC' };

describe('a card in two parts', () => {
  it('has what is missing of the file in its head, and only the text below', () => {
    const { head, text } = partsOfCard(renderLinkCard({ ...link, note: 'throttled: busy', body: 'Yes.\nNo.' }));
    expect([text.trim(), head.filter((line) => line.length > 0)]).toEqual(['Yes.\nNo.', ['# Prices.csv', 'Pointed at on 2026-05-12.', 'Not all of it was read: throttled: busy']]);
  });
});

describe('the reasons of version 0.3.0 for a file that it left out', () => {
  const reasonsOf = (notes: ReadonlyArray<string>, report: string): ReadonlyArray<string> => reasonsIn(new Set(notes.flatMap(reasonsSaid)), report);
  const carried = (reason: string, file = ''): string => `# a.csv\n\nCarried by Jane Doe on 2026-09-08.${file} ${reason}`;

  it('are those that a card and the report have', () => {
    const report = '- t/note.md: a.csv: throttled: busy  \n- b.csv: BadRequest: no\n- c.csv: transient: late';
    expect(reasonsOf([carried('throttled: busy  ')], report)).toEqual(['throttled: busy']);
    expect(reasonsOf([carried('permanent: BadRequest: no', ' The file is [a (1).csv](a.csv).')], report)).toEqual(['permanent: BadRequest: no']);
    expect(reasonsOf(['Carried on 2026-09-08. throttled: busy', 'Pointed at on 2026-09-08. transient: late'], report)).toEqual(['throttled: busy', 'transient: late']);
  });

  it.each([
    ['- [a.csv](_attachments/a.csv.md) (10 B), throttled: busy ', 'throttled: busy'],
    ['- [a [1].csv](<_attachments/a (1).csv.md>) (1.5 MB), throttled: busy', 'throttled: busy'],
    ['- [a.csv](2026-09-08/_linked/a.csv.md): throttled: busy (429), later', 'throttled: busy (429), later'],
  ])('are those too that a mail or a chat day gives: %s', (line, reason) => {
    expect(reasonsOf([`Yes.\n${line}\nNo.`], `- a.csv: ${reason}`)).toEqual([reason]);
  });

  it.each(['- [a.csv](a.csv.md) (10 B), throttled: busy, says Ben', 'see - [a.csv](a.csv.md): throttled: busy', '- a.csv: throttled: busy', '- [a.csv](a.csv.md) (10 B)'])(
    'are none in a line that is another one: %s',
    (line) => {
      expect(reasonsOf([line], '- a.csv: throttled: busy')).toStrictEqual([]);
    }
  );

  it('are none that somebody changed, or that stand anywhere else', () => {
    expect(reasonsOf([carried('throttled: busy, says Ben')], '- a.csv: throttled: busy')).toStrictEqual([]);
    expect(reasonsOf([carried('throttled: busy')], 'a.csv: throttled: busy\n- a.csv: throttled: busy today')).toStrictEqual([]);
    expect(reasonsOf([`mine: ${carried('late').split('\n')[2] ?? ''}`, 'Yes.', 'Carried by Jane Doe on 2026-09-08.'], '- a.csv: late')).toStrictEqual([]);
  });
});

describe('a head that somebody changed', () => {
  const names = { name: 'a.csv', sender: 'Jane Doe' };
  const isChanged = (line: string, reasons: ReadonlyArray<string> = []): boolean => isChangedHead(['# a.csv', '', line], names, '# a.csv\n\n', reasons);

  it('is one with a reason that nobody gave', () => {
    expect(isChanged('Carried by Jane Doe on 2026-09-08. throttled: busy', ['throttled: busy'])).toBe(false);
    expect(isChanged('Carried by Jane Doe on 2026-09-08. throttled: busy Ask Ben.', ['throttled: busy'])).toBe(true);
    expect(isChanged('Carried by Jane Doe on 2026-09-08. Stryker was here!')).toBe(true);
  });

  it('is one with a word before the day', () => {
    for (const line of ['Carried by Jane Doe on Monday 2026-09-08.', 'Pointed at on or about 2026-09-08.', '2026-09-08.', 'Ask Ben']) expect(isChanged(line)).toBe(true);
    expect(isChanged('Pointed at on 2026-09-08.')).toBe(false);
  });
});
