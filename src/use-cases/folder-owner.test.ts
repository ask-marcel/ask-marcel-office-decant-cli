import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createOwnerOf, folderFor, mayUse } from './folder-owner.ts';
import type { Owner, OwnerOf } from './folder-owner.ts';

const LEADS = { kind: 'team', id: 't', name: 'Leads' } as const;
const FOLDER = 'Teams/Leads';
const STATE = `kb/${FOLDER}/.sync-state.json`;
const MINE = '---\nteam_id: t\n---\n';
const THEIRS = '---\nteam_id: u\n---\n';

const ownerWith = async (texts: Readonly<Record<string, string>>, seed: FilesFakeSeed = {}): Promise<Owner> => {
  const files = createFilesFake({ ...seed, texts: Object.fromEntries(Object.entries(texts).map(([name, text]) => [`kb/${FOLDER}/${name}`, text])) });
  const tree = async (folder: string): ReturnType<Parameters<typeof createOwnerOf>[0]['tree']> =>
    ok([...files.written.keys()].filter((path) => path.startsWith(`${folder}/`)).map((path) => ({ path, size: 1, modified: '' })));
  return createOwnerOf({ files, tree, kbRoot: 'kb' })(FOLDER, LEADS);
};

describe('the owner of a folder', () => {
  const record = (id: string): string => JSON.stringify({ version: 1, source: { kind: 'team', id, name: 'Leads' } });

  it('is the source that its record names, whatever the notes say', async () => {
    expect(await ownerWith({ '.sync-state.json': record('t'), 'a.md': THEIRS })).toBe('recorded');
    expect(await ownerWith({ '.sync-state.json': record('u'), 'a.md': MINE })).toBe('other');
  });

  it('is the source of the notes when the record names none', async () => {
    expect(await ownerWith({ '.sync-state.json': '', 'a.md': MINE, 'b.md': 'words', 'c.pdf': '' })).toBe('own');
    expect(await ownerWith({ '.sync-state.json': '', 'a.md': THEIRS })).toBe('other');
    expect(await ownerWith({ 'a.md': THEIRS })).toBe('other');
  });

  it('is unknown when the notes do not say it, or not the same', async () => {
    expect(await ownerWith({ '.sync-state.json': '', 'a.md': 'words' })).toBe('unknown');
    expect(await ownerWith({ '.sync-state.json': '', 'a.pdf': '' })).toBe('unknown');
    expect(await ownerWith({ '.sync-state.json': '', 'a.md': MINE, 'b.md': THEIRS })).toBe('unknown');
  });

  it('is nobody when nothing is there, or no record was ever written', async () => {
    expect(await ownerWith({})).toBe('free');
    expect(await ownerWith({ '.sync-state.json': '', '.sync-cursor.json': '' })).toBe('free');
    expect(await ownerWith({ 'a.md': 'words' })).toBe('free');
  });

  it('is left to the sync when the disk refuses the record', async () => {
    expect(await ownerWith({}, { failReadWith: { kind: 'read-failed', path: STATE, message: 'EBUSY' } })).toBe('recorded');
  });

  it('is unknown when the files cannot be listed', async () => {
    const tree = async (path: string): ReturnType<Parameters<typeof createOwnerOf>[0]['tree']> => err({ kind: 'not-found', path, message: 'no rights' });
    expect(await createOwnerOf({ files: createFilesFake({ texts: { [STATE]: '' } }), tree, kbRoot: 'kb' })(FOLDER, LEADS)).toBe('unknown');
  });
});

describe('the folder that a source gets', () => {
  const placed = async (plain: Owner, suffixed: Owner): Promise<string> => {
    const ownerOf: OwnerOf = async (one) => (one === 'plain' ? plain : suffixed);
    const folder = await folderFor({ ownerOf, kbRoot: 'kb' }, LEADS, { plain: 'plain', suffixed: 'suffixed' });
    return folder.ok ? folder.value : folder.error.message;
  };

  it('is its own one, and never one that can be of another source', async () => {
    expect(await placed('recorded', 'recorded')).toBe('plain');
    expect(await placed('other', 'free')).toBe('suffixed');
    for (const plain of ['own', 'free', 'unknown'] as const) expect(await placed(plain, 'recorded')).toBe('suffixed');
    for (const plain of ['own', 'free'] as const) expect(await placed(plain, 'free')).toBe('plain');
    expect(await placed('unknown', 'free')).toBe(
      'kb/plain/.sync-state.json is damaged, and nothing says any more whose files are in this folder. Nothing was written there. To go on, move the folder kb/plain out of your copy, then choose Leads again.'
    );
    expect(await folderFor({ kbRoot: 'kb' }, LEADS, { plain: 'plain', suffixed: 'suffixed' })).toEqual(ok('plain'));
  });

  it('is refused to a second one of a kind with one folder for each name, unless the first is gone', async () => {
    const use = async (owner: Owner, isGone?: () => Promise<boolean>): Promise<string> => {
      const may = await mayUse({ ownerOf: async () => owner, kbRoot: 'kb' }, LEADS, FOLDER, isGone);
      return may.ok ? 'yes' : may.error.message;
    };
    for (const owner of ['recorded', 'own', 'free'] as const) expect(await use(owner)).toBe('yes');
    expect(await use('unknown', async () => true)).toStartWith(`${STATE} is damaged`);
    expect(await use('other', async () => true)).toBe('yes');
    expect(await use('other')).toBe(
      `kb/${FOLDER} holds the files of another source with the name Leads. Nothing was written there. Give this one another name in Microsoft 365, then choose it again. If the other one does not exist any more, move the folder kb/${FOLDER} out of your copy, then choose Leads again.`
    );
  });
});
