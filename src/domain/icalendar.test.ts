import { describe, expect, it } from 'bun:test';
import { isCalendar, renderCalendar } from './icalendar.ts';

// An Outlook invitation, trimmed to the shapes that matter: a timezone block of rules nobody reads,
// a description repeating the mail it rode in on, parameters on half the properties, and one folded
// line, which is how iCalendar wraps anything past 75 characters.
const INVITE = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'PRODID:Microsoft Exchange Server 2010',
  'VERSION:2.0',
  'BEGIN:VTIMEZONE',
  'TZID:W. Europe Standard Time',
  'BEGIN:STANDARD',
  'DTSTART:16010101T030000',
  'TZOFFSETFROM:+0200',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'ORGANIZER;CN=Nina Alder:mailto:nina@example.com',
  'ATTENDEE;ROLE=REQ-PARTICIPANT;CN=Valerie Fairbanks:mailto:valerie@exa',
  ' mple.com',
  'ATTENDEE;ROLE=OPT-PARTICIPANT;CN=Lim Wei Ming:mailto:lim@example.com',
  'DESCRIPTION:Everything the mail already said\\, at length',
  'SUMMARY;LANGUAGE=en-GB:smartRoute x Fabrikam',
  'DTSTART;TZID=W. Europe Standard Time:20260812T080000',
  'DTEND;TZID=W. Europe Standard Time:20260812T090000',
  'LOCATION;LANGUAGE=en-GB:Microsoft Teams Meeting',
  'X-MICROSOFT-CDO-BUSYSTATUS:BUSY',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('telling an invitation from anything else', () => {
  it('a calendar file says so on its first line', () => {
    expect(isCalendar(INVITE)).toBe(true);
  });

  it('a document that merely mentions a meeting is not one', () => {
    expect(isCalendar('We should put a VCALENDAR in the mail.')).toBe(false);
  });
});

