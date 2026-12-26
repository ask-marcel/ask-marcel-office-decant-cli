import { describe, expect, it } from 'bun:test';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { FOLDERS, message, run } from '../test-helpers/repair-world.ts';
import type { World } from '../test-helpers/repair-world.ts';

// A person can change a Word file, a table, a PDF or a picture in the copy, as they can write in a note. What came from
// Microsoft 365 takes its place only when it is in a copy first.
const NAMES = ['Plan.docx', 'Table.xlsx', 'Deck.pptx', 'Paper.pdf', 'Photo.png', 'Old.zip'];
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const textOf = (held: Uint8Array | undefined): string => new TextDecoder().decode(held);
const byName = <T>(value: (at: number, name: string) => T, id: string): Readonly<Record<string, T>> => Object.fromEntries(NAMES.map((name, at) => [`${id}${at}`, value(at, name)]));

const SITE = 'https://contoso.sharepoint.com/sites/papers';
const LINKS = NAMES.map((name, at) => ({ url: `${SITE}/${name}`, driveId: 'd1', itemId: `i${at}`, name }));

// The same files as attachments, as linked files, in a chat and in a library, with other bytes in each version.
const worldOn = (day: string, version: string): World => {
  const items = byName(
    (at, name) => ({ id: `i${at}`, name, kind: 'file' as const, size: 10, path: name, lastModified: message.received, cTag: version, webUrl: `${SITE}/${name}` }),
    'i'
  );
  return {
    text: 'Text.',
    now: `2026-09-${day}T10:00:00Z`,
    mail: {
      bodies: { m1: LINKS.map(({ url }) => url).join(' ') },
      links: { m1: LINKS },
      attachments: { m1: NAMES.map((name, at) => ({ id: `a${at}`, name, kind: 'file', contentType: name === 'Photo.png' ? 'image/png' : '', size: 10, isInline: false })) },
      attachmentTexts: byName(() => 'Text.', 'a'),
      attachmentRaw: byName((at) => `a${at} ${version}`, 'a'),
    },
    drive: {
      items,
      pages: [{ items: Object.values(items), deltaLink: version, skipped: 0 }],
      markdown: byName(() => 'Text.', 'i'),
      bytes: byName((at) => bytes(`i${at} ${version}`), 'i'),
    },
    chat: {
      links: Object.fromEntries(LINKS.map((link) => [link.url, link])),
      messages: { ch1: [{ id: 't1', author: 'Jane Doe', sent: message.received, text: 'See', files: LINKS.map(({ name, url }) => ({ name, url })), pictures: 1, webUrl: '' }] },
      pictures: { t1: [{ path: 'pasted.png', bytes: bytes(`pasted ${version}`) }] },
    },
  };
};

const SOURCES = [
  { name: 'a mailbox', ask: { mailbox: true }, state: 'kb/Mailbox/.sync-state.json', count: 12 },
  { name: 'a group inbox', ask: { groupId: 'g1' }, state: 'kb/Group inboxes/Leads/.sync-state.json', count: 12 },
  { name: 'the chats', ask: { chats: true }, state: 'kb/Chats/.sync-state.json', count: 7 },
  { name: 'a library', ask: { siteId: 's1', driveIds: ['d1'] }, state: 'kb/SharePoint sites/Papers/.sync-state.json', count: 6 },
] as const;
type Source = (typeof SOURCES)[number];

// The invented Microsoft 365 gives the same PDF of a presentation in each version.
const isSamePdf = (path: string): boolean => path.endsWith('Deck.pptx.pdf');

