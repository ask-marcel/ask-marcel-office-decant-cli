import { htmlToText } from './html-text.ts';
import { joinLine, withoutJoinBlocks } from './join-block.ts';
import { unwrapSafelinks } from './safelink.ts';
import { sayingOf } from './same-text.ts';

// The meetings and the tasks of a calendar file, read down to what a person wrote in them. The rest of an
// Outlook `.ics` is a timezone block of daylight-saving rules and vendor `X-` properties, which a reader of
// the knowledge base has no use for. The file itself is not kept, so what is left out here is nowhere.
// No timezone arithmetic happens here: there is no zone database to do it with, so a time is shown
// exactly as the invitation states it, the zone it names included.

export const isCalendar = (text: string): boolean => text.trimStart().startsWith('BEGIN:VCALENDAR');

// iCalendar wraps anything past 75 octets, continuing it on a line that opens with a space or a tab.
const unfold = (text: string): ReadonlyArray<string> =>
  text.split(/\r?\n/).reduce<string[]>((lines, line) => {
    const previous = lines[lines.length - 1];
    const continues = (line.startsWith(' ') || line.startsWith('\t')) && previous !== undefined;
    if (continues) lines[lines.length - 1] = `${previous ?? ''}${line.slice(1)}`;
    if (!continues) lines.push(line);
    return lines;
  }, []);

type Property = { readonly name: string; readonly params: string; readonly value: string };

const unescape = (value: string): string => value.replace(/\\([nN,;\\])/g, (_, char: string) => (char.toLowerCase() === 'n' ? '\n' : char));

// The text between the marks that stand outside quotes: `CN="Doe; Jane: guest"` is one parameter.
const splitOutside = (text: string, mark: string): ReadonlyArray<string> => {
  const pieces: string[] = [];
  let quoted = false;
  let from = 0;
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '"') quoted = !quoted;
    if (text[at] !== mark || quoted) continue;
    pieces.push(text.slice(from, at));
    from = at + 1;
  }
  return [...pieces, text.slice(from)];
};

// Where the head of a line ends: at the first colon outside quotes, or at the first of all when a quote
// never closes.
const headEnd = (line: string): number => {
  const [head, ...rest] = splitOutside(line, ':');
  return head === undefined || rest.length === 0 ? line.indexOf(':') : head.length;
};

// A property is `NAME;PARAM=VALUE:the value`.
const propertyOf = (line: string): Property | undefined => {
  const colon = headEnd(line);
  if (colon <= 0) return undefined;
  const head = line.slice(0, colon);
  const semicolon = head.indexOf(';');
  const name = semicolon === -1 ? head : head.slice(0, semicolon);
  return { name: name.toUpperCase(), params: semicolon === -1 ? '' : head.slice(semicolon + 1), value: unescape(line.slice(colon + 1)) };
};

const paramsOf = (params: string): ReadonlyArray<string> => (params.split('"').length % 2 === 0 ? params.split(';') : splitOutside(params, ';'));

const paramOf = (params: string, name: string): string | undefined =>
  paramsOf(params).flatMap((pair) => (pair.toUpperCase().startsWith(`${name}=`) ? [pair.slice(name.length + 1).replace(/^"(.*)"$/, '$1')] : []))[0];

// A person is named by their common name where the invitation gives one, and by their address
// otherwise, which is all a `mailto:` holds.
const personOf = (property: Property): string => paramOf(property.params, 'CN') ?? property.value.replace(/^mailto:/i, '');

type Stamp = { readonly date: string; readonly time: string; readonly zone?: string };

const STAMP = /^\d{8}T\d{6}/;

const stampOf = (property: Property): Stamp => {
  const raw = property.value;
  const zone = raw.endsWith('Z') ? 'UTC' : paramOf(property.params, 'TZID');
  if (!STAMP.test(raw)) return { date: raw, time: '', zone };
  return { date: `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`, time: `${raw.slice(9, 11)}:${raw.slice(11, 13)}`, zone };
};

