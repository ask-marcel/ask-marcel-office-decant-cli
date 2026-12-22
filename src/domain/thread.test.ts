import { describe, expect, it } from 'bun:test';
import type { MailMessage } from './mail-message.ts';
import { participantsOf, renderThread, threadTitle, withoutMailHeaders, withoutQuotedMarker } from './thread.ts';

const message = (over: Partial<MailMessage> = {}): MailMessage => ({
  id: 'm1',
  conversationId: 'AAQkADk0...=',
  subject: 'Contrat Contoso',
  received: '2026-05-12T09:31:00Z',
  hasAttachments: false,
  from: { name: 'Jane Doe', address: 'jane@example.com' },
  to: [{ name: 'Valerie FAIRBANKS', address: 'valerie@example.com' }],
  isDeleted: false,
  ...over,
});

describe('reading the subject a thread is known by', () => {
  it('a reply keeps the thread under the subject it started with', () => {
    expect(threadTitle('RE: RE: Contrat Contoso')).toBe(threadTitle('Contrat Contoso'));
  });

  it('forwards and French replies are stripped the same way', () => {
    expect(threadTitle('FW: Contrat')).toBe('Contrat');
    expect(threadTitle('TR: Contrat')).toBe('Contrat');
    expect(threadTitle('RE: FW: Contrat')).toBe('Contrat');
    expect(threadTitle('RE[2]: Contrat')).toBe('Contrat');
    expect(threadTitle('RE [2] : Contrat')).toBe('Contrat');
    expect(threadTitle('RE:Contrat')).toBe('Contrat');
  });

  // The heading and the folder name strip the same markers, so a thread cannot read one way in the
  // document and another in the path it sits at.
  it('a marker only the folder name used to know is stripped from the heading too', () => {
    expect(threadTitle('回复: Kick-off')).toBe('Kick-off');
    expect(threadTitle('[EXTERNAL] Kick-off')).toBe('Kick-off');
  });

  it('a subject padded with spaces is trimmed, before and after its reply markers are stripped', () => {
    expect(threadTitle('   Contrat   ')).toBe('Contrat');
    expect(threadTitle('  RE:   Contrat  ')).toBe('Contrat');
  });

  it('a subject that merely contains a marker keeps it, since only a prefix says how mail travelled', () => {
    expect(threadTitle('Contrat re: signature')).toBe('Contrat re: signature');
    expect(threadTitle('REF: Contrat')).toBe('REF: Contrat');
  });

  it('a thread with no subject at all still reads as having one', () => {
    expect(threadTitle('RE:')).toBe('No subject');
    expect(threadTitle('   ')).toBe('No subject');
  });
});

// The third string literal from `ask-marcel-office-cli` that domain code depends on, after
// `**Attachments:**` and `[inline image: `. A reword upstream costs this cleanup and never the body.
describe('dropping what the converter leaves behind', () => {
  const MARKER = '_\\[Quoted reply chain removed — pass --keep-quoted true to include it\\]_';

  it('the note left where a quoted chain was is dropped', () => {
    expect(withoutQuotedMarker(`Thanks.\n\n${MARKER}`)).toBe('Thanks.');
  });

  // Inside a forward the converter quotes its own note, and taking the note alone would leave an
  // empty blockquote behind, which reads as a message someone sent with nothing in it.
  it('the same note inside a forwarded block goes with its quote marker, leaving no empty quote', () => {
    expect(withoutQuotedMarker(`Fwd:\n\n> ${MARKER}`)).toBe('Fwd:');
  });

  it('a note repeated down a long chain is dropped every time it appears', () => {
    expect(withoutQuotedMarker(`One.\n\n${MARKER}\n\nTwo.\n\n${MARKER}`)).toBe('One.\n\nTwo.');
  });

  // Only a line that IS the note, never a line that talks about one.
  it('a message discussing a quoted reply chain keeps its words', () => {
    expect(withoutQuotedMarker('I removed the quoted reply chain by hand.')).toBe('I removed the quoted reply chain by hand.');
  });

  it('a body carrying nothing else reads as having no body at all', () => {
    expect(renderThread({ subject: 'X', parts: [{ message: message(), body: MARKER }] }, 'Europe/Paris')).toContain('_This message had no readable body._');
  });
});