const isAside = (path: string): boolean => path.includes('/_archive/');
const originalsOf = (files: FilesFake): ReadonlyArray<string> => [...files.binary.keys()].filter((path) => !isAside(path));
const copiesOf = (files: FilesFake): ReadonlyArray<readonly [string, string]> =>
  [...files.binary].filter(([path]) => isAside(path)).map(([path, held]) => [path.replace(/_archive\/[^/]+\//, ''), textOf(held)] as const);

const notOf = (files: FilesFake, version: string): ReadonlyArray<string> =>
  originalsOf(files).filter((path) => !isSamePdf(path) && !textOf(files.binary.get(path)).endsWith(version));

const first = async (source: Source): Promise<FilesFake> => {
  const files = createFilesFake(structuredClone(FOLDERS));
  await run(files, { ...source.ask, command: 'sync' }, worldOn('10', 'v1'));
  return files;
};

// Asks for all of the source again, as after a damaged record.
const again = async (files: FilesFake, source: Source, day: string, version: string): Promise<string> => {
  files.written.delete(source.state);
  return run(files, { ...source.ask, command: 'sync' }, worldOn(day, version));
};

const edit = (files: FilesFake, own = 'mine'): ReadonlyArray<readonly [string, string]> => {
  const edited = originalsOf(files).map((path) => [path, `${own} ${path}`] as const);
  for (const [path, text] of edited) files.binary.set(path, bytes(text));
  return edited;
};

const sorted = (files: ReadonlyArray<readonly [string, string]>): ReadonlyArray<string> => files.map((one) => one.join(': ')).toSorted(compareText);

describe.each(SOURCES.map((source) => [source.name, source] as const))('the files of %s that somebody changed in the copy', (_, source) => {
  it('are each in one copy as they were, when the same version or a new one takes their place, and the run says so', async () => {
    for (const version of ['v1', 'v2']) {
      const files = await first(source);
      const edited = edit(files);
      expect(edited).toHaveLength(source.count);
      const shown = await again(files, source, '11', version);

      expect(sorted(copiesOf(files))).toEqual(sorted(edited));
      expect(edited.filter(([path, text]) => textOf(files.binary.get(path)) === text)).toStrictEqual([]);
      expect(shown).toContain(`${source.count} files that are not notes were not as the last run had recorded them, so somebody may have changed them.`);
    }
  });

  it('are in no copy when nobody changed them, also when a new version comes', async () => {
    const files = await first(source);
    await again(files, source, '11', 'v1');
    await again(files, source, '12', 'v2');

    expect(copiesOf(files)).toStrictEqual([]);
    expect(notOf(files, 'v2')).toStrictEqual([]);
  });

  it('are copied when no record knows them, only when other bytes come, and one time', async () => {
    const files = await first(source);
    for (const path of files.written.keys()) if (path.endsWith('.note-texts.json')) files.written.delete(path);
    const old = originalsOf(files)
      .filter((path) => !isSamePdf(path))
      .map((path) => [path, textOf(files.binary.get(path))] as const);
    const same = copyOf(files, FOLDERS);
    await again(same, source, '11', 'v1');
    await again(same, source, '12', 'v2');
    expect(copiesOf(same)).toStrictEqual([]);

    const shown = await again(files, source, '11', 'v2');
    await again(files, source, '12', 'v3');
    expect(sorted(copiesOf(files))).toEqual(sorted(old));
    expect(shown).toContain(`${old.length} files that are not notes were copied to _archive/2026-09-11/ before a new version took its place`);
  });

  it('stay as they are when the disk takes no copy, and the next run copies them and brings the new ones', async () => {
    const files = await first(source);
    const edited = edit(files);
    const writeBytes: FilesFake['writeBytes'] = async (path, held) =>
      isAside(path) ? { ok: false, error: { kind: 'write-failed', path, message: 'the disk is full' } } : files.writeBytes(path, held);
    const shown = await again({ ...files, writeBytes }, source, '11', 'v2');
    expect(sorted(originalsOf(files).map((path) => [path, textOf(files.binary.get(path))]))).toEqual(sorted(edited));
    expect(copiesOf(files)).toStrictEqual([]);
    expect(shown).not.toContain(', 0 failed.');

    await again(files, source, '12', 'v2');
    expect(sorted(copiesOf(files))).toEqual(sorted(edited));
    expect(notOf(files, 'v2')).toStrictEqual([]);
  });

  it('are all there after a run that is stopped after any of its writes, and the next one', async () => {
    const start = await first(source);
    const edited = edit(start);
    start.written.delete(source.state);
    const counting = killedAfter(copyOf(start, FOLDERS), Infinity);
    await run({ ...copyOf(start, FOLDERS), ...counting.files }, { ...source.ask, command: 'sync' }, worldOn('11', 'v2'));
    const lost: string[] = [];
    for (let last = 1; last < counting.writes(); last += 1) {
      const files = copyOf(start, FOLDERS);
      await run({ ...files, ...killedAfter(files, last).files }, { ...source.ask, command: 'sync' }, worldOn('11', 'v2')).catch(() => undefined);
      await again(files, source, '12', 'v2');
      const all = [...files.binary.values()].map(textOf);
      lost.push(...edited.filter(([, text]) => !all.includes(text)).map(([path]) => `after write ${last}: ${path}`));
    }
    expect(counting.writes()).toBeGreaterThan(source.count);
    expect(lost).toStrictEqual([]);
  });
});

it('a file that somebody changed two times on one day has a copy of each, side by side', async () => {
  const source = SOURCES[0];
  const files = await first(source);
  const one = edit(files, 'one');
  await again(files, source, '11', 'v1');
  const two = edit(files, 'two');
  await again(files, source, '11', 'v1');

  expect(sorted(copiesOf(files))).toEqual(sorted([...one, ...two]));
});

it('a file of a library whose new version comes with an update is in one copy: the library moves the old one', async () => {
  const files = await first(SOURCES[3]);
  const edited = edit(files);
  await run(files, {}, worldOn('11', 'v2'));

  expect(sorted(copiesOf(files))).toEqual(sorted(edited));
  expect(notOf(files, 'v2')).toStrictEqual([]);
});
