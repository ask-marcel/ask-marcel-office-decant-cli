import { describe, expect, it } from 'bun:test';
import { CALENDAR_STATE_VERSION, parseCalendarState, serializeCalendarState } from './calendar-state.ts';
import { CHATS_STATE_VERSION, parseChatsState, serializeChatsState } from './chat-state.ts';
import { parseGroupState, serializeGroupState } from './group-state.ts';
import { THREAD_FORM, parseMailboxState, serializeMailboxState, threadMarkLeft } from './mail-state.ts';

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

describe('the mark of a thread whose list of files was refused', () => {
  const record = { folder: 't', conversationIds: ['c'], file: 'n.md', messageIds: ['m'], lastMessage: '1', attachments: [], inlineImages: [] };
  const now = { ...record, form: THREAD_FORM };

  it('says that its files are left, also for a thread of an older form, which had no mark', () => {
    for (const before of [record, { ...now, again: true as const }, { ...now, again: 'files' as const }]) expect(threadMarkLeft(before, true)).toEqual({ again: 'files' });
  });

  it('is none for a thread that no repair writes, for a new one, and when all files were looked at', () => {
    for (const before of [now, undefined]) expect(threadMarkLeft(before, true)).toStrictEqual({});
    for (const isUnlisted of [false, undefined]) expect(threadMarkLeft(record, isUnlisted)).toStrictEqual({});
  });
});