describe('writing a conversation as one document', () => {
  it('the whole thread is one file, oldest message first, each under who wrote it and when', () => {
    const parts = [
      {
        message: message({
          id: 'm2',
          received: '2026-05-13T10:00:00Z',
          from: { name: 'Valerie FAIRBANKS', address: 'v@example.com' },
          to: [{ name: 'Jane Doe', address: 'j@example.com' }],
        }),
        body: 'Agreed.',
      },
      { message: message({ id: 'm1' }), body: 'Here is the contract.' },
    ];

    expect(renderThread({ subject: 'RE: Contrat Contoso', parts }, 'Europe/Paris')).toBe(
      [
        '# Contrat Contoso',
        '',
        '## 2026-05-12 11:31 — Jane Doe to Valerie FAIRBANKS',
        '',
        'from jane@example.com · to valerie@example.com',
        '',
        'Here is the contract.',
        '',
        '## 2026-05-13 12:00 — Valerie FAIRBANKS to Jane Doe',
        '',
        'from v@example.com · to j@example.com',
        '',
        'Agreed.',
      ].join('\n')
    );
  });

  it('a message I sent appears in the thread beside the ones I received', () => {
    const parts = [
      { message: message({ id: 'in', received: '2026-05-12T09:31:00Z' }), body: 'Could you confirm?' },
      {
        message: message({
          id: 'out',
          received: '2026-05-12T11:00:00Z',
          from: { name: 'Valerie FAIRBANKS', address: 'valerie@example.com' },
          to: [{ name: 'Jane Doe', address: 'jane@example.com' }],
        }),
        body: 'Confirmed, signing today.',
      },
    ];

    const rendered = renderThread({ subject: 'Contrat Contoso', parts }, 'Europe/Paris');

    expect(rendered).toContain('## 2026-05-12 13:00 — Valerie FAIRBANKS to Jane Doe');
    expect(rendered).toContain('Confirmed, signing today.');
  });

  it('a message written to nobody in particular names no recipients', () => {
    const rendered = renderThread({ subject: 'Contrat', parts: [{ message: message({ from: undefined, to: [] }), body: 'Body.' }] }, 'Europe/Paris');

    expect(rendered).toBe(['# Contrat', '', '## 2026-05-12 11:31 — Unknown sender', '', 'Body.'].join('\n'));
  });

  it('a message written to several people names them all', () => {
    const to = [
      { name: 'Jane Doe', address: 'j@example.com' },
      { name: 'David Chang', address: 'd@example.com' },
    ];
    const rendered = renderThread({ subject: 'Contrat', parts: [{ message: message({ to }), body: 'Body.' }] }, 'Europe/Paris');

    expect(rendered).toContain('— Jane Doe to Jane Doe, David Chang');
  });

  it('a message copied to others names them after the people it was written to', () => {
    const cc = [{ name: 'Li Wei', address: 'li.wei@northwind.example' }];
    const rendered = renderThread({ subject: 'Contrat', parts: [{ message: message({ cc }), body: 'Body.' }] }, 'Europe/Paris');

    expect(rendered).toContain('## 2026-05-12 11:31 — Jane Doe to Valerie FAIRBANKS; cc Li Wei\n');
  });

  it('a message only copied to people names them as copied', () => {
    const cc = [{ name: 'Li Wei', address: 'li.wei@northwind.example' }];
    const rendered = renderThread({ subject: 'Contrat', parts: [{ message: message({ to: [], cc }), body: 'Body.' }] }, 'Europe/Paris');

    expect(rendered).toContain('## 2026-05-12 11:31 — Jane Doe cc Li Wei\n');
  });

  // A notice sent to everyone through Bcc shows nobody, and a heading that said nothing left a search
  // for whom it reached with nothing to find.
  it('a mail written to nobody anyone can see says so', () => {
    const rendered = renderThread({ subject: 'Contrat', parts: [{ message: message({ to: [], cc: [] }), body: 'Body.' }] }, 'Europe/Paris');

    expect(rendered).toContain('## 2026-05-12 11:31 — Jane Doe to (no visible recipients)\n');
  });

  // A post goes to its group, which is the whole audience, and the post keeps no list of its own.
  it('a post in a group inbox, which keeps no recipient lists, names nobody', () => {
    const rendered = renderThread({ subject: 'Contrat', parts: [{ message: message({ to: [] }), body: 'Body.' }] }, 'Europe/Paris');

    expect(rendered).toBe(['# Contrat', '', '## 2026-05-12 11:31 — Jane Doe', '', 'from jane@example.com', '', 'Body.'].join('\n'));
  });

  it('the header block the converter adds is dropped, since the section already says all of it', () => {
    const body = ['**Subject:** FW: Kick-off', '**From:** Eva Xie <eva@example.com>', '**To:** Valerie FAIRBANKS', '**Date:** 2026-07-08', '', 'Please review the budget.'].join(
      '\n'
    );
    const rendered = renderThread({ subject: 'Kick-off', parts: [{ message: message({ from: undefined, to: [] }), body }] }, 'Europe/Paris');

    expect(rendered).toBe(['# Kick-off', '', '## 2026-05-12 11:31 — Unknown sender', '', 'Please review the budget.'].join('\n'));
  });

  it('a message that is nothing but its header block reads as having no body', () => {
    const body = '**Subject:** Kick-off\n**From:** Eva Xie';
    const rendered = renderThread({ subject: 'Kick-off', parts: [{ message: message(), body }] }, 'Europe/Paris');

    expect(rendered).toContain('_This message had no readable body._');
  });

  it('a first line that mentions a header field mid-sentence is kept, since only a line opening with one is a header', () => {
    const body = 'Please check the **Subject:** field before sending.\n\nThe rest follows.';
    const rendered = renderThread({ subject: 'Kick-off', parts: [{ message: message(), body }] }, 'Europe/Paris');

    expect(rendered).toContain('Please check the **Subject:** field before sending.');
  });

  it('a body that merely mentions those words keeps them, since only a leading block is a header', () => {
    const body = 'As agreed:\n\n**Subject:** is the wrong word here.';
    const rendered = renderThread({ subject: 'Kick-off', parts: [{ message: message(), body }] }, 'Europe/Paris');

    expect(rendered).toContain('As agreed:');
    expect(rendered).toContain('**Subject:** is the wrong word here.');
  });

  it('a message that converted to nothing says so rather than leaving a gap', () => {
    const rendered = renderThread({ subject: 'Contrat', parts: [{ message: message(), body: '   ' }] }, 'Europe/Paris');

    expect(rendered).toContain('_This message had no readable body._');
  });

  it('padding around a message body is trimmed away, so sections read evenly', () => {
    const rendered = renderThread({ subject: 'Contrat', parts: [{ message: message({ from: undefined, to: [] }), body: '\n\n  Body.  \n\n' }] }, 'Europe/Paris');

    expect(rendered).toBe(['# Contrat', '', '## 2026-05-12 11:31 — Unknown sender', '', 'Body.'].join('\n'));
  });

  it('an empty conversation still produces its title', () => {
    expect(renderThread({ subject: 'Contrat', parts: [] }, 'Europe/Paris')).toBe('# Contrat');
  });

  it('messages handed over in any order are written oldest first', () => {
    const at = (id: string, day: string): { message: MailMessage; body: string } => ({
      message: message({ id, received: `2026-05-${day}T09:00:00Z`, from: undefined, to: [] }),
      body: id,
    });

    expect(renderThread({ subject: 'Contrat', parts: [at('m2', '13'), at('m3', '14'), at('m1', '12')] }, 'Europe/Paris')).toBe(
      [
        '# Contrat',
        '',
        '## 2026-05-12 11:00 — Unknown sender',
        '',
        'm1',
        '',
        '## 2026-05-13 11:00 — Unknown sender',
        '',
        'm2',
        '',
        '## 2026-05-14 11:00 — Unknown sender',
        '',
        'm3',
      ].join('\n')
    );
  });
});

