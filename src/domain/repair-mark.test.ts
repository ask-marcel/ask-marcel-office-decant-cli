import { describe, expect, it } from 'bun:test';
import { CALENDAR_STATE_VERSION, parseCalendarState, serializeCalendarState } from './calendar-state.ts';
import { CHATS_STATE_VERSION, parseChatsState, serializeChatsState } from './chat-state.ts';
import { parseGroupState, serializeGroupState } from './group-state.ts';
import { parseMailboxState, serializeMailboxState } from './mail-state.ts';
import { againOf, markAfter, safeTextsIn } from './repair-mark.ts';

type Asked = { readonly mark?: true; readonly isAsked?: boolean; readonly pending?: ReadonlyArray<string> };

const thread = ({ mark }: Asked): unknown => ({
  ...{ folder: 't', conversationIds: ['c'], file: 'threads/t/n.md', messageIds: ['m'], lastMessage: '1', attachments: [], inlineImages: [], form: 1, again: mark },
});
const threads = (one: Asked): object => ({ threads: { a: thread(one) }, linked: {}, attachments: {}, retry: one.isAsked === true ? { a: { attempts: 3, reason: 'busy' } } : {} });

// The state of each source with one note, and how this version reads and writes it.
const STATES = [
  {
    name: 'a mailbox',
    version: 2,
    raw: (one: Asked): object => ({ version: 2, source: { kind: 'mailbox', id: 'me', name: 'Mailbox' }, ...threads(one), pending: one.pending ?? [] }),
    again: (raw: unknown): string => {
      const state = parseMailboxState(raw);
      return state.ok ? serializeMailboxState(state.value) : '';
    },
  },
  {
    name: 'a group inbox',
    version: 1,
    raw: (one: Asked): object => ({ version: 1, source: { kind: 'group', id: 'g', name: 'Leads' }, ...threads(one) }),
    again: (raw: unknown): string => {
      const state = parseGroupState(raw);
      return state.ok ? serializeGroupState(state.value) : '';
    },
  },
  {
    name: 'the chats',
    version: CHATS_STATE_VERSION,
    raw: ({ mark, isAsked }: Asked): object => ({
      ...{ version: 1, source: { kind: 'chats', id: 'chats', name: 'Chats' }, follow: 'all' },
      chats: {
        a: { name: 'a', folder: 'a', kind: 'group', lastMessageAt: '1', days: { '2026-09-08': { file: 'n.md', hash: isAsked === true ? '' : 'h', messages: 1, again: mark } } },
      },
    }),
    again: (raw: unknown): string => {
      const state = parseChatsState(raw);
      return state.ok ? serializeChatsState(state.value) : '';
    },
  },
  {
    name: 'the calendar',
    version: CALENDAR_STATE_VERSION,
    raw: ({ mark, isAsked }: Asked): object => ({
      ...{ version: 1, source: { kind: 'calendar', id: 'calendar', name: 'Calendar' } },
      events: { a: { file: 'n.md', lastModified: '1', subject: 'a', outputs: ['n.md'], owed: isAsked, again: mark } },
    }),
    again: (raw: unknown): string => {
      const state = parseCalendarState(raw);
      return state.ok ? serializeCalendarState(state.value) : '';
    },
  },
] as const;

describe('the mark of a repair in the state', () => {
  for (const { name, version, raw, again } of STATES) {
    it(`is in none that had none, and stays while something asks for the note: ${name}`, () => {
      expect(again(raw({ isAsked: true }))).not.toContain('again');
      expect(again(raw({ mark: true, isAsked: true }))).toContain('"again": true');
    });

    it(`is only one field more in the version that 0.3.0 reads: ${name}`, () => {
      const [plain, marked] = [again(raw({ isAsked: true })), again(raw({ mark: true, isAsked: true }))];
      expect(JSON.parse(marked).version).toBe(version);
      expect(JSON.parse(marked, (key, value: unknown) => (key === 'again' ? undefined : value))).toEqual(JSON.parse(plain));
    });

    it(`goes away when nothing asks for the note any more: ${name}`, () => {
      expect(again(raw({ mark: true }))).toBe(again(raw({})));
    });
  }

  it('stays also while the thread waits in the queue of a mailbox', () => {
    const [mailbox] = STATES;
    expect(mailbox.again(mailbox.raw({ mark: true, pending: ['a'] }))).toContain('"again": true');
    expect(mailbox.again(mailbox.raw({ mark: true, pending: ['b'] }))).not.toContain('again');
  });
});

describe('the mark after a write of a note that waits for a file', () => {
  const [note, one, two] = ['kb/n.md', 'kb/n/a.md', 'kb/n/b.md'];
  const repairs = (named: string, safe: Readonly<Record<string, string>>): Parameters<typeof markAfter>[1] => ({
    isNamed: (path) => path === named,
    safeText: (path) => safe[path],
  });

  it('lists each text that is safe one time, knows none when there is none, and is none when no repair names a file', () => {
    expect(markAfter([note, one, two, one], repairs(two, { [one]: 'h1', [note]: 'h0' }))).toEqual({
      again: [
        { note, text: 'h0' },
        { note: one, text: 'h1' },
      ],
    });
    expect(markAfter([note, one], repairs(one, {}))).toEqual({ again: true });
    expect(markAfter([note, one], repairs(two, { [one]: 'h1' }))).toStrictEqual({});
    expect(markAfter([note, one], undefined)).toStrictEqual({});
  });

  it('is read back, and one that is damaged stays a mark that knows less', () => {
    const safe = { note: one, text: 'h1' };
    expect(againOf({ again: [safe] })).toEqual({ again: [safe] });
    expect(againOf({ again: [safe, 1, null, { note: two }, { text: 'h' }, { note: 1, text: 'h' }, { note: two, text: 1 }] })).toEqual({ again: [safe] });
    for (const again of [true, 'files', [], [1], {}, 1]) expect(againOf({ again })).toEqual({ again: true });
    for (const again of [undefined, null, false]) expect(againOf({ again })).toStrictEqual({});
  });

  it('gives the texts of all marks', () => {
    const [first, second] = [
      { note: one, text: 'h1' },
      { note: two, text: 'h2' },
    ];
    expect(safeTextsIn([{}, { again: true }, { again: [first] }, { again: [second] }])).toEqual([first, second]);
  });
});
