import { describe, expect, it } from 'bun:test';
import { postRef, threadRef } from '../domain/group-thread.ts';
import { err, ok } from '../domain/result.ts';
import { unreadPartOf } from '../domain/unread-part.ts';
import type { Result } from '../domain/result.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import { createCalendarReaderFromCall } from './calendar-reader-marcel.ts';
import type { GraphErrorShape, MarcelCall } from './drive-reader-marcel.ts';
import { createDriveReaderFromApi } from './drive-reader-marcel.ts';
import { MOST_PAGES, everyEntry, everyPage } from './every-page.ts';
import { createGroupReaderFromCall } from './group-reader-marcel.ts';
import { createListReaderFromCall } from './list-reader-marcel.ts';
import { createMailReaderFromCall } from './mail-reader-marcel.ts';
import { createNotebookReaderFromCall } from './notebook-reader-marcel.ts';
import { createPeopleReaderFromCall } from './people-reader-marcel.ts';
import { createPlanReaderFromCall } from './plan-reader-marcel.ts';
import { createTeamReaderFromCall } from './team-reader-marcel.ts';
import { createTodoReaderFromCall } from './todo-reader-marcel.ts';

type Asked = { readonly name: string; readonly params: Record<string, string> };

const GRAPH = 'https://graph.microsoft.com/v1.0';

const BUSY: Result<never, DriveReaderError> = err({ kind: 'throttled', message: 'Graph is busy' });

// Answers a cursor by its address, and any other request with `first`.
const graphOf = (first: unknown, cursors: Readonly<Record<string, Result<unknown, DriveReaderError>>>): { readonly call: MarcelCall; readonly asked: Asked[] } => {
  const asked: Asked[] = [];
  const call: MarcelCall = async (name, params) => {
    asked.push({ name, params });
    return name === 'next-page' ? (cursors[params['url'] ?? ''] ?? BUSY) : ok(first);
  };
  return { call, asked };
};

const idOf = (entry: unknown): string | undefined => (typeof entry === 'object' && entry !== null && 'id' in entry ? String(entry.id) : undefined);

const LISTED = { name: 'list-things', params: { of: 'me' } };

describe('reading a list of Graph to its last page', () => {
  it('each page is asked for by the link of the page before, with its dollar signs back, and the entries come in order', async () => {
    const { call, asked } = graphOf(
      { value: [{ id: 'a' }, { id: 'b' }], '@odata.nextLink': `${GRAPH}/p?%24skip=2` },
      { [`${GRAPH}/p?$skip=2`]: ok({ value: [{ id: 'c' }], '@odata.nextLink': `${GRAPH}/p?$skip=3` }), [`${GRAPH}/p?$skip=3`]: ok({ value: [{ noId: true }, { id: 'd' }] }) }
    );

    expect(await everyEntry(call, { ...LISTED, onward: { top: '50' } }, idOf)).toEqual({ ok: true, value: ['a', 'b', 'c', 'd'] });
    expect(asked).toEqual([
      LISTED,
      { name: 'next-page', params: { url: `${GRAPH}/p?$skip=2`, top: '50' } },
      { name: 'next-page', params: { url: `${GRAPH}/p?$skip=3`, top: '50' } },
    ]);
  });

  it('a later page that is refused is the whole read refused, never the pages before it', async () => {
    const { call } = graphOf({ value: [{ id: 'a' }], '@odata.nextLink': `${GRAPH}/gone` }, {});

    expect(await everyEntry(call, LISTED, idOf)).toEqual(BUSY);
  });

  it('an answer that is no list gives no entry', async () => {
    expect(await everyEntry(graphOf(undefined, {}).call, LISTED, idOf)).toEqual({ ok: true, value: [] });
    expect(await everyEntry(graphOf({ value: 'none', '@odata.nextLink': 3 }, {}).call, LISTED, idOf)).toEqual({ ok: true, value: [] });
  });

  it('pages with no end are refused at a limit that the refusal names, and a list just as long as the limit is read', async () => {
    const pagesUpTo = (last: number): MarcelCall => {
      let page = 0;
      return async () => {
        page += 1;
        return ok(page < last ? { value: [{ id: 'a' }], '@odata.nextLink': `${GRAPH}/p?$skip=${page}` } : { value: [{ id: 'a' }] });
      };
    };

    const whole = await everyEntry(pagesUpTo(MOST_PAGES), LISTED, idOf);
    expect(whole.ok && whole.value.length).toBe(MOST_PAGES);
    expect(await everyEntry(pagesUpTo(Number.POSITIVE_INFINITY), LISTED, idOf)).toEqual({
      ok: false,
      error: { kind: 'permanent', message: 'the list did not end after 10000 pages (list-things)' },
    });
  });

  // Graph gives the first replies of a post inside the post, and a link to the rest beside them.
  it('a list inside an entry is read to its last page too, and refused with its entry when a page is', async () => {
    const post = { id: 'a', replies: [{ id: 'r1' }], 'replies@odata.nextLink': `${GRAPH}/r?%24skip=1`, 'other@odata.nextLink': null };
    const rest = { [`${GRAPH}/r?$skip=1`]: ok({ value: [{ id: 'r2' }], '@odata.nextLink': `${GRAPH}/r?$skip=2` }), [`${GRAPH}/r?$skip=2`]: ok({ value: [{ id: 'r3' }] }) };

    const read = await everyPage(graphOf({ value: ['text', post], more: 1 }, rest).call, LISTED, (page) => page);

    expect(read).toEqual({ ok: true, value: [{ value: ['text', { ...post, replies: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }] }], more: 1 }] });
    expect(await everyPage(graphOf({ value: [post] }, {}).call, LISTED, (page) => page)).toEqual(BUSY);
  });

  it('an inner list with no entry beside its link is read from the link', async () => {
    const { call } = graphOf({ value: [{ id: 'a', 'replies@odata.nextLink': `${GRAPH}/r` }] }, { [`${GRAPH}/r`]: ok({ value: [{ id: 'r1' }] }) });

    const read = await everyEntry(call, LISTED, (entry) => entry as { replies: unknown });

    expect(read.ok && read.value[0]?.replies).toEqual([{ id: 'r1' }]);
  });
});

