import { describe, expect, it } from 'bun:test';
import { chatPathsIn } from './chat-paths.ts';

const NEW = '/new/kb';
const DAY = '2026-09-01';
// A shared zip that itself holds a folder of chats, with one of the same name.
const MEMBER = `Chats/Offsite/${DAY}/_linked/Export/Chats/Offsite/2026-12-01.md.md`;

const stateOf = (file: string, held: ReadonlyArray<string>, pruneOwed: ReadonlyArray<string> = []): unknown => ({
  source: { kind: 'chats' },
  chats: { c1: { folder: 'Offsite', days: { [DAY]: { file, held } } } },
  pruneOwed,
});

describe('the paths of a chat whose shared zip holds a folder of the same chat', () => {
  it('stay as they are in a knowledge base that did not move', () => {
    const state = stateOf(`${NEW}/Chats/Offsite/${DAY}.md`, [`${NEW}/${MEMBER}`], [`${NEW}/${MEMBER}`]);

    expect(chatPathsIn(state, NEW)).toEqual(state);
  });

  it('stay as they are when a prune owes them and no day is left', () => {
    const state = { source: { kind: 'chats' }, chats: { c1: { folder: 'Offsite', days: {} } }, pruneOwed: [`${NEW}/${MEMBER}`] };

    expect(chatPathsIn(state, NEW)).toEqual(state);
  });

  // No note of a day names the old folder, which itself lies under a folder of that name.
  it('that a prune still owes come from an old folder that no day names any more', () => {
    const owedIn = (root: string): unknown => ({
      source: { kind: 'chats' },
      chats: { c1: { folder: 'Offsite', days: {} } },
      pruneOwed: [`${root}/Chats/Offsite/${DAY}.md`],
    });

    expect(chatPathsIn(owedIn('/z/Chats/Offsite/kb'), NEW)).toEqual(owedIn(NEW));
  });

  it('keep their place under the day in one that moved', () => {
    const state = stateOf(`/old/kb/Chats/Offsite/${DAY}.md`, [`/old/kb/${MEMBER}`], [`/old/kb/${MEMBER}`]);

    expect(chatPathsIn(state, NEW)).toEqual(stateOf(`${NEW}/Chats/Offsite/${DAY}.md`, [`${NEW}/${MEMBER}`], [`${NEW}/${MEMBER}`]));
  });
});

const OLD = '/old/kb';
const NOTE = `Chats/Offsite/${DAY}.md`;
const PICTURE = `Chats/Offsite/${DAY}/_inline/m1-1.png`;

// The state as the next save writes it, which is all that a sync sees of it.
const saved = (state: unknown): unknown => JSON.parse(JSON.stringify(chatPathsIn(state, NEW)));

const chatsState = (chats: unknown, rest: Readonly<Record<string, unknown>> = {}): unknown => ({ source: { kind: 'chats' }, chats, ...rest });