const withZone = (when: string, zone: string | undefined): string => (zone === undefined ? when : `${when} (${zone})`);

// The end repeats neither the day nor the zone the start already gave: a meeting almost always ends
// on the day it began, and a range saying the same zone twice reads as two different ones.
const tailOf = (from: Stamp, to: Stamp): string => withZone(to.date === from.date ? to.time : `${to.date} ${to.time}`.trim(), to.zone === from.zone ? undefined : to.zone);

const whenOf = (from: Stamp | undefined, to: Stamp | undefined): string | undefined => {
  if (from === undefined) return undefined;
  const opened = withZone(`${from.date} ${from.time}`.trim(), from.zone);
  return to === undefined ? opened : `${opened} to ${tailOf(from, to)}`;
};

const OPENS = /^BEGIN:(VEVENT|VTODO)/;

// A reminder inside a meeting has a text of its own, which is not the text of the meeting. One that never
// closes ends where the next meeting opens, so that it does not take that one with it.
const withoutReminders = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  let inside = false;
  return lines.filter((line) => {
    if (line.startsWith('BEGIN:VALARM')) inside = true;
    if (OPENS.test(line)) inside = false;
    const own = !inside;
    if (line.startsWith('END:VALARM')) inside = false;
    return own;
  });
};

type Entry = { readonly kind: 'VEVENT' | 'VTODO'; readonly properties: Property[] };

const CLOSES = /^END:(?:VEVENT|VTODO)/;

const entriesOf = (lines: ReadonlyArray<string>): ReadonlyArray<Entry> => {
  const entries: Entry[] = [];
  let open: Entry | undefined;
  for (const line of withoutReminders(lines)) {
    const kind = OPENS.exec(line)?.[1];
    if (kind !== undefined) {
      open = { kind: kind === 'VTODO' ? 'VTODO' : 'VEVENT', properties: [] };
      entries.push(open);
    }
    if (CLOSES.test(line)) open = undefined;
    const property = propertyOf(line);
    if (open !== undefined && property !== undefined) open.properties.push(property);
  }
  return entries;
};

const allOf = (properties: ReadonlyArray<Property>, name: string): ReadonlyArray<Property> => properties.filter((property) => property.name === name);

const firstOf = (properties: ReadonlyArray<Property>, name: string): Property | undefined => properties.find((property) => property.name === name);

const row = (label: string, value: string | undefined): ReadonlyArray<string> => (value === undefined || value.length === 0 ? [] : [`- **${label}:** ${value}`]);

const stampFor = (properties: ReadonlyArray<Property>, name: string): Stamp | undefined => {
  const found = firstOf(properties, name);
  return found === undefined ? undefined : stampOf(found);
};

const dayFor = (properties: ReadonlyArray<Property>, name: string): string | undefined => whenOf(stampFor(properties, name), undefined);

const holdsBytes = ({ params, value }: Property): boolean =>
  /^data:/i.test(value) || paramOf(params, 'VALUE')?.toUpperCase() === 'BINARY' || paramOf(params, 'ENCODING')?.toUpperCase() === 'BASE64';

// A file by its address, or by its name when the invitation holds the file itself. A `cid:` names a file of
// the mail by an id that says nothing to a reader.
const attachedTo = (property: Property): string => {
  const name = paramOf(property.params, 'FILENAME') ?? paramOf(property.params, 'X-FILENAME') ?? 'a file';
  if (holdsBytes(property)) return `${name} (inside the invitation, not in this note)`;
  return /^cid:/i.test(property.value) ? `${name} (in the mail that it came with)` : property.value;
};

const STATUS: ReadonlyMap<string, string> = new Map([
  ['NEEDS-ACTION', 'open'],
  ['IN-PROCESS', 'in progress'],
  ['COMPLETED', 'done'],
  ['CANCELLED', 'cancelled'],
]);

