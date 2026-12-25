import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import { createBunLocalFiles, createDiskFileReader } from './local-file-reader.ts';

const root = mkdtempSync(join(tmpdir(), 'contoso-local-'));
const DECK = join(root, 'Deck.pptx');
writeFileSync(DECK, new Uint8Array([80, 75, 3, 4]));
utimesSync(DECK, new Date('2026-11-20T08:00:00Z'), new Date('2026-11-20T08:00:00Z'));
mkdirSync(join(root, 'Projets'));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

type Recorded = { readonly name: string; readonly params: Record<string, string>; readonly local: boolean };

const REF = { driveId: 'local', itemId: 'local' };

const readerFor = (
  answers: Readonly<Partial<Record<string, Result<unknown, DriveReaderError>>>>,
  path = DECK
): { reader: ReturnType<typeof createDiskFileReader>; recorded: Recorded[] } => {
  const recorded: Recorded[] = [];
  const reader = createDiskFileReader(async (name, params, local) => {
    recorded.push({ name, params, local: local ?? false });
    return answers[name] ?? ok({});
  }, path);
  return { reader, recorded };
};

describe('reading a file on the disk the way a library file is read', () => {
  // The run sends this command to the child process, which it stops at --convert-timeout.
  it('the text is read from the path by the local command, with the metadata of the file', async () => {
    const { reader, recorded } = readerFor({ 'convert-local-file-to-markdown': ok({ text: '# Roadmap' }) });

    expect(await reader.markdown(REF)).toEqual({ ok: true, value: '# Roadmap' });
    expect(recorded).toEqual([{ name: 'convert-local-file-to-markdown', params: { path: DECK, includeMetadata: 'true' }, local: true }]);
  });

  it('the pictures of a Word document are asked for in the text when the conversion wants them', async () => {
    const { reader, recorded } = readerFor({ 'convert-local-file-to-markdown': ok({ text: 'Body' }) });

    await reader.markdown(REF, { pictures: true });

    expect(recorded[0]?.params).toEqual({ path: DECK, includeMetadata: 'true', inlineImages: 'true' });
  });

  it('a mail, and a zip that can hold one, is asked for with the mails it quotes', async () => {
    const { reader, recorded } = readerFor({ 'convert-local-file-to-markdown': ok({ text: 'Yes.', files: [] }) }, 'kb/Venue.msg');

    await reader.markdown(REF);
    await reader.localMarkdown('kb/Venue.eml');
    await reader.localArchive('kb/Files.zip');

    expect(recorded.map((call) => call.params)).toEqual([
      { path: 'kb/Venue.msg', includeMetadata: 'true', keepQuoted: 'true' },
      { path: 'kb/Venue.eml', includeMetadata: 'true', keepQuoted: 'true' },
      { path: 'kb/Files.zip', includeMetadata: 'true', keepQuoted: 'true' },
    ]);
  });

  it('what the library leaves out of the text is said in plain words', async () => {
    const hint = "> _Table omitted: this sheet's used range is ~60,006 cells (10,001 rows × 6 cols), over the `--max-cells` 50,000 render cap._";
    const { reader } = readerFor({ 'convert-local-file-to-markdown': ok({ text: hint }) });

    const text = '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._';
    expect(await reader.markdown(REF)).toEqual({ ok: true, value: text });
  });

  it('a refusal of the local command is passed back to the conversion', async () => {
    const { reader } = readerFor({ 'convert-local-file-to-markdown': err({ kind: 'permanent', message: 'the conversion took longer than 1 s and was stopped' }) });

    expect(await reader.markdown(REF)).toEqual({ ok: false, error: { kind: 'permanent', message: 'the conversion took longer than 1 s and was stopped' } });
  });

  it('the pictures a document embeds are read from the path by the local command', async () => {
    const { reader, recorded } = readerFor({ 'extract-local-file-images': ok({ count: 1, media: [{ path: 'ppt/media/image1.png', base64: 'AQI=' }] }) });

    expect(await reader.images(REF)).toEqual({ ok: true, value: [{ path: 'ppt/media/image1.png', bytes: new Uint8Array([1, 2]) }] });
    expect(recorded).toEqual([{ name: 'extract-local-file-images', params: { path: DECK }, local: true }]);
  });

  // The render uploads the file to OneDrive. ask-marcel-office-sync does not send a file of the disk there.
  it('a PDF render is refused as unrenderable, and no command is called', async () => {
    const { reader, recorded } = readerFor({});

    const rendered = await reader.pdf(REF);

    expect(rendered.ok === false && rendered.error.kind).toBe('unrenderable');
    expect(recorded).toHaveLength(0);
  });

  it('the bytes of the file are read from the disk, and a file that cannot be read gives an error', async () => {
    expect(await readerFor({}).reader.bytes(REF)).toEqual({ ok: true, value: new Uint8Array([80, 75, 3, 4]) });

    const missing = await readerFor({}, join(root, 'Absent.pptx')).reader.bytes(REF);

    expect(missing.ok === false && missing.error.kind).toBe('permanent');
  });

  it('a zip or a saved email inside the conversion is read from its own path by the local command', async () => {
    const { reader, recorded } = readerFor({ 'convert-local-file-to-markdown': ok({ text: 'Member' }) });

    expect(await reader.localMarkdown('C:/scratch/member.docx')).toEqual({ ok: true, value: 'Member' });
    expect(recorded).toEqual([{ name: 'convert-local-file-to-markdown', params: { path: 'C:/scratch/member.docx', includeMetadata: 'true' }, local: true }]);
  });

  it('the members of an archive come back with their text', async () => {
    const { reader } = readerFor({ 'convert-local-file-to-markdown': ok({ count: 1, files: [{ path: 'a.txt', text: 'A' }] }) });

    expect(await reader.localArchive('C:/scratch/Bundle.zip')).toMatchObject({ ok: true, value: [{ path: 'a.txt', text: 'A' }] });
  });
});

describe('telling what a path of the disk names', () => {
  it('a path is made full, with its name and its folder, and a path in the export folder is told apart', () => {
    const local = createBunLocalFiles();
    const kb = join(root, 'kb');

    expect(local.locate(DECK, kb)).toEqual({ full: DECK, name: 'Deck.pptx', folder: root, inExport: false });
    expect(local.locate(join(kb, 'Picked', 'Plan.docx.md'), kb).inExport).toBe(true);
    expect(local.locate(kb, kb).inExport).toBe(true);
    expect(local.locate(join(root, 'kb-old', 'Plan.docx'), kb).inExport).toBe(false);
  });

  it('a file comes back with its size and the time it changed, a folder as a folder, and a missing path as missing', async () => {
    const local = createBunLocalFiles();

    expect(await local.stat(DECK)).toEqual({ ok: true, value: { kind: 'file', size: 4, modified: '2026-11-20T08:00:00.000Z' } });
    expect(await local.stat(join(root, 'Projets'))).toEqual({ ok: true, value: { kind: 'folder' } });
    expect(await local.stat(join(root, 'Absent.pptx'))).toEqual({ ok: true, value: { kind: 'missing' } });
  });
});
