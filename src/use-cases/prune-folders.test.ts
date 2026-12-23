import { describe, expect, it } from 'bun:test';
import type { Change } from '../domain/change-row.ts';
import { ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import type { PruneDiskFakeSeed } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

type Pruned = { readonly rows: ReadonlyArray<Change>; readonly outcome: Awaited<ReturnType<ReturnType<typeof createPrune>>> };

const prune = async (files: FilesFake, seed: PruneDiskFakeSeed = {}, dryRun = false): Promise<Pruned> => {
  const rows: Change[] = [];
  const outcome = await createPrune({
    files,
    disk: createPruneDiskFake(files, seed),
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok([]),
    owesDelete: async () => undefined,
  })({
    days: 7,
    dryRun,
    skip: [],
    keepFolders: [],
    keepList: new Set(),
    recordChanges: async (changes) => {
      rows.push(...changes);
      return ok(undefined);
    },
  });
  return { rows, outcome };
};

describe('pruning the archive', () => {
  it('a day folder older than the limit goes whole, a younger one stays, and a folder whose name is no day stays', async () => {
    const files = createFilesFake({
      texts: {
        'kb/_archive/2026-10-13/Mailbox/threads/x/budget.md': 'old copy',
        'kb/_archive/2026-10-13-2/To Do/Tasks/undated/Send invites.md': 'old copy',
        'kb/_archive/2026-11-30/Calendar/2026-11-30/Retro.md': 'recent copy',
        'kb/_archive/kept by hand/notes.md': 'mine',
      },
      directories: { 'kb/_archive': ['2026-10-13', '2026-10-13-2', '2026-11-30', 'kept by hand'] },
    });
    const { rows, outcome } = await prune(files);

    expect([...files.written.keys()].toSorted(compareText)).toStrictEqual(['kb/_archive/2026-11-30/Calendar/2026-11-30/Retro.md', 'kb/_archive/kept by hand/notes.md']);
    expect(rows).toStrictEqual([
      { sourceKind: 'archive', source: '_archive', key: '2026-10-13', kind: 'pruned', what: [], who: 'unknown', path: '_archive/2026-10-13' },
      { sourceKind: 'archive', source: '_archive', key: '2026-10-13-2', kind: 'pruned', what: [], who: 'unknown', path: '_archive/2026-10-13-2' },
    ]);
    expect(outcome).toMatchObject({ ok: true, value: [{ source: '_archive', pruned: 2, kept: 0 }] });
  });
});

describe('pruning what ask-marcel-office-sync get fetched', () => {
  const THREAD = 'kb/Picked/Mailbox/threads/2026-09-01-a3f9c1e0d2-budget';
  const DECK = 'kb/Picked/Files/Espace Contoso/Documents/QBR.pptx';

  it('a picked thread folder and a picked file with its PDF and pictures go when they were written before the limit', async () => {
    const files = createFilesFake({
      texts: {
        [`${THREAD}/budget.md`]: '# Budget',
        [`${THREAD}/_attachments/Budget.pdf`]: 'pdf',
        [`${DECK}.md`]: '# QBR',
        [`${DECK}.pdf`]: 'pdf',
        [`${DECK}.media/slide1.png`]: 'png',
        'kb/Picked/Mailbox/_inline/3f2a.png': 'png',
      },
      directories: { 'kb/Picked/Mailbox/threads': ['2026-09-01-a3f9c1e0d2-budget'] },
    });
    const { rows } = await prune(files);

    expect([...files.written.keys()]).toStrictEqual(['kb/Picked/Mailbox/_inline/3f2a.png']);
    expect(rows.map((row) => [row.sourceKind, row.source, row.key, row.path])).toEqual([
      ['picked', 'Picked', 'Mailbox/threads/2026-09-01-a3f9c1e0d2-budget', 'Picked/Mailbox/threads/2026-09-01-a3f9c1e0d2-budget'],
      ['picked', 'Picked', 'Files/Espace Contoso/Documents/QBR.pptx.md', 'Picked/Files/Espace Contoso/Documents/QBR.pptx.md'],
    ]);
  });

  it('a saved email unpacked into its folder goes whole, one picked today stays, and one with a file of no time stays', async () => {
    const mail = 'kb/Picked/Files/Espace Contoso/Documents/Fwd.eml';
    const files = createFilesFake({
      texts: {
        [`${mail}/Fwd.eml.md`]: '# Fwd',
        [`${mail}/Offer.pdf`]: 'pdf',
        'kb/Picked/Files/Espace Contoso/Documents/Plan.docx.md': '# Plan',
        'kb/Picked/Files/Espace Contoso/Documents/Budget.xlsx.md': '# Budget',
        'kb/Picked/Files/Espace Contoso/Documents/Budget.xlsx': 'xlsx',
      },
    });
    const { outcome } = await prune(
      files,
      { modified: { 'kb/Picked/Files/Espace Contoso/Documents/Plan.docx.md': '2026-12-01T10:00:00Z', 'kb/Picked/Files/Espace Contoso/Documents/Budget.xlsx': '' } },
      true
    );

    expect(outcome.ok && outcome.value[0]?.lines).toEqual([
      { action: 'prune', path: 'Picked/Files/Espace Contoso/Documents/Fwd.eml', why: 'written 2026-01-01' },
      { action: 'keep', path: 'Picked/Files/Espace Contoso/Documents/Budget.xlsx.md', why: 'date not known' },
    ]);
  });
});

describe('pruning the local files that ask-marcel-office-sync get fetched', () => {
  it('a file of Picked/Local written before the limit goes with its copies, and one written after the limit stays', async () => {
    const files = createFilesFake({
      texts: {
        'kb/Picked/Local/Plan.docx.md': '# Plan',
        'kb/Picked/Local/Plan.docx': 'docx',
        'kb/Picked/Local/Offer.pdf.md': '# Offer',
      },
    });
    const { rows } = await prune(files, { modified: { 'kb/Picked/Local/Offer.pdf.md': '2026-12-01T10:00:00Z' } });

    expect([...files.written.keys()]).toStrictEqual(['kb/Picked/Local/Offer.pdf.md']);
    expect(rows.map((row) => [row.sourceKind, row.source, row.key, row.path])).toEqual([['picked', 'Picked', 'Local/Plan.docx.md', 'Picked/Local/Plan.docx.md']]);
  });
});