// What a search finds a message by, on the line under its heading: the addresses the heading leaves
// out, the folder it sits in, and how it is marked.
describe('the line under each heading', () => {
  const marked = message({
    cc: [{ name: 'Li Wei', address: 'li.wei@northwind.example' }],
    folderId: 'AAMk-follow',
    flag: 'flagged',
    importance: 'high',
    categories: ['Blue category', 'Project X'],
  });
  const lineOf = (over: Partial<MailMessage>, folders: Readonly<Record<string, string>> = { 'AAMk-follow': 'To_Follow' }): string =>
    renderThread({ subject: 'Contrat', parts: [{ message: { ...marked, ...over }, body: 'Body.' }], folders }, 'Europe/Paris').split('\n')[4] ?? '';

  it('gives the addresses, the folder, the flag, the importance and the categories, in that order', () => {
    expect(lineOf({})).toBe(
      'from jane@example.com · to valerie@example.com · cc li.wei@northwind.example · folder To_Follow · flag open · importance high · categories Blue category, Project X'
    );
  });

  it('a flag marked complete says so, and a message never flagged says nothing of a flag', () => {
    expect(lineOf({ flag: 'complete' })).toContain(' · flag complete · ');
    expect(lineOf({ flag: 'notFlagged' })).not.toContain('flag');
    expect(lineOf({ flag: undefined })).not.toContain('flag');
  });

  // Nearly every message is of normal importance, so only the two that stand out are written.
  it('normal importance is not written, and low importance is', () => {
    expect(lineOf({ importance: 'normal' })).not.toContain('importance');
    expect(lineOf({ importance: 'low' })).toContain(' · importance low · ');
  });

  it('a folder the run cannot name is left out, as are categories and copies the message does not have', () => {
    expect(lineOf({ categories: [], cc: [] }, {})).toBe('from jane@example.com · to valerie@example.com · flag open · importance high');
  });

  // A draft sits in the thread beside the mail that went out, and reads like it: the line says plainly
  // that nobody received it.
  it('a draft says it was not sent, right after its folder, and a message sent says nothing of it', () => {
    expect(lineOf({ isDraft: true })).toContain(' · folder To_Follow · not sent · flag open · ');
    expect(lineOf({ isDraft: true, folderId: 'AAMk-gone', flag: '', importance: 'normal', categories: [] })).toBe(
      'from jane@example.com · to valerie@example.com · cc li.wei@northwind.example · not sent'
    );
    expect(lineOf({ isDraft: false })).not.toContain('not sent');
    expect(lineOf({ isDraft: undefined })).not.toContain('not sent');
  });

  it('several people in one list are written one after the other', () => {
    const to = [
      { name: 'Valerie FAIRBANKS', address: 'valerie@example.com' },
      { name: 'Li Wei', address: 'li.wei@northwind.example' },
    ];

    expect(lineOf({ to })).toContain(' · to valerie@example.com, li.wei@northwind.example · ');
  });

  it('an address the source left empty is not written', () => {
    expect(
      lineOf({
        from: { name: 'Jane Doe', address: '' },
        to: [
          { name: 'Valerie FAIRBANKS', address: '' },
          { name: 'Ann', address: 'ann@example.com' },
        ],
      })
    ).toMatch(/^to ann@example.com · cc /);
  });

  // Nearly every mail in a mailbox was read, so only the one still waiting is written, the way only
  // the importance that stands out is.
  it('a mail not read yet says so, right after its folder, and a mail read, or with no read state, says nothing of it', () => {
    expect(lineOf({ isRead: false })).toContain(' · folder To_Follow · unread · flag open · ');
    expect(lineOf({ isRead: false, isDraft: true })).toContain(' · not sent · unread · ');
    expect(lineOf({ isRead: true })).not.toContain('unread');
    expect(lineOf({ isRead: undefined })).not.toContain('unread');
  });
});

