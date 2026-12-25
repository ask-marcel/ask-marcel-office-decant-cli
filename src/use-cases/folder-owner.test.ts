import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createOwnerOf, folderFor, heldFolder } from './folder-owner.ts';
import type { Owner } from './folder-owner.ts';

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

  it('is not said when the disk refuses the record', async () => {
    expect(await ownerWith({}, { failReadWith: { kind: 'read-failed', path: STATE, message: 'EBUSY' } })).toEqual({
      refused: expect.objectContaining({ cause: 'read-failed', message: expect.stringContaining('EBUSY') }),
    });
  });

  it('is unknown when the files cannot be listed', async () => {
    const tree = async (path: string): ReturnType<Parameters<typeof createOwnerOf>[0]['tree']> => err({ kind: 'not-found', path, message: 'no rights' });
    expect(await createOwnerOf({ files: createFilesFake({ texts: { [STATE]: '' } }), tree, kbRoot: 'kb' })(FOLDER, LEADS)).toBe('unknown');
  });
});

describe('the folder that a source gets', () => {
  const FOLDERS = { plain: 'Teams/Leads', suffixed: 'Teams/Leads-1234' };

  const REFUSED = { refused: { step: 'readState', cause: 'read-failed', message: 'locked' } };

  type Seen = Readonly<Record<string, Owner>>;

  // Each folder of the copy with its owner. The disk lists them as they are written.
  const depsOf = (seen: Seen): Parameters<typeof folderFor>[0] => ({
    ownerOf: async (folder) => seen[folder] ?? 'free',
    files: createFilesFake({ directories: { 'kb/Teams': Object.keys(seen).map((folder) => folder.slice('Teams/'.length)) } }),
    kbRoot: 'kb',
  });
  const placed = async (seen: Seen, isGone?: (folder: string) => Promise<boolean>): Promise<string> => {
    const folder = await folderFor(depsOf(seen), LEADS, FOLDERS, isGone);
    return folder.ok ? folder.value : folder.error.message;
  };

  it('is the one whose record names it, wherever that is', async () => {
    expect(await placed({ 'Teams/Leads': 'recorded', 'Teams/Leads-1234': 'recorded' })).toBe('Teams/Leads');
    for (const plain of ['own', 'free', 'unknown', 'other', REFUSED] as const)
      expect(await placed({ 'Teams/Leads': plain, 'Teams/Leads-1234': 'recorded' })).toBe('Teams/Leads-1234');
    expect(await placed({ 'Teams/Leads': 'other', 'Teams/LEADS': 'recorded' })).toBe('Teams/LEADS');
    expect(await placed({ 'Teams/Leads': 'other', 'Teams/LEADS-1234': 'recorded' })).toBe('Teams/LEADS-1234');
  });

  it('is the plain one when nobody else has it', async () => {
    expect(await placed({})).toBe('Teams/Leads');
    for (const plain of ['own', 'free'] as const) expect(await placed({ 'Teams/Leads': plain })).toBe('Teams/Leads');
    expect(await placed({ 'Teams/leads': 'own' })).toBe('Teams/leads');
  });

  it('is the second one when another source has the name, in any case of its letters', async () => {
    expect(await placed({ 'Teams/Leads': 'other' })).toBe('Teams/Leads-1234');
    expect(await placed({ 'Teams/leads': 'other' })).toBe('Teams/Leads-1234');
    expect(await placed({ 'Teams/Leads': 'other' }, async (folder) => folder !== 'Teams/Leads')).toBe('Teams/Leads-1234');
    expect(await placed({ 'Teams/Leads': 'other' }, async (folder) => folder === 'Teams/Leads')).toBe('Teams/Leads');
  });

  it('is none when it cannot be told, and the message says what to do', async () => {
    expect(await placed({ 'Teams/Leads': 'unknown' }, async () => true)).toBe(
      'kb/Teams/Leads/.sync-state.json is damaged, and nothing says any more whose files are in this folder. Nothing was written there. To go on, move the folder kb/Teams/Leads out of your copy, then choose Leads again.'
    );
    expect(await placed({ 'Teams/Leads': 'other', 'Teams/Leads-1234': 'other' })).toBe(
      'kb/Teams/Leads-1234 holds the files of another source with the name Leads. Nothing was written there. To go on, move the folder kb/Teams/Leads-1234 out of your copy, then choose Leads again.'
    );
  });

  it('is none while the disk refuses a record that can be of another source', async () => {
    expect(await placed({ 'Teams/Leads': REFUSED })).toBe('locked');
    expect(await placed({ 'Teams/leads': REFUSED })).toBe('locked');
    expect(await placed({ 'Teams/Leads': 'other', 'Teams/Leads-1234': REFUSED })).toBe('locked');
    expect(await heldFolder(depsOf({ 'Teams/Leads': REFUSED }), LEADS, FOLDERS)).toBe('Teams/Leads');
    expect(await heldFolder(depsOf({ 'Teams/Leads': REFUSED, 'Teams/Leads-1234': REFUSED }), LEADS, FOLDERS)).toBe('Teams/Leads-1234');
  });

  it('is none while the disk refuses the list of the folders', async () => {
    const files = { listDirectoryNames: async (path: string) => err({ kind: 'read-failed' as const, path, message: 'EACCES' }) };
    const folder = await folderFor({ ownerOf: async () => 'free', files, kbRoot: 'kb' }, LEADS, FOLDERS);
    expect(folder.ok ? folder.value : folder.error.message).toContain('EACCES');
  });

  it('is the plain one where nobody can tell the owner', async () => {
    const deps = { files: createFilesFake(), kbRoot: 'kb' };
    expect([await folderFor(deps, LEADS, FOLDERS), await heldFolder(deps, LEADS, FOLDERS)]).toEqual([ok('Teams/Leads'), 'Teams/Leads']);
    expect(await heldFolder(depsOf({ 'Teams/Leads': 'other' }), LEADS, FOLDERS)).toBeUndefined();
  });
});
