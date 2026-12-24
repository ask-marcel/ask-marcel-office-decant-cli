import { describe, expect, it } from 'bun:test';
import { parseCalendarEvent } from './calendar-event.ts';
import { parseMember, parsePerson } from './person.ts';
import { parseSiteMembers, renderSiteMembers } from './site-members.ts';

// Microsoft 365 gives a person with no name as `null`, as an empty or a blank text, or with no such field.
const NO_NAMES = [null, '', ' ', undefined];

describe('a person whom Microsoft 365 gives without a name', () => {
  it('is on the page of who can open a site, by mail address, else by id, with the link to their page', () => {
    for (const displayName of NO_NAMES) {
      const owners = [
        { id: 'u-1', displayName, mail: 'jane@example.com', userType: 'Member' },
        { id: 'u-2', displayName, mail: null, userType: 'Guest' },
      ];
      const page = renderSiteMembers({ name: 'Northwind', webUrl: '' }, parseSiteMembers({ owners }), new Map([['u-2', '../People/u-2.md']]));

      expect(page).toContain('## Owners\n\n- jane@example.com\n- [u-2](../People/u-2.md), guest\n');
    }
  });

  it('is nobody on that page with no name, no address and no id', () => {
    expect(parseSiteMembers({ members: [{ userType: 'Member' }] }).members).toStrictEqual([]);
  });

  it('is in the directory, and is a manager and a member of a team, in the same way', () => {
    for (const displayName of NO_NAMES) {
      expect(parsePerson({ id: 'u-1', displayName, mail: 'jane@example.com' })?.name).toBe('jane@example.com');
      expect(parsePerson({ id: 'u-1', displayName, manager: { id: 'u-2', displayName } })).toMatchObject({ name: 'u-1', manager: { name: 'u-2' } });
      expect(parseMember({ userId: 'u-1', displayName, email: 'jane@example.com' })?.name).toBe('jane@example.com');
      expect(parseMember({ userId: 'u-1', displayName, email: null })?.name).toBe('u-1');
    }
  });

  it('is an attendee by address, and one with a name and no address is an attendee by name', () => {
    const attendees = [...NO_NAMES.map((name) => ({ emailAddress: { name, address: 'jane@example.com' } })), { emailAddress: { name: 'Li Wei' } }, { emailAddress: {} }];
    const event = parseCalendarEvent({ id: 'e-1', organizer: { emailAddress: { name: 'Sam Roe', address: null } }, attendees });

    expect(event?.attendees.map(({ name }) => name)).toEqual([...NO_NAMES.map(() => 'jane@example.com'), 'Li Wei']);
    expect(event?.organizer).toEqual({ name: 'Sam Roe', address: '' });
  });
});