// The ids a reader or an agent needs to act on one mail: the Graph id to call Graph with, the
// Message-ID that stays when the mail moves, and the address Outlook opens it at.
describe('the ids of each message', () => {
  const link = 'https://outlook.office365.com/owa/?ItemID=AAMk%2Bm1&exvsurl=1&viewmodel=ReadMessageItem';
  const sectionOf = (over: Partial<MailMessage>): string => renderThread({ subject: 'Contrat', parts: [{ message: message(over), body: 'Body.' }] }, 'Europe/Paris');

  it('a mail gives its Graph id, its Message-ID and its Outlook link on one line between its marks and its body', () => {
    const rendered = sectionOf({ id: 'AAMk-m1', internetMessageId: '<contrat@example.com>', webLink: link });

    expect(rendered.split('\n\n').slice(2)).toEqual([
      'from jane@example.com · to valerie@example.com',
      `message_id \`AAMk-m1\` · internet_message_id \`<contrat@example.com>\` · web_link \`${link}\``,
      'Body.',
    ]);
  });

  it('a mail with a Message-ID and no Outlook link still gives its ids', () => {
    expect(sectionOf({ id: 'AAMk-m1', internetMessageId: '<contrat@example.com>', webLink: '' })).toContain(
      '\n\nmessage_id `AAMk-m1` · internet_message_id `<contrat@example.com>`\n\n'
    );
  });

  it('an id the source left empty is not written', () => {
    expect(sectionOf({ id: 'AAMk-m1', internetMessageId: '', webLink: link })).toContain(`\n\nmessage_id \`AAMk-m1\` · web_link \`${link}\`\n\n`);
  });

  // A post of a group inbox has no Message-ID, no Outlook link and no read state. Its Graph id is what
  // the rows of the change file name.
  it('a post of a group inbox gets its Graph id alone and no read state', () => {
    const post: MailMessage = { id: 'g|t|post-1', conversationId: 'g|t', subject: 'Kick-off', received: '2026-05-12T09:31:00Z', hasAttachments: false, to: [], isDeleted: false };

    expect(
      renderThread({ subject: 'Kick-off', parts: [{ message: post, body: 'Body.' }] }, 'Europe/Paris')
        .split('\n\n')
        .slice(2)
    ).toEqual(['message_id `g|t|post-1`', 'Body.']);
  });
});