describe('a state of the chats that does not have the usual shape', () => {
  it.each([
    ['no state at all', null],
    ['a text', `${OLD}/${NOTE}`],
    ['a list', [`${OLD}/${NOTE}`]],
    ['no source', { chats: { c1: { folder: 'Offsite', days: { [DAY]: { file: `${OLD}/${NOTE}` } } } } }],
    ['a source that is nothing', { source: null, pruneOwed: [`${OLD}/${NOTE}`] }],
    ['the state of another source', { source: { kind: 'team' }, chats: { c1: { folder: 'Offsite', days: { [DAY]: { file: `${OLD}/${NOTE}` } } } }, pruneOwed: [`${OLD}/${NOTE}`] }],
    ['no chats', { source: { kind: 'chats' }, follow: 'all' }],
    ['chats that are nothing', chatsState(null)],
    ['chats that are a text', chatsState('Offsite')],
    ['chats in a list', chatsState([{ folder: 'Offsite', days: { [DAY]: { file: `${OLD}/${NOTE}` } } }])],
    ['a list of owed files that is a text', chatsState({ c1: { folder: 'Offsite', days: {} } }, { pruneOwed: `${OLD}/${NOTE}` })],
  ])('%s stays as it is', (_, state) => {
    expect(saved(state)).toStrictEqual(state);
  });

  it('what is damaged stays as it is, and the paths beside it are read in this folder', () => {
    const inFolder = (root: string): unknown =>
      chatsState(
        {
          nothing: null,
          text: `${OLD}/${NOTE}`,
          list: [`${OLD}/${NOTE}`],
          noDays: { folder: 'Offsite' },
          daysNothing: { folder: 'Offsite', days: null },
          daysText: { folder: 'Offsite', days: 'none' },
          daysList: { folder: 'Offsite', days: [{ file: `${OLD}/${NOTE}` }] },
          noFolder: { days: { [DAY]: { file: `${root}/Chats/Other/${DAY}.md` } } },
          good: {
            folder: 'Offsite',
            name: `${OLD}/${NOTE}`,
            days: {
              nothing: null,
              text: `${OLD}/${NOTE}`,
              noFile: { hash: 'h' },
              fileNumber: { file: 5, held: [7, null, `${root}/${PICTURE}`] },
              heldText: { file: `${root}/${NOTE}`, held: `${OLD}/${PICTURE}` },
              elsewhere: { file: '/notes/other.md', held: ['/notes/other.png'] },
            },
          },
        },
        { pruneOwed: [9, null, '/notes/other.md', `${root}/${NOTE}`] }
      );

    expect(saved(inFolder(OLD))).toStrictEqual(inFolder(NEW));
  });
});

describe('the old folder of a chat', () => {
  it('can be the root of the disk', () => {
    expect(saved(chatsState({ c1: { folder: 'Offsite', days: { [DAY]: { file: `/${NOTE}`, held: [`/${MEMBER}`] } } } }))).toStrictEqual(
      chatsState({ c1: { folder: 'Offsite', days: { [DAY]: { file: `${NEW}/${NOTE}`, held: [`${NEW}/${MEMBER}`] } } } })
    );
  });

  // The old folder lies under a folder with the name of the other chat, and no day names it any more.
  it('is the one before the last chat that an owed path names, whichever chat that is', () => {
    const chats = { c1: { folder: 'Budget', days: {} }, c2: { folder: 'Offsite', days: {} }, c3: { folder: 'Planning', days: {} } };

    expect(saved(chatsState(chats, { pruneOwed: [`/z/Chats/Budget/kb/${NOTE}`, `/z/Chats/Offsite/kb/Chats/Budget/${DAY}.md`] }))).toStrictEqual(
      chatsState(chats, { pruneOwed: [`${NEW}/${NOTE}`, `${NEW}/Chats/Budget/${DAY}.md`] })
    );
  });

  // The chat of the day says it, and not the name of another chat that comes later in the path.
  it('is read with the folder of its own chat', () => {
    const inFolder = (root: string): unknown =>
      chatsState({ c1: { folder: 'Offsite', days: { [DAY]: { file: `${root}/Chats/Offsite/Chats/Budget/${DAY}.md` } } }, c2: { folder: 'Budget', days: {} } });

    expect(saved(inFolder(OLD))).toStrictEqual(inFolder(NEW));
  });

  // The note of the day is in this folder already, and a file that it kept is not. The path goes on with
  // the place of another chat, which comes from a shared zip.
  it('is read with the folder of its own chat for a kept file that no note leads to', () => {
    const inFolder = (root: string): unknown => {
      const held = [`${root}/Chats/Offsite/${DAY}/_linked/Export/Chats/Budget/plan.md`];
      return chatsState({ c1: { folder: 'Offsite', days: { [DAY]: { file: `${NEW}/${NOTE}`, held } } }, c2: { folder: 'Budget', days: {} } });
    };

    expect(saved(inFolder(OLD))).toStrictEqual(inFolder(NEW));
  });
});