const taskRows = (properties: ReadonlyArray<Property>): ReadonlyArray<string> => {
  const status = firstOf(properties, 'STATUS')?.value;
  const part = firstOf(properties, 'PERCENT-COMPLETE')?.value;
  return [
    ...row('Start', dayFor(properties, 'DTSTART')),
    ...row('Due', dayFor(properties, 'DUE')),
    ...row('Status', status === undefined ? undefined : (STATUS.get(status) ?? status)),
    ...row('Done', part === undefined ? undefined : `${part} %`),
    ...row('Completed', dayFor(properties, 'COMPLETED')),
  ];
};

const peopleRows = (properties: ReadonlyArray<Property>): ReadonlyArray<string> => {
  const attendees = allOf(properties, 'ATTENDEE').map(personOf);
  const organiser = firstOf(properties, 'ORGANIZER');
  return [...row('Organiser', organiser === undefined ? undefined : personOf(organiser)), ...row('Attendees', attendees.join(', '))];
};

// What it says, unless the mail that it came with says the same.
const saidIn = (properties: ReadonlyArray<Property>, isSaid: (text: string) => boolean): ReadonlyArray<string> => {
  const plain = (firstOf(properties, 'DESCRIPTION')?.value ?? '').trim();
  const text = unwrapSafelinks(plain.length > 0 ? plain : htmlToText(firstOf(properties, 'X-ALT-DESC')?.value ?? ''));
  const said = withoutJoinBlocks(text, joinLine).trim();
  if (said.length === 0) return [];
  return ['', isSaid(text) ? '_The mail or the event that it came with has the same text._' : said];
};

// The days left out of a series, one or more to a line.
const daysOf = (property: Property): ReadonlyArray<string> => property.value.split(',').flatMap((value) => whenOf(stampOf({ ...property, value }), undefined) ?? []);

// A task says so by its own status.
const isCancelled = ({ kind, properties }: Entry): boolean => kind === 'VEVENT' && firstOf(properties, 'STATUS')?.value === 'CANCELLED';

const titleOf = ({ kind, properties }: Entry): string => {
  const name = firstOf(properties, 'SUMMARY')?.value;
  if (kind === 'VEVENT') return name ?? 'Meeting';
  return name === undefined ? 'Task' : `Task: ${name}`;
};

const renderEntry = (entry: Entry, method: string | undefined, isSaid: (text: string) => boolean): string => {
  const { kind, properties } = entry;
  const rows = [
    ...(kind === 'VTODO' ? taskRows(properties) : row('When', whenOf(stampFor(properties, 'DTSTART'), stampFor(properties, 'DTEND')))),
    ...row('Lasts', firstOf(properties, 'DURATION')?.value),
    ...row('Where', firstOf(properties, 'LOCATION')?.value),
    ...peopleRows(properties),
    ...row('Repeats', firstOf(properties, 'RRULE')?.value),
    ...row('Not on', allOf(properties, 'EXDATE').flatMap(daysOf).join(', ')),
    ...row('Status', method === 'CANCEL' || isCancelled(entry) ? 'cancelled' : undefined),
    ...row('Link', firstOf(properties, 'URL')?.value),
    ...row('Attachments', allOf(properties, 'ATTACH').map(attachedTo).join(', ')),
    ...allOf(properties, 'COMMENT').flatMap(({ value }) => row('Comment', value)),
    ...row(
      'Categories',
      allOf(properties, 'CATEGORIES')
        .map(({ value }) => value)
        .join(',')
    ),
  ];
  const said = saidIn(properties, isSaid);
  return [`## ${titleOf(entry)}`, '', ...rows, ...(rows.length === 0 ? said.slice(1) : said)].join('\n');
};

// `mail` is the text of the mail or the event that the file came with, when it came with one.
export const renderCalendar = (text: string, mail = ''): string => {
  const lines = unfold(text);
  const method = lines.flatMap((line) => (line.startsWith('METHOD:') ? [line.slice('METHOD:'.length).trim()] : []))[0];
  const isSaid = sayingOf(mail);
  return unwrapSafelinks(
    entriesOf(lines)
      .map((entry) => renderEntry(entry, method, isSaid))
      .join('\n\n')
  );
};