describe('a refused page of a list inside an entry, where it costs its entry only', () => {
  const COSTS_ITSELF = { ...LISTED, innerRefusal: 'entry' } as const;
  const long = (id: string): Record<string, unknown> => ({ id, replies: [{ id: 'r1' }], 'replies@odata.nextLink': `${GRAPH}/r-${id}` });
  const REFUSED = { reason: 'gone', busy: false };
  const NOT_FOUND = err<DriveReaderError>({ kind: 'permanent', status: 404, message: 'gone' });

  it('names it beside the entry, and the others come whole', async () => {
    const { call } = graphOf({ value: [long('a'), long('b'), { id: 'c' }] }, { [`${GRAPH}/r-a`]: NOT_FOUND, [`${GRAPH}/r-b`]: ok({ value: [{ id: 'r2' }] }) });

    const read = await everyEntry(call, COSTS_ITSELF, (entry) => ({ id: idOf(entry), unread: unreadPartOf(entry), replies: (entry as { replies?: unknown }).replies }));

    expect(read).toEqual({
      ok: true,
      value: [
        { id: 'a', unread: REFUSED, replies: [{ id: 'r1' }] },
        { id: 'b', unread: undefined, replies: [{ id: 'r1' }, { id: 'r2' }] },
        { id: 'c', unread: undefined, replies: undefined },
      ],
    });
  });

  it('a busy service is asked for three in a row and no more, over the pages, and each one is named', async () => {
    const entries = ['a', 'b', 'c', 'd', 'e'].map(long);
    const { call, asked } = graphOf({ value: entries.slice(0, 2), '@odata.nextLink': `${GRAPH}/page2` }, { [`${GRAPH}/page2`]: ok({ value: [...entries.slice(2), { id: 'f' }] }) });

    const read = await everyEntry(call, COSTS_ITSELF, (entry) => unreadPartOf(entry) ?? 'whole');

    const busy = { reason: 'Graph is busy', busy: true };
    expect(read).toEqual({ ok: true, value: [busy, busy, busy, busy, busy, 'whole'] });
    expect(asked.filter(({ params }) => params['url']?.includes('/r-'))).toHaveLength(3);
  });

  it('an answer between two busy ones, a refusal too, lets the next ones be asked for', async () => {
    const { call, asked } = graphOf({ value: ['a', 'b', 'c', 'd', 'e'].map(long) }, { [`${GRAPH}/r-c`]: NOT_FOUND });

    await everyEntry(call, COSTS_ITSELF, idOf);

    expect(asked).toHaveLength(6);
  });

  it('a sign-in that ended refuses the read', async () => {
    const ended = err<DriveReaderError>({ kind: 'auth', message: 'sign in again' });

    expect(await everyEntry(graphOf({ value: [long('a')] }, { [`${GRAPH}/r-a`]: ended }).call, COSTS_ITSELF, idOf)).toEqual(ended);
  });
});