// Reached directly rather than through `renderThread`, whose body trimming hides every difference
// this function makes to the lines it drops.
describe('finding where a message actually starts', () => {
  it('blank lines before the first words are dropped, so a section opens on the text', () => {
    expect(withoutMailHeaders('\n\nPlease review the budget.')).toBe('Please review the budget.');
  });

  it('a message that opens on its text keeps every line of it', () => {
    expect(withoutMailHeaders('Please review the budget.\nIt is attached.')).toBe('Please review the budget.\nIt is attached.');
  });

  it('a line of nothing but spaces counts as blank, since it is what a converter leaves behind', () => {
    expect(withoutMailHeaders('   \n\t\nPlease review the budget.')).toBe('Please review the budget.');
  });
});

describe('what a section does with the links a message carried', () => {
  // A third of one seven-day vault was Outlook's link wrapper: 98 links, 49,637 bytes of tracking
  // blob around 8,903 bytes of destination, and not one of them readable.
  it('a link Outlook wrapped is written as the address the sender sent', () => {
    const wrapped = 'https://apc01.safelinks.protection.outlook.com/?url=https%3A%2F%2Faka.ms%2FAAb9ysg&data=05%7C02&reserved=0';
    const rendered = renderThread({ subject: 'Contrat Contoso', parts: [{ message: message(), body: `See ${wrapped}` }] }, 'Europe/Paris');

    expect(rendered).toContain('See https://aka.ms/AAb9ysg');
    expect(rendered).not.toContain('safelinks');
  });
});