describe('reading a meeting invitation', () => {
  it('is the meeting and what it says: the timezone rules and the vendor properties go', () => {
    expect(renderCalendar(INVITE)).toBe(
      [
        '## smartRoute x Fabrikam',
        '',
        '- **When:** 2026-08-12 08:00 (W. Europe Standard Time) to 09:00',
        '- **Where:** Microsoft Teams Meeting',
        '- **Organiser:** Nina Alder',
        '- **Attendees:** Valerie Fairbanks, Lim Wei Ming',
        '',
        'Everything the mail already said, at length',
      ].join('\n')
    );
  });

  it('a cancellation reads as one rather than as another meeting', () => {
    expect(renderCalendar(INVITE.replace('METHOD:REQUEST', 'METHOD:CANCEL'))).toContain('- **Status:** cancelled');
  });

  it('a meeting that repeats says how often, semicolons in the rule and all', () => {
    const weekly = INVITE.replace('END:VEVENT', 'RRULE:FREQ=WEEKLY;BYDAY=MO\r\nEND:VEVENT');

    expect(renderCalendar(weekly)).toContain('- **Repeats:** FREQ=WEEKLY;BYDAY=MO');
  });

  it('a time given in UTC says so rather than naming a zone it does not have', () => {
    const utc = INVITE.replace('DTSTART;TZID=W. Europe Standard Time:20260812T080000', 'DTSTART:20260812T060000Z');

    expect(renderCalendar(utc)).toContain('- **When:** 2026-08-12 06:00 (UTC) to 09:00 (W. Europe Standard Time)');
  });

  it('a meeting ending on another day says which day it ends', () => {
    const overnight = INVITE.replace('DTEND;TZID=W. Europe Standard Time:20260812T090000', 'DTEND;TZID=W. Europe Standard Time:20260813T090000');

    expect(renderCalendar(overnight)).toContain('- **When:** 2026-08-12 08:00 (W. Europe Standard Time) to 2026-08-13 09:00');
  });

  it('a meeting with no end says only when it starts', () => {
    const open = INVITE.replace('DTEND;TZID=W. Europe Standard Time:20260812T090000\r\n', '');

    expect(renderCalendar(open)).toContain('- **When:** 2026-08-12 08:00 (W. Europe Standard Time)\n');
  });

  it('a date the invitation writes in no shape we know is shown exactly as it wrote it', () => {
    const odd = INVITE.replace('DTSTART;TZID=W. Europe Standard Time:20260812T080000', 'DTSTART;VALUE=DATE:20260812');

    expect(renderCalendar(odd)).toContain('- **When:** 20260812 to 2026-08-12 09:00 (W. Europe Standard Time)');
  });

  it('someone the invitation names only by address is named by it', () => {
    const bare = INVITE.replace('ATTENDEE;ROLE=OPT-PARTICIPANT;CN=Lim Wei Ming:mailto:lim@example.com', 'ATTENDEE;ROLE=OPT-PARTICIPANT:MAILTO:lim@example.com');

    expect(renderCalendar(bare)).toContain('- **Attendees:** Valerie Fairbanks, lim@example.com');
  });

  it('a line continued after a tab is joined like any other', () => {
    const tabbed = INVITE.replace('SUMMARY;LANGUAGE=en-GB:smartRoute x Fabrikam', 'SUMMARY:smartRoute x\r\n\t Fabrikam');

    expect(renderCalendar(tabbed)).toContain('## smartRoute x Fabrikam');
  });

  it('an escaped comma is read as the comma it stands for, and an escaped break as a break', () => {
    const escaped = INVITE.replace('LOCATION;LANGUAGE=en-GB:Microsoft Teams Meeting', 'LOCATION:Fabrikam\\, Neckarsulm\\nRoom 2');

    expect(renderCalendar(escaped)).toContain('- **Where:** Fabrikam, Neckarsulm\nRoom 2');
  });

  it('a meeting with nothing but a name is still a record', () => {
    expect(renderCalendar('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Retro\r\nEND:VEVENT\r\nEND:VCALENDAR')).toBe('## Retro\n');
  });

  it('a meeting the invitation does not even name is still a record', () => {
    expect(renderCalendar('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nLOCATION:Teams\r\nEND:VEVENT\r\nEND:VCALENDAR')).toBe('## Meeting\n\n- **Where:** Teams');
  });

  it('an exported calendar of two meetings renders both, in the order it holds them', () => {
    const second = ['BEGIN:VEVENT', 'SUMMARY:Retro', 'DTSTART:20260813T090000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const rendered = renderCalendar(INVITE.replace('END:VCALENDAR', second));

    expect(rendered.indexOf('## smartRoute x Fabrikam')).toBeLessThan(rendered.indexOf('## Retro'));
    expect(rendered).toContain('\n\n## Retro');
  });

  it('a property named in lower case is the property it names', () => {
    const shouty = INVITE.replace('SUMMARY;LANGUAGE=en-GB:smartRoute x Fabrikam', 'summary;language=en-GB:smartRoute x Fabrikam');

    expect(renderCalendar(shouty)).toContain('## smartRoute x Fabrikam');
  });

  it('a parameter named in lower case is read too, zones being where that shows', () => {
    const lower = INVITE.replace('DTSTART;TZID=W. Europe Standard Time:', 'DTSTART;tzid=W. Europe Standard Time:');

    expect(renderCalendar(lower)).toContain('- **When:** 2026-08-12 08:00 (W. Europe Standard Time) to 09:00');
  });

  it('a line carrying no colon at all is passed over rather than read as a property', () => {
    const noise = INVITE.replace('BEGIN:VEVENT\r\n', 'BEGIN:VEVENT\r\nGARBAGE\r\n');

    expect(renderCalendar(noise)).toContain('## smartRoute x Fabrikam');
  });

  it('a property with an empty name is passed over as well', () => {
    const empty = INVITE.replace('BEGIN:VEVENT\r\n', 'BEGIN:VEVENT\r\n:orphan\r\n');

    expect(renderCalendar(empty)).toContain('## smartRoute x Fabrikam');
  });

  it('an escaped backslash is read as the one backslash it stands for', () => {
    const escaped = INVITE.replace('LOCATION;LANGUAGE=en-GB:Microsoft Teams Meeting', 'LOCATION:Room A\\\\B');

    expect(renderCalendar(escaped)).toContain('- **Where:** Room A\\B');
  });

  it('a time whose date is not eight digits is shown as it was written', () => {
    const odd = INVITE.replace('DTSTART;TZID=W. Europe Standard Time:20260812T080000', 'DTSTART;TZID=W. Europe Standard Time:2026812T080000');

    expect(renderCalendar(odd)).toContain('- **When:** 2026812T080000 (W. Europe Standard Time) to 2026-08-12 09:00');
  });

  it('a calendar opening after a blank line is still a calendar', () => {
    expect(isCalendar('\r\n\r\nBEGIN:VCALENDAR')).toBe(true);
  });

  it('a file holding no meeting at all renders nothing', () => {
    expect(renderCalendar('BEGIN:VCALENDAR\r\nEND:VCALENDAR')).toBe('');
  });

  it('an invitation whose lines end in a bare line feed reads the same', () => {
    expect(renderCalendar('BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Weekly sync\nEND:VEVENT\nEND:VCALENDAR')).toBe('## Weekly sync\n');
  });

  it('a name folded over three lines is joined back into one', () => {
    const folded = ['BEGIN:VEVENT', 'SUMMARY:Quarterly plan', '  review of the', '  roadmap', 'END:VEVENT'].join('\r\n');

    expect(renderCalendar(folded)).toBe('## Quarterly plan review of the roadmap\n');
  });

  it('a line with no colon is passed over even when it opens with the name of a field', () => {
    expect(renderCalendar('BEGIN:VEVENT\r\nSUMMARY:Weekly sync\r\nLOCATIONS\r\nEND:VEVENT')).toBe('## Weekly sync\n');
  });

  it('only a leading mailto: is taken off an address, never one inside it', () => {
    const event = ['BEGIN:VEVENT', 'SUMMARY:Weekly sync', 'ATTENDEE:urn:x-mailto:desk@example.invalid', 'END:VEVENT'].join('\r\n');

    expect(renderCalendar(event)).toContain('- **Attendees:** urn:x-mailto:desk@example.invalid');
  });

  it('a time whose date runs to nine digits is shown as it was written', () => {
    expect(renderCalendar('BEGIN:VEVENT\r\nSUMMARY:Weekly sync\r\nDTSTART:120260812T080000\r\nEND:VEVENT')).toContain('- **When:** 120260812T080000');
  });

  it('a time cut short of its seconds is shown as it was written', () => {
    expect(renderCalendar('BEGIN:VEVENT\r\nSUMMARY:Weekly sync\r\nDTSTART:20260812T0800\r\nEND:VEVENT')).toContain('- **When:** 20260812T0800');
  });

  it('an all-day meeting over two days gives both days and no stray space after the second', () => {
    const allDay = ['BEGIN:VEVENT', 'SUMMARY:Offsite', 'DTSTART;VALUE=DATE:20260812', 'DTEND;VALUE=DATE:20260813', 'END:VEVENT'].join('\r\n');

    expect(renderCalendar(allDay)).toBe('## Offsite\n\n- **When:** 20260812 to 20260813');
  });

  it('a description that quotes the line opening a meeting does not open another one', () => {
    const quoting = ['BEGIN:VEVENT', 'SUMMARY:Weekly sync', 'DESCRIPTION:Each entry starts with BEGIN:VEVENT', 'END:VEVENT'].join('\r\n');

    expect(renderCalendar(quoting)).toBe('## Weekly sync\n\nEach entry starts with BEGIN:VEVENT');
  });

  it('a description that quotes the line closing a meeting does not close it early', () => {
    const quoting = ['BEGIN:VEVENT', 'DESCRIPTION:Each entry stops at END:VEVENT', 'SUMMARY:Weekly sync', 'END:VEVENT'].join('\r\n');

    expect(renderCalendar(quoting)).toBe('## Weekly sync\n\nEach entry stops at END:VEVENT');
  });

  it('a cancellation still reads as one when its method carries a trailing space', () => {
    expect(renderCalendar(INVITE.replace('METHOD:REQUEST', 'METHOD:CANCEL '))).toContain('- **Status:** cancelled');
  });

  it('what follows the end of a meeting is not read into it', () => {
    const withTask = ['BEGIN:VEVENT', 'SUMMARY:Weekly sync', 'END:VEVENT', 'BEGIN:VTODO', 'LOCATION:Front desk', 'END:VTODO'].join('\r\n');

    expect(renderCalendar(withTask)).toBe('## Weekly sync\n\n\n## Task\n\n- **Where:** Front desk');
  });
});

describe('a name between quotes in a calendar file', () => {
  const event = (...lines: ReadonlyArray<string>): string => ['BEGIN:VEVENT', 'SUMMARY:Offsite', ...lines, 'END:VEVENT'].join('\r\n');

  it('a colon or a semicolon between quotes ends neither a name nor a parameter', () => {
    const quoted = event('ATTENDEE;CN="Fairbanks; Valerie: guest";ROLE=REQ-PARTICIPANT:mailto:valerie@example.com', 'LOCATION;ALTREP="cid:part1@example.com":Room 2');

    expect(renderCalendar(quoted)).toBe('## Offsite\n\n- **Where:** Room 2\n- **Attendees:** Fairbanks; Valerie: guest');
  });

  it('a quote that never closes does not cost the line', () => {
    expect(renderCalendar(event('LOCATION;X="open:Room 2'))).toContain('- **Where:** Room 2');
    expect(renderCalendar(event('ATTENDEE;CN=Room 5" TV;ROLE=REQ-PARTICIPANT:mailto:tv@example.com'))).toContain('- **Attendees:** Room 5" TV');
    expect(renderCalendar(event('ATTENDEE;CN=Room 5" TV;ROLE=REQ-PARTICIPANT:mailto:tv@example.com'))).not.toContain('ROLE');
  });
});

describe('what an invitation says and points at', () => {
  const event = (...lines: ReadonlyArray<string>): string => ['BEGIN:VEVENT', 'SUMMARY:Offsite', ...lines, 'END:VEVENT'].join('\r\n');
  const SAID_IN_THE_MAIL = '_The mail or the event that it came with has the same text._';

  it('gives its link and each file it names', () => {
    const rendered = renderCalendar(event('URL:https://example.com/offsite', 'ATTACH:https://example.com/plan.pdf', 'ATTACH;FMTTYPE=application/pdf:https://example.com/map.pdf'));

    expect(rendered).toBe('## Offsite\n\n- **Link:** https://example.com/offsite\n- **Attachments:** https://example.com/plan.pdf, https://example.com/map.pdf');
  });

  it('names a file that is inside it, and says that this note does not have it', () => {
    const inside = event(
      'ATTACH;ENCODING=BASE64;VALUE=BINARY;X-FILENAME="Plan; final.pdf":QUJD',
      'ATTACH;VALUE=BINARY;ENCODING=BASE64;FILENAME=Map.pdf:QUJD',
      'ATTACH;encoding=base64:QUJD',
      'ATTACH;value=binary:QUJD',
      'ATTACH:data:text/plain;base64,QUJD'
    );

    expect(renderCalendar(inside)).toBe(
      '## Offsite\n\n- **Attachments:** Plan; final.pdf (inside the invitation, not in this note), Map.pdf (inside the invitation, not in this note), a file (inside the invitation, not in this note), a file (inside the invitation, not in this note), a file (inside the invitation, not in this note)'
    );
  });

  it('a file that the mail carries is not named by its id in that mail', () => {
    expect(renderCalendar(event('ATTACH:CID:part1@example.com'))).toBe('## Offsite\n\n- **Attachments:** a file (in the mail that it came with)');
  });

  it('gives each comment and each list of categories', () => {
    const rendered = renderCalendar(event('COMMENT:One', 'COMMENT:Two', 'CATEGORIES:Travel', 'CATEGORIES:Team'));

    expect(rendered).toBe('## Offsite\n\n- **Comment:** One\n- **Comment:** Two\n- **Categories:** Travel,Team');
  });

  it('gives how long it lasts and the days that a series leaves out', () => {
    const rendered = renderCalendar(event('DTSTART:20260812T080000Z', 'DURATION:PT1H', 'EXDATE:20260819T080000Z,20260826T080000Z', 'EXDATE;VALUE=DATE:20260902'));

    expect(rendered).toBe('## Offsite\n\n- **When:** 2026-08-12 08:00 (UTC)\n- **Lasts:** PT1H\n- **Not on:** 2026-08-19 08:00 (UTC), 2026-08-26 08:00 (UTC), 20260902');
  });

  it('a meeting that says itself that it is cancelled is given as cancelled, and one that is sure is not', () => {
    expect(renderCalendar(event('STATUS:CANCELLED'))).toBe('## Offsite\n\n- **Status:** cancelled');
    expect(renderCalendar(event('STATUS:CONFIRMED'))).toBe('## Offsite\n');
  });

  it('gives the comment and the categories', () => {
    expect(renderCalendar(event('COMMENT:Bring boots\\, please', 'CATEGORIES:Travel,Team'))).toBe(
      '## Offsite\n\n- **Comment:** Bring boots, please\n- **Categories:** Travel,Team'
    );
  });

  it('the text of a reminder is not the text of the meeting, and what follows it still is', () => {
    const reminded = event('BEGIN:VALARM', 'DESCRIPTION:Reminder', 'ATTACH:https://example.com/bell.wav', 'END:VALARM', 'LOCATION:Room 2');

    expect(renderCalendar(reminded)).toBe('## Offsite\n\n- **Where:** Room 2');
  });

  it.each(['BEGIN:VEVENT', 'END:VEVENT'])('a reminder that never closes ends at %s, and the next meeting is there', (end) => {
    const open = ['BEGIN:VEVENT', 'SUMMARY:First', 'BEGIN:VALARM', 'DESCRIPTION:Reminder', ...(end === 'END:VEVENT' ? [end] : [])].join('\r\n');

    expect(renderCalendar(`${open}\r\n${event('LOCATION:Room 2')}`)).toBe('## First\n\n\n## Offsite\n\n- **Where:** Room 2');
  });

  it('text that it has only as a web page is read from that', () => {
    const alt = 'X-ALT-DESC;FMTTYPE=text/html:<html><body><p>Bring boots</p></body></html>';

    expect(renderCalendar(event(alt))).toBe('## Offsite\n\nBring boots');
    expect(renderCalendar(event('DESCRIPTION: ', alt))).toBe('## Offsite\n\nBring boots');
    expect(renderCalendar(event('DESCRIPTION:Bring a coat', alt))).toBe('## Offsite\n\nBring a coat');
  });

  it('a link that Outlook wrapped reads as where it goes', () => {
    const wrapped = 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05';

    expect(renderCalendar(event(`URL:${wrapped}`, `DESCRIPTION:See ${wrapped} first`))).toBe(
      '## Offsite\n\n- **Link:** https://example.com/agenda\n\nSee https://example.com/agenda first'
    );
  });

  const RULE = '_'.repeat(80);
  const LINK = 'https://teams.microsoft.com/meet/123?p=abc';
  const JOIN = `${RULE}\\nJoin: ${LINK}\\nMeeting ID: 123\\n${RULE}`;

  it('the lines about how to join become one line with the link', () => {
    expect(renderCalendar(event(`DESCRIPTION:Bring boots\\n${JOIN}`))).toBe('## Offsite\n\nBring boots\nOnline meeting: https://teams.microsoft.com/meet/123?p=abc');
  });

  it('the lines about how to join become one line also when Outlook wrapped the link', () => {
    const wrapped = JOIN.replace(LINK, `https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(LINK)}&data=05`);

    expect(renderCalendar(event(`DESCRIPTION:Bring boots\\n${wrapped}`))).toBe(`## Offsite\n\nBring boots\nOnline meeting: ${LINK}`);
  });

  it.each([
    ['see https://example.com/agenda', 'https://example.com/agenda'],
    ['see https://example.com/my_agenda', '[https://example.com/my\\_agenda](https://example.com/my_agenda)'],
    ['see https://example.com/agenda<https://example.com/agenda>', '[https://example.com/agenda](https://example.com/agenda)'],
    ['see https://example.com/agenda <https://example.com/agenda>', 'https://example.com/agenda'],
    ['see https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05', 'https://example.com/agenda'],
    ['see the agenda<https://example.com/agenda>', '[the agenda](https://example.com/agenda)'],
  ])('text that the mail has too is not given again, however the mail writes it: %s', (link, inTheMail) => {
    const described = event(`DESCRIPTION:Bring boots_and\\, please\\n${link} for all`);

    expect(renderCalendar(described, `Hello,\n\n**Bring** boots\\_and, please  \nsee ${inTheMail} for all\n\nNina`)).toBe(`## Offsite\n\n${SAID_IN_THE_MAIL}`);
  });

  it('text that the mail has only in part is given whole', () => {
    expect(renderCalendar(event('DESCRIPTION:Bring boots and a coat, for it rains on the hill'), 'Bring boots and a coat, for it rains')).toBe(
      '## Offsite\n\nBring boots and a coat, for it rains on the hill'
    );
  });

  it('an invitation that says only how to join keeps the link, whatever the mail says', () => {
    expect(renderCalendar(event(`DESCRIPTION:${JOIN}`), 'Bring boots')).toBe('## Offsite\n\nOnline meeting: https://teams.microsoft.com/meet/123?p=abc');
  });
});

describe('reading a task of a calendar file', () => {
  const task = (...lines: ReadonlyArray<string>): string => ['BEGIN:VTODO', ...lines, 'END:VTODO'].join('\r\n');

  it('gives its name, its days, how far it is and its text', () => {
    const rendered = renderCalendar(
      task('SUMMARY:Book the barn', 'DTSTART:20260812T080000Z', 'DUE;TZID=Europe/Paris:20260814T170000', 'STATUS:IN-PROCESS', 'PERCENT-COMPLETE:40', 'DESCRIPTION:Ask for a heater')
    );

    expect(rendered).toBe(
      [
        '## Task: Book the barn',
        '',
        '- **Start:** 2026-08-12 08:00 (UTC)',
        '- **Due:** 2026-08-14 17:00 (Europe/Paris)',
        '- **Status:** in progress',
        '- **Done:** 40 %',
        '',
        'Ask for a heater',
      ].join('\n')
    );
  });

  it.each([
    ['NEEDS-ACTION', 'open'],
    ['COMPLETED', 'done'],
    ['CANCELLED', 'cancelled'],
    ['X-LATER', 'X-LATER'],
  ])('a status of %s reads as %s', (status, said) => {
    expect(renderCalendar(task(`STATUS:${status}`))).toBe(`## Task\n\n- **Status:** ${said}`);
  });

  it('gives the day it was done', () => {
    expect(renderCalendar(task('COMPLETED:20260813T090000Z'))).toBe('## Task\n\n- **Completed:** 2026-08-13 09:00 (UTC)');
  });
});