describe('what a refused page of an inner list costs in each source', () => {
  const inner = (key: string, id: string): Record<string, unknown> => ({ id, [`${key}@odata.nextLink`]: `${GRAPH}/r-${id}` });
  const refused = { reason: 'Graph is busy', busy: true };

  it('the posts of a channel: the post alone, from the start and from a cursor', async () => {
    const page = {
      value: [
        { ...inner('replies', 'a'), messageType: 'message', replies: [] },
        { id: 'b', messageType: 'message' },
      ],
    };
    for (const cursor of [undefined, `${GRAPH}/cursor`]) {
      const read = await createTeamReaderFromCall(graphOf(page, { [`${GRAPH}/cursor`]: ok(page) }).call).postsDelta('t', 'c', cursor);

      expect(read.ok && read.value.posts.map(({ id, unread, messages }) => [id, unread, messages])).toEqual([
        ['a', refused, undefined],
        ['b', undefined, undefined],
      ]);
    }
  });

  it('the tasks of a list: the task alone', async () => {
    const read = await createTodoReaderFromCall(graphOf({ value: [inner('checklistItems', 'a'), { id: 'b' }] }, {}).call).tasks('l');

    expect(read.ok && read.value.map(({ id, unread }) => [id, unread])).toEqual([
      ['a', refused],
      ['b', undefined],
    ]);
  });

  it('the rows of a SharePoint list: the list, since its table is one document', async () => {
    const { call } = graphOf({ value: [{ ...inner('fields', '1'), fields: { Title: 'Falcon' } }] }, {});

    expect(await createListReaderFromCall(call).rows('s', 'l')).toEqual(BUSY);
  });

  it('the agenda: the read, since a meeting that is not in it would be put aside', async () => {
    const meeting = { ...inner('attendees', '1'), type: 'singleInstance', start: { dateTime: '2026-09-10T08:00:00' }, end: { dateTime: '2026-09-10T09:00:00' } };

    expect((await createCalendarReaderFromCall(graphOf({ value: [meeting] }, {}).call).occurrences('2026-09-10', '2026-09-11')).ok).toBe(false);
  });
});

const NOTEBOOK = { id: 'n', name: 'Notes', site: undefined, lastModified: '', webUrl: '' };

type Listing = (call: MarcelCall) => Promise<Result<ReadonlyArray<unknown>, DriveReaderError>>;

const driveOf = (call: MarcelCall): ReturnType<typeof createDriveReaderFromApi> =>
  createDriveReaderFromApi({
    graph: {},
    fs: {},
    sleep: async () => undefined,
    commands: Object.fromEntries(
      ['list-sharepoint-site-drives', 'next-page'].map((name) => [
        name,
        {
          execute: async (_graph: unknown, params: Record<string, string>) => {
            const answer = await call(name, params);
            return answer.ok ? answer : err({ type: 'api_error' as const, status: 429, message: answer.error.message });
          },
        },
      ])
    ),
  });