describe('listing who took part in a conversation', () => {
  // The headings name people the way a reader says them, so this list is the one place a thread
  // records how to write to any of them. One person under two addresses stays two entries: they are
  // two ways to reach the same person, and collapsing them loses one.
  it('a name is written with its address, the way mail itself writes one', () => {
    const parts = [{ message: message(), body: '' }];

    expect(participantsOf(parts)).toEqual(['Jane Doe <jane@example.com>', 'Valerie FAIRBANKS <valerie@example.com>']);
  });

  it('somebody the source named without an address is listed by name alone', () => {
    const parts = [{ message: message({ from: { name: 'Jane Doe', address: '' }, to: [] }), body: '' }];

    expect(participantsOf(parts)).toEqual(['Jane Doe']);
  });

  it('everyone who wrote or received is named once, in a stable order', () => {
    const parts = [
      { message: message(), body: '' },
      { message: message({ id: 'm2', from: { name: 'Valerie FAIRBANKS', address: 'v@example.com' }, to: [{ name: 'Jane Doe', address: 'j@example.com' }] }), body: '' },
    ];

    // One person under two addresses is two entries: two ways to reach them, and dropping either
    // loses a way. Sorted on the whole string, so the shorter address of a pair comes first.
    expect(participantsOf(parts)).toEqual([
      'Jane Doe <j@example.com>',
      'Jane Doe <jane@example.com>',
      'Valerie FAIRBANKS <v@example.com>',
      'Valerie FAIRBANKS <valerie@example.com>',
    ]);
  });

  // The length is pinned beside the contents: an array holding one `undefined` satisfies `toStrictEqual([])`
  // in Bun, so a sender that leaked through as nothing would read as nobody having been named.
  it('a conversation with nobody named lists nobody', () => {
    const named = participantsOf([{ message: message({ from: undefined, to: [] }), body: '' }]);

    expect(named).toStrictEqual([]);
    expect(named).toHaveLength(0);
  });

  it('the names are sorted, so the same people read the same way whatever order they wrote in', () => {
    const parts = [
      { message: message({ from: { name: 'Zoe Wang', address: 'z@example.com' }, to: [{ name: 'Adam Bell', address: 'a@example.com' }] }), body: '' },
      { message: message({ id: 'm2', from: { name: 'Marc Petit', address: 'm@example.com' }, to: [] }), body: '' },
    ];

    expect(participantsOf(parts)).toEqual(['Adam Bell <a@example.com>', 'Marc Petit <m@example.com>', 'Zoe Wang <z@example.com>']);
  });

  it('everyone copied is named among the people who took part', () => {
    const parts = [{ message: message({ to: [], cc: [{ name: 'Li Wei', address: 'li.wei@northwind.example' }] }), body: '' }];

    expect(participantsOf(parts)).toEqual(['Jane Doe <jane@example.com>', 'Li Wei <li.wei@northwind.example>']);
  });

  it('a message with no sender still counts the people it was written to', () => {
    const parts = [{ message: message({ from: undefined, to: [{ name: 'Jane Doe', address: 'j@example.com' }] }), body: '' }];
    const named = participantsOf(parts);

    expect(named).toEqual(['Jane Doe <j@example.com>']);
    expect(named).toHaveLength(1);
  });
});

// An invitation mail carries the block Teams writes into every invitation: a link to join, a meeting
// ID, a passcode, dial-in numbers and help, between two rules.
describe('the join block an invitation mail carries', () => {
  it('stands as one line naming where to join, and the words around it stay', () => {
    const join = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0';
    const rule = '\\_'.repeat(40);
    const body = [
      'Let us review the budget.',
      '',
      rule,
      '',
      '**Microsoft Teams** [Need help?](https://aka.ms/x)',
      '',
      `[Join the meeting now](${join})`,
      '',
      'Passcode: aB3cD4',
      '',
      rule,
    ].join('\n');
    const note = renderThread({ subject: 'Budget review', parts: [{ message: message(), body }] }, 'Europe/Paris');

    expect(note).toContain(`Let us review the budget.\n\nOnline meeting: ${join}`);
    expect(note).not.toContain('Passcode');
  });
});

