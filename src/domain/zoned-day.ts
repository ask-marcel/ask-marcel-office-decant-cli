import { nameIn } from './zone-names.ts';

// The day a message belongs to, counted where the mailbox lives rather than where the export runs.
// Every timestamp Graph returns is UTC, so a message received at 2026-06-10T16:40Z is the 11th in a
// UTC+8 tenant: formatting the raw value files the thread under a day it never had. Machine time
// would look right until an export ran from a laptop in another country, and since the day is part
// of a folder name that is never rebuilt, the drift would leave a second folder behind.

// Fixed width on purpose. The day is the leading segment of every thread folder name, so a reader
// and a parser can both take it by position, whether or not the message carried a usable time.
export const UNDATED_DAY = '0000-00-00';

// The same for a heading, which carries the hour as well. Fixed width for the same reason.
export const UNDATED_TIME = '0000-00-00 00:00';

// `en-CA` is the locale that formats as YYYY-MM-DD, which is the shape the folder name wants.
const AS_DAY = 'en-CA';

const PARTS = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;

// `hourCycle: 'h23'` because `en-CA` otherwise writes midnight as 24:00, which reads as a day that
// does not exist and sorts after every other hour of it.
const WITH_TIME = { ...PARTS, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;

// Built once. `Intl.supportedValuesOf` allocates a fresh array of some four hundred names on every
// call, and this is asked per message.
const KNOWN_ZONES = new Set(Intl.supportedValuesOf('timeZone'));

// Checked where a run is configured, so a mailbox never starts counting days in a zone that will
// turn out not to exist. A tenant reports its zone in Windows spelling ("China Standard Time")
// unless it is set to IANA, and that spelling is not one of these.
export const isKnownZone = (zone: string): boolean => nameIn(KNOWN_ZONES, zone) !== undefined;

// Total by construction rather than by catching: `Intl` throws a RangeError both on a zone it does
// not know and on a time that is not one, and neither belongs in a domain module. A message with no
// usable timestamp still needs somewhere to go, and a zone that slipped past `isKnownZone` should
// cost a wrong label rather than the whole run.
export const dayIn = (instantIso: string, zone: string): string => {
  const at = Date.parse(instantIso);
  if (Number.isNaN(at)) return UNDATED_DAY;
  return new Intl.DateTimeFormat(AS_DAY, { ...PARTS, timeZone: nameIn(KNOWN_ZONES, zone) ?? 'UTC' }).format(at);
};

// The time a message reads as having arrived, told where the mailbox lives. A heading sliced off the
// raw UTC string disagrees with the folder the thread sits in, which IS counted in the zone, and
// with the clock the reader has their mail open on. `en-CA` renders as `YYYY-MM-DD, HH:mm`; the
// comma goes so the heading reads as one stamp.
export const timeIn = (instantIso: string, zone: string): string => {
  const at = Date.parse(instantIso);
  if (Number.isNaN(at)) return UNDATED_TIME;
  return new Intl.DateTimeFormat(AS_DAY, { ...WITH_TIME, timeZone: nameIn(KNOWN_ZONES, zone) ?? 'UTC' }).format(at).replace(', ', ' ');
};

const HALF_DAY = 43_200_000;

// Each zone is a whole number of quarter hours from UTC, so a midnight of any zone falls on one.
const QUARTER_HOUR = 900_000;

// The day that a time stands for when it can be a day with no time of its own. Microsoft 365 keeps such
// a day as the midnight that starts it where it was given, and answers in UTC: 24 December given in
// Shanghai comes back as 16:00 on the 23rd. A midnight of the run's own zone is that day. Else the
// nearest midnight is meant, since a zone is at most half a day from UTC, but for the few islands that
// are further: there the zone of the run must be their own. So the day is right too when the run counts in
// another zone than the person, as on a server in UTC. Any other time is a moment, on the day of the zone.
export const markedDayIn = (instantIso: string, zone: string): string => {
  const at = Date.parse(instantIso);
  if (Number.isNaN(at)) return UNDATED_DAY;
  if (at % QUARTER_HOUR !== 0 || timeIn(instantIso, zone).endsWith(' 00:00')) return dayIn(instantIso, zone);
  return dayIn(new Date(at + HALF_DAY).toISOString(), 'UTC');
};

const DAY_MS = 86_400_000;
const DAY_LENGTH = 'YYYY-MM-DD'.length;

const daysOn = (day: string, count: number): string | undefined => {
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(at) ? undefined : new Date(at + count * DAY_MS).toISOString().slice(0, DAY_LENGTH);
};

// The day before and the day after, and none for a day nobody lived, which is where a message with no
// time is filed.
export const dayBefore = (day: string): string | undefined => daysOn(day, -1);

export const dayAfter = (day: string): string | undefined => daysOn(day, 1);