// Each list a reader hands back, with an entry that its parser reads.
const LISTS: ReadonlyArray<readonly [string, Record<string, unknown>, Listing]> = [
  ['the mail folders', { displayName: 'Inbox' }, (call) => createMailReaderFromCall(call).listFolders()],
  ['the folders in a mail folder', { displayName: 'Projects' }, (call) => createMailReaderFromCall(call).listChildFolders('f')],
  ['the copies of a mail', { conversationId: 'c' }, (call) => createMailReaderFromCall(call).conversationsOfInternetMessageId('<m@example.com>')],
  ['the mails of a conversation', { conversationId: 'c' }, (call) => createMailReaderFromCall(call).conversation('c')],
  ['the attachments of a mail', { name: 'a.pdf' }, (call) => createMailReaderFromCall(call).attachments('m')],
  ['your groups', { mail: 'team@example.com', groupTypes: ['Unified'] }, (call) => createGroupReaderFromCall(call).listGroups()],
  ['the threads of a group', { topic: 'Venue', lastDeliveredDateTime: '2026-09-10T08:00:00Z' }, (call) => createGroupReaderFromCall(call).threads('g')],
  ['the posts of a thread', { receivedDateTime: '2026-09-10T08:00:00Z' }, (call) => createGroupReaderFromCall(call).conversation(threadRef('g', 't'))],
  ['the attachments of a post', { name: 'a.pdf' }, (call) => createGroupReaderFromCall(call).attachments(postRef('g', 't', 'p'))],
  ['the lists of a site', { displayName: 'Projects', list: { template: 'genericList' } }, (call) => createListReaderFromCall(call).lists('s')],
  ['the columns of a list', { name: 'Title', displayName: 'Title', text: {} }, (call) => createListReaderFromCall(call).columns('s', 'l')],
  ['the rows of a list', { fields: { Title: 'Falcon' } }, (call) => createListReaderFromCall(call).rows('s', 'l')],
  ['the libraries of a site', { name: 'Documents' }, (call) => driveOf(call).listDrives('s')],
  ['your plans', { title: 'Launch' }, (call) => createPlanReaderFromCall(call).listPlans([])],
  ['the buckets of a plan', { name: 'To do' }, (call) => createPlanReaderFromCall(call).buckets('p')],
  ['the tasks of a plan', { title: 'Book the venue' }, (call) => createPlanReaderFromCall(call).tasks('p')],
  ['the members of a team', { userId: 'u', displayName: 'Jane Doe' }, (call) => createPeopleReaderFromCall(call).teamMembers('t')],
  ['your task lists', { displayName: 'Tasks' }, (call) => createTodoReaderFromCall(call).taskLists()],
  ['the tasks of a list', { title: 'Call back' }, (call) => createTodoReaderFromCall(call).tasks('l')],
  ['the attachments of an event', { name: 'a.pdf' }, (call) => createCalendarReaderFromCall(call).attachments('e')],
  [
    'the agenda',
    { type: 'singleInstance', start: { dateTime: '2026-09-10T08:00:00' }, end: { dateTime: '2026-09-10T09:00:00' } },
    (call) => createCalendarReaderFromCall(call).occurrences('2026-09-10', '2026-09-11'),
  ],
  ['your notebooks', { displayName: 'Notes' }, (call) => createNotebookReaderFromCall(call).listNotebooks([])],
  ['the sections of a notebook', { displayName: 'Ideas' }, (call) => createNotebookReaderFromCall(call).sections(NOTEBOOK)],
  ['the pages of a section', { title: 'Kick-off' }, (call) => createNotebookReaderFromCall(call).pages(NOTEBOOK, 's')],
  ['your teams', { displayName: 'Northwind' }, (call) => createTeamReaderFromCall(call).listTeams()],
  ['the channels of a team', { displayName: 'General' }, (call) => createTeamReaderFromCall(call).listChannels('t')],
];

describe('the lists that the readers hand back', () => {
  it.each(LISTS)('%s: the entries of a second page come too, and a refused second page refuses the list', async (_what, entry, list) => {
    const first = { value: [{ id: '1', ...entry }], '@odata.nextLink': `${GRAPH}/page2` };

    const whole = await list(graphOf(first, { [`${GRAPH}/page2`]: ok({ value: [{ id: '2', ...entry }] }) }).call);
    const cut = await list(graphOf(first, {}).call);

    expect(whole.ok && whole.value.length).toBe(2);
    expect(cut).toMatchObject({ ok: false, error: { kind: 'throttled' } });
  });

  it('the notebooks of a site and the plans of a group come from each page', async () => {
    const paged = (entry: Record<string, unknown>): MarcelCall => {
      const pages = graphOf({ value: [{ id: '1', ...entry }], '@odata.nextLink': `${GRAPH}/page2` }, { [`${GRAPH}/page2`]: ok({ value: [{ id: '2', ...entry }] }) });
      return async (name, params) => (name === 'list-onenote-notebooks' || name === 'list-planner-plans' ? ok({ value: [] }) : pages.call(name, params));
    };

    const notebooks = await createNotebookReaderFromCall(paged({ displayName: 'Notes' })).listNotebooks([{ id: 's', name: 'Site' }]);
    const plans = await createPlanReaderFromCall(paged({ title: 'Launch' })).listPlans([{ id: 'g', name: 'Group' }]);

    expect(notebooks.ok && notebooks.value.length).toBe(2);
    expect(plans.ok && plans.value.length).toBe(2);
  });
});