// The library writes its own line where the quoted part of a body starts (`--mark-quoted true`); the
// note gives ask-marcel-office-sync's marker there instead, then the quoted part as the mail had it.
describe('keeping the quoted part of each message, below a marker', () => {
  const LIBRARY_LINE = '<!-- ask-marcel:quoted-part -->';
  const MARKER = '<!-- ask-marcel-office-sync:quoted-part -->';
  const HEADERS = ['**Subject:** RE: Budget', '**From:** Eva Xie <eva@example.com>', '**To:** Dana Farrow', '**Date:** 2026-05-12'].join('\n');
  const quoted = (...lines: ReadonlyArray<string>): string =>
    ['**From:** Dana Farrow <dana@example.com>', '**Sent:** 11 May 2026 17:02', '**To:** Eva Xie', '', ...lines].join('\n');

  it('a reply with answers written into the quoted text keeps the answers, after the marker line', () => {
    const body = [HEADERS, '', 'See my answers below.', '', LIBRARY_LINE, '', quoted('1. Can we cut the travel line? **Yes, by half.**')].join('\n');
    const rendered = renderThread({ subject: 'Budget', parts: [{ message: message({ from: undefined, to: [] }), body }] }, 'Europe/Paris');

    expect(rendered).toBe(
      [
        '# Budget',
        '',
        '## 2026-05-12 11:31 — Unknown sender',
        '',
        'See my answers below.',
        '',
        MARKER,
        '',
        '**From:** Dana Farrow <dana@example.com>',
        '**Sent:** 11 May 2026 17:02',
        '**To:** Eva Xie',
        '',
        '1. Can we cut the travel line? **Yes, by half.**',
      ].join('\n')
    );
  });

  // The header lines of the forwarded mail say who wrote it, so they stay: only the block the
  // converter opens the message with is dropped.
  it('a forward with no own text gives its heading, its facts, the marker line and the chain, and no line saying it had no body', () => {
    const body = [HEADERS, '', LIBRARY_LINE, '', quoted('Please find the budget.')].join('\n');
    const rendered = renderThread({ subject: 'FW: Budget', parts: [{ message: message(), body }] }, 'Europe/Paris');

    expect(rendered).toBe(
      [
        '# Budget',
        '',
        '## 2026-05-12 11:31 — Jane Doe to Valerie FAIRBANKS',
        '',
        'from jane@example.com · to valerie@example.com',
        '',
        MARKER,
        '',
        '**From:** Dana Farrow <dana@example.com>',
        '**Sent:** 11 May 2026 17:02',
        '**To:** Eva Xie',
        '',
        'Please find the budget.',
      ].join('\n')
    );
  });

  // A reader cuts one message by its `## ` heading, so no line of a quoted part may open like one.
  it('three messages whose quoted parts hold heading lines stay three sections, each quoted heading line marked as a quote', () => {
    const at = (id: string, day: string, own: string): { message: MailMessage; body: string } => ({
      message: message({ id, received: `2026-05-${day}T09:00:00Z` }),
      body: [own, '', LIBRARY_LINE, '', '# Agenda', '', '## Notes', 'Not a #heading.', '  # Indented.'].join('\n'),
    });
    const rendered = renderThread({ subject: 'Budget', parts: [at('m1', '12', 'One.'), at('m2', '13', 'Two.'), at('m3', '14', 'Three.')] }, 'Europe/Paris');

    expect(rendered.split('\n').filter((line) => line.startsWith('## '))).toHaveLength(3);
    expect(rendered).toContain(['Two.', '', MARKER, '', '> # Agenda', '', '> ## Notes', 'Not a #heading.', '  # Indented.'].join('\n'));
  });
});
