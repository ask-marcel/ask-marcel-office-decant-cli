import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerConversion } from './convert-child.ts';

const folder = mkdtempSync(join(tmpdir(), 'ask-marcel-office-sync-encodings-'));

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const converted = async (name: string, bytes: Uint8Array): Promise<unknown> => {
  const path = join(folder, name);
  writeFileSync(path, bytes);
  return JSON.parse(await answerConversion(JSON.stringify({ path })));
};

const latin = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, 'latin1'));
const wide = (text: string): Uint8Array => new Uint8Array(Buffer.from(`\uFEFF${text}`, 'utf16le'));

describe('the child process on a text that Windows wrote', () => {
  it('reads the accents of a Windows-1252 table, page, text and XML file', async () => {
    expect(await converted('Prix.csv', latin('Nom,Prix\nCaf\u00E9,5\n'))).toMatchObject({ ok: true, value: { text: '| Nom | Prix |\n| --- | --- |\n| Café | 5 |' } });
    expect(await converted('Page.html', latin('<p>R\u00E9sum\u00E9</p>'))).toMatchObject({ ok: true, value: { text: 'Résumé' } });
    expect(await converted('Note.txt', latin('M\u00FCller'))).toMatchObject({ ok: true, value: { text: 'Müller' } });
    expect(await converted('Data.xml', latin('<a>\u00E9</a>'))).toMatchObject({ ok: true, value: { text: '<a>é</a>' } });
  });

  it('reads a UTF-16 table, text and XML file', async () => {
    expect(await converted('Unicode.csv', wide('Nom,Prix\nCafé,5\n'))).toMatchObject({ ok: true, value: { text: '| Nom | Prix |\n| --- | --- |\n| Café | 5 |' } });
    expect(await converted('Wide.txt', wide('Müller'))).toMatchObject({ ok: true, value: { text: 'Müller' } });
    expect(await converted('Wide.xml', wide('<a>é</a>'))).toMatchObject({ ok: true, value: { text: '<a>é</a>' } });
  });

  it('does not change the file on the disk, and names a file that is not there', async () => {
    const file = latin('Caf\u00E9,5\n');
    await converted('Kept.csv', file);

    expect(new Uint8Array(readFileSync(join(folder, 'Kept.csv')))).toEqual(file);
    expect(JSON.parse(await answerConversion(JSON.stringify({ path: join(folder, 'Gone.csv') })))).toMatchObject({ ok: false, error: { status: 404 } });
  });
});
