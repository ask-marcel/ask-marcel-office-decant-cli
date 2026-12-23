import { parseMember, parsePerson } from '../domain/person.ts';
import { err, ok } from '../domain/result.ts';
import type { PeopleReader } from '../use-cases/ports/people-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { everyEntry } from './every-page.ts';

// What a colleague wants to know about a person, asked for by name because `get-user` answers a
// slimmer default set that leaves the account state and the user type out, and those two are what
// tell a colleague from a guest or a leaver.
const PROFILE_FIELDS = 'id,displayName,jobTitle,department,mail,userPrincipalName,mobilePhone,businessPhones,officeLocation,accountEnabled,userType';

// The manager in the same call rather than a second one per person: the directory is read whole
// every run, and a hundred people is a hundred calls rather than two hundred.
const WITH_MANAGER = 'manager($select=id,displayName)';

export const createPeopleReaderFromCall = (call: MarcelCall): PeopleReader => {
  return {
    // Followed to the end of the roster before it is handed back: half a Team looks exactly like a
    // Team half of whose members have left, and the sync would put those people aside.
    teamMembers: (teamId) => everyEntry(call, { name: 'list-team-members', params: { teamId } }, parseMember),
    profile: async (userId) => {
      const raw = await call('get-user', { userId, select: PROFILE_FIELDS, expand: WITH_MANAGER });
      if (!raw.ok) return raw;
      const person = parsePerson(raw.value);
      return person === undefined ? err({ kind: 'permanent', message: `Graph returned no user for ${userId}` }) : ok(person);
    },
  };
};