describe('who can open a site', () => {
  const NOTE = 'The fewest people who can open the site.';
  const scanned = (group: unknown): Record<string, unknown> => ({ group, owners: [{ displayName: 'cut' }], members: [], sharePointGroups: [], sharingLinks: [], note: NOTE });
  const person = (name: string): Record<string, unknown> => ({ id: name, displayName: name, mail: '', userType: 'Member' });
  const GRANTS = `${GRAPH}/sites/s/drive/root/permissions`;

  // Each list on two pages of one entry, and what the library said of the site.
  const siteOf = (
    found: Record<string, unknown>,
    refused?: string
  ): { readonly call: (name: string, params: Record<string, string>) => Result<unknown, GraphErrorShape>; readonly asked: string[] } => {
    const asked: string[] = [];
    const pages: Readonly<Record<string, unknown>> = {
      'list-sharepoint-site-members': found,
      'list-group-owners': { value: [person('Ann')], '@odata.nextLink': `${GRAPH}/owners2` },
      'list-group-members': { value: [person('Bob')], '@odata.nextLink': `${GRAPH}/members2` },
      [GRANTS]: { value: [{ roles: ['owner'], grantedToV2: { siteGroup: { displayName: 'Site Owners' } } }], '@odata.nextLink': `${GRAPH}/grants2` },
      [`${GRAPH}/owners2`]: { value: [person('Cleo')] },
      [`${GRAPH}/members2`]: { value: [person('Dan')] },
      [`${GRAPH}/grants2`]: { value: [{ roles: ['read'], link: { scope: 'organization' } }] },
    };
    return {
      asked,
      call: (name, params) => {
        const place = params['url'] ?? name;
        asked.push(place);
        return place === refused ? err({ type: 'api_error', status: 403, message: 'refused' }) : ok(pages[place]);
      },
    };
  };

  const membersOf = async (
    found: Record<string, unknown>,
    refused?: string
  ): Promise<{ readonly members: Awaited<ReturnType<ReturnType<typeof driveOf>['members']>>; readonly asked: ReadonlyArray<string> }> => {
    const site = siteOf(found, refused);
    const names = ['list-sharepoint-site-members', 'list-group-owners', 'list-group-members', 'next-page'];
    const reader = createDriveReaderFromApi({
      graph: {},
      fs: {},
      commands: Object.fromEntries(names.map((name) => [name, { execute: async (_graph: unknown, params: Record<string, string>) => site.call(name, params) }])),
    });
    return { members: await reader.members('s'), asked: site.asked };
  };

  const GROUP = { id: 'g', displayName: 'Northwind', mail: 'team@example.com' };

  it('the owners, the members and the grants are read to their last page, and the note no longer says that the list is cut', async () => {
    const { members } = await membersOf({ ...scanned(GROUP), note: `${NOTE} The group has more than 999 members; the first 999 are listed.` });

    expect(members).toEqual({
      ok: true,
      value: {
        group: { name: 'Northwind', mail: 'team@example.com' },
        owners: ['Ann', 'Cleo'].map((name) => ({ id: name, name, mail: '', guest: false })),
        members: ['Bob', 'Dan'].map((name) => ({ id: name, name, mail: '', guest: false })),
        sharePointGroups: [{ name: 'Site Owners', roles: ['owner'] }],
        sharingLinks: [{ name: 'organization', roles: ['read'] }],
        note: NOTE,
      },
    });
  });

  it('a site with no group has its grants read whole, and no people asked for', async () => {
    const { members, asked } = await membersOf(scanned(null));

    expect(members.ok && members.value.sharingLinks).toEqual([{ name: 'organization', roles: ['read'] }]);
    expect(members.ok && members.value.owners.map((owner) => owner.name)).toEqual(['cut']);
    expect(asked).toEqual(['list-sharepoint-site-members', GRANTS, `${GRAPH}/grants2`]);
  });

  it('a group of 999 people or fewer has its people from the library, and only the grants are asked for', async () => {
    const { members, asked } = await membersOf(scanned(GROUP));

    expect(members.ok && members.value.owners.map((owner) => owner.name)).toEqual(['cut']);
    expect(asked).toEqual(['list-sharepoint-site-members', GRANTS, `${GRAPH}/grants2`]);
  });

  it.each(['owners', 'members'])('the people are read here when the library says that it lacks some of the %s', async (part) => {
    const { members } = await membersOf({ ...scanned(GROUP), missing: [{ part, reason: 'refused', read: 1 }] });

    expect(members.ok && members.value.owners.map((owner) => owner.name)).toEqual(['Ann', 'Cleo']);
    expect(members.ok && members.value.members.map((member) => member.name)).toEqual(['Bob', 'Dan']);
  });

  it('the people of the library stay when it lacks only some of the grants, which are read here', async () => {
    const { members, asked } = await membersOf({ ...scanned(GROUP), missing: [{ part: 'grants', reason: 'refused', read: 1 }, null] });

    expect(members.ok && members.value.owners.map((owner) => owner.name)).toEqual(['cut']);
    expect(asked).toEqual(['list-sharepoint-site-members', GRANTS, `${GRAPH}/grants2`]);
  });

  it('a page that is refused refuses the whole read', async () => {
    const long = { ...scanned(GROUP), note: `${NOTE} The group has more than 999 members; the first 999 are listed.` };
    for (const page of ['owners2', 'members2', 'grants2']) {
      expect((await membersOf(long, `${GRAPH}/${page}`)).members).toEqual({ ok: false, error: { kind: 'permanent', status: 403, message: 'refused' } });
    }
  });
});
