import { describe, expect, it } from 'bun:test';
import { readMime } from './mime.ts';
import { byteString } from './mime-text.ts';

const lines = (...parts: ReadonlyArray<string>): string => parts.join('\r\n');

// A message divided into parts, which is how anything carrying a file is written.
const multipart = (...parts: ReadonlyArray<ReadonlyArray<string>>): string =>
  lines('Subject: Carried', 'Content-Type: multipart/mixed; boundary="B"', '', ...parts.flatMap((part) => ['--B', ...part]), '--B--');

const TEXT = ['Content-Type: text/plain', '', 'the body'];

const FILE = ['Content-Type: application/pdf; name="x.pdf"', 'Content-Transfer-Encoding: base64', '', 'QUJD'];

const CARRIED = { name: 'x.pdf', contentType: 'application/pdf', bytes: new Uint8Array([65, 66, 67]) };

describe('reading a saved email', () => {
  // An Outlook message as a client writes one: a folded recipient list, a subject in a script ASCII
  // cannot hold, the text quoted-printable, and the attachment base64.
  const read = readMime(
    lines(
      'From: Mei Lin <mei@example.com>',
      'To: Valerie Fairbanks <valerie@example.com>,',
      '\tAlex Zhao <alex@example.com>',
      'Subject: =?utf-8?B?5Zue5aSN?= Teams Intv',
      'Date: Mon, 24 Aug 2026 07:22:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="BOUND"',
      '',
      '--BOUND',
      'Content-Type: text/plain; charset="utf-8"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Bonjour Valerie=2C',
      '',
      'voici le contrat en pi=C3=A8ce jointe.',
      '--BOUND',
      'Content-Type: application/vnd; name="Contrat.docx"',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="Contrat.docx"',
      '',
      'QUJD',
      '--BOUND--'
    )
  );

  it('is the message and its files, and nothing of the envelope they travelled in', () => {
    expect(read.text).toBe(
      [
        '**Subject:** 回复 Teams Intv',
        '**From:** Mei Lin <mei@example.com>',
        '**To:** Valerie Fairbanks <valerie@example.com>, Alex Zhao <alex@example.com>',
        '**Date:** Mon, 24 Aug 2026 07:22:00 +0000',
        '',
        'Bonjour Valerie,',
        '',
        'voici le contrat en pièce jointe.',
      ].join('\n')
    );
  });

  it('hands back the file it carried as the bytes it was, not as the base64 it travelled as', () => {
    expect(read.parts).toEqual([{ name: 'Contrat.docx', contentType: 'application/vnd', bytes: new Uint8Array([65, 66, 67]) }]);
  });
});

describe('the shapes a saved email comes in', () => {
  it('a message of nothing but text carries no files and still reads', () => {
    const read = readMime(lines('From: Mei Lin <mei@example.com>', 'Subject: No files', 'Content-Type: text/plain', '', 'Just a line.'));

    expect(read.text).toBe('**Subject:** No files\n**From:** Mei Lin <mei@example.com>\n\nJust a line.');
    expect(read.parts).toStrictEqual([]);
  });

  it('a message written in HTML alone is read as the HTML it is, rather than as nothing', () => {
    expect(readMime(lines('Subject: Rich', 'Content-Type: text/html', '', '<p>Hello</p>')).text).toBe('**Subject:** Rich\n\n<p>Hello</p>');
  });

  it('the plain part is preferred when a message carries both, being the one worth reading', () => {
    const both = lines(
      'Subject: Both',
      'Content-Type: multipart/alternative; boundary="B"',
      '',
      '--B',
      ...TEXT,
      '--B',
      'Content-Type: text/html',
      '',
      '<p>the rich one</p>',
      '--B--'
    );

    expect(readMime(both).text).toBe('**Subject:** Both\n\nthe body');
  });

  it('everyone named on a message is named on the record, and nobody who was not', () => {
    const copied = lines('Subject: Copied', 'From: a@example.com', 'To: b@example.com', 'Cc: c@example.com', 'Content-Type: text/plain', '', 'body');

    expect(readMime(copied).text).toBe('**Subject:** Copied\n**From:** a@example.com\n**To:** b@example.com\n**Cc:** c@example.com\n\nbody');
  });

  it('a header the message left empty is left out rather than written blank', () => {
    expect(readMime(lines('Subject:', 'From: a@example.com', 'Content-Type: text/plain', '', 'body')).text).toBe('**From:** a@example.com\n\nbody');
  });

  it('a message with no headers at all is read as the body it is', () => {
    expect(readMime('just text, no headers').text).toBe('just text, no headers');
  });

  it('a message whose lines end the way a Unix client writes them is read the same', () => {
    const unix = ['Subject: Unix', 'Content-Type: multipart/mixed; boundary="B"', '', '--B', 'Content-Type: text/plain', '', 'the body', '--B--'].join('\n');

    expect(readMime(unix).text).toBe('**Subject:** Unix\n\nthe body');
  });
});

describe('the files a saved email carried', () => {
  it('are taken out of the parts they were divided into', () => {
    const read = readMime(multipart(TEXT, FILE));

    expect(read.text).toBe('**Subject:** Carried\n\nthe body');
    expect(read.parts).toEqual([CARRIED]);
  });

  it('are taken out of a part nested inside a part of its own as well', () => {
    const read = readMime(multipart(['Content-Type: multipart/related; boundary="IN"', '', '--IN', ...TEXT, '--IN', ...FILE, '--IN--']));

    expect(read.text).toBe('**Subject:** Carried\n\nthe body');
    expect(read.parts).toEqual([CARRIED]);
  });

  it('keep the name the message gave them, whether it named them on the disposition or the type', () => {
    const onDisposition = multipart(['Content-Type: application/pdf', 'Content-Transfer-Encoding: base64', 'Content-Disposition: attachment; filename=contrat.pdf', '', 'QUJD']);
    const onType = multipart(['Content-Type: application/pdf; name=devis.pdf', 'Content-Transfer-Encoding: base64', '', 'QUJD']);

    expect(readMime(onDisposition).parts.map((part) => part.name)).toEqual(['contrat.pdf']);
    expect(readMime(onType).parts.map((part) => part.name)).toEqual(['devis.pdf']);
  });

  it('get their name back when it was encoded for a 7-bit header', () => {
    const encoded = multipart([
      'Content-Type: application/pdf',
      'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="=?utf-8?B?5ZCI5ZCMLnBkZg==?="',
      '',
      'QUJD',
    ]);

    expect(readMime(encoded).parts.map((part) => part.name)).toEqual(['合同.pdf']);
  });

  it('land under a name of their kind when the message named them not at all', () => {
    const unnamed = (kind: string): string => multipart([`Content-Type: ${kind}`, 'Content-Transfer-Encoding: base64', '', 'QUJD']);

    expect(readMime(unnamed('application/pdf')).parts.map((part) => part.name)).toEqual(['part-1.pdf']);
    expect(readMime(unnamed('image/png')).parts.map((part) => part.name)).toEqual(['part-1.png']);
    expect(readMime(unnamed('image/jpeg')).parts.map((part) => part.name)).toEqual(['part-1.jpg']);
    expect(readMime(unnamed('image/gif')).parts.map((part) => part.name)).toEqual(['part-1.gif']);
    expect(readMime(unnamed('application/octet-stream')).parts.map((part) => part.name)).toEqual(['part-1.bin']);
  });

  it('are divided on a boundary carrying the punctuation a real one carries', () => {
    const boundary = '----=_NextPart_000_0012_01DC.6A2B+1';
    const real = lines('Subject: Real', `Content-Type: multipart/mixed; boundary="${boundary}"`, '', `--${boundary}`, ...TEXT, `--${boundary}`, ...FILE, `--${boundary}--`);
    const read = readMime(real);

    expect(read.text).toBe('**Subject:** Real\n\nthe body');
    expect(read.parts).toEqual([CARRIED]);
  });

  it('are divided on a boundary written bare, with spaces around it, all the same', () => {
    const bare = lines('Subject: Bare', 'Content-Type: multipart/mixed; boundary = B1', '', '--B1', ...TEXT, '--B1--');

    expect(readMime(bare).text).toBe('**Subject:** Bare\n\nthe body');
  });

  it('cost only themselves when their base64 is broken', () => {
    const read = readMime(multipart(TEXT, ['Content-Type: application/pdf; name="x.pdf"', 'Content-Transfer-Encoding: base64', '', '!!!not base64!!!']));

    expect(read.text).toBe('**Subject:** Carried\n\nthe body');
    expect(read.parts).toStrictEqual([]);
  });

  it('are not written at all when a part is a name and no bytes', () => {
    expect(readMime(multipart(['Content-Type: application/pdf; name="x.pdf"', 'Content-Transfer-Encoding: base64', '', ''])).parts).toStrictEqual([]);
  });

  it('leave an empty stretch between two boundaries to be passed over', () => {
    expect(readMime(multipart([''], TEXT)).text).toBe('**Subject:** Carried\n\nthe body');
  });
});

describe('a saved email in a charset of its own', () => {
  const carrying = (charset: string, encoding: string, body: string): string =>
    lines(
      'Subject: Accents',
      'Content-Type: multipart/mixed; boundary="B"',
      '',
      '--B',
      `Content-Type: text/plain; charset="${charset}"`,
      `Content-Transfer-Encoding: ${encoding}`,
      '',
      body,
      '--B--'
    );

  it('is read in the charset its text names, whatever the encoding it travelled in', () => {
    expect(readMime(carrying('iso-8859-1', '8bit', 'Caf\u00e9 \u00e9t\u00e9')).text).toBe('**Subject:** Accents\n\nCafé été');
    expect(readMime(carrying('iso-8859-1', 'quoted-printable', 'Caf=E9 =E9t=E9')).text).toBe('**Subject:** Accents\n\nCafé été');
    expect(readMime(byteString(new TextEncoder().encode(carrying('utf-8', '8bit', 'Café été')))).text).toBe('**Subject:** Accents\n\nCafé été');
  });

  it('names a file by an 8-bit name the way it reads', () => {
    const raw = byteString(new TextEncoder().encode(multipart(['Content-Type: application/pdf; name="Pièce.pdf"', 'Content-Transfer-Encoding: base64', '', 'JVBERg=='])));

    expect(readMime(raw).parts).toStrictEqual([{ name: 'Pièce.pdf', contentType: 'application/pdf', bytes: new TextEncoder().encode('%PDF') }]);
  });
});

// The shapes a mail client writes a message in, each read the same.
describe('the parts of a saved email, however a client writes them', () => {
  const SJIS = '\u0092\u00a9\u008a\u00e7';
  const textOf = (contentType: string, body = SJIS): string => readMime(lines('Subject: S', `Content-Type: ${contentType}`, '', body)).text;

  it('a charset is read quoted or bare, with spaces around its sign, before a parameter or after a space', () => {
    const types = ['text/plain; charset=shift_jis', 'text/plain; charset = "Shift_JIS"', 'text/plain;charset=shift_jis; format=flowed', 'text/plain ; charset=shift_jis'];

    expect(types.map((type) => textOf(type))).toStrictEqual(types.map(() => '**Subject:** S\n\n朝顔'));
  });

  it('a part divided on a boundary that is quoted with a space in it, or bare and long, is divided right', () => {
    const quoted = lines('Subject: Q', 'Content-Type: multipart/mixed; boundary="a b"', '', '--a b', ...TEXT, '--a b', ...FILE, '--a b--');
    const bare = lines('Subject: Q', 'Content-Type: multipart/mixed; boundary=Part_12', '', '--Part_12', ...TEXT, '--Part_12', ...FILE, '--Part_12--');

    expect(readMime(quoted).parts).toStrictEqual([CARRIED]);
    expect(readMime(bare).parts).toStrictEqual([CARRIED]);
    expect(readMime(bare).text).toBe('**Subject:** Q\n\nthe body');
  });

  it('a file named in quotes with a space keeps its whole name, on the disposition or on the type', () => {
    const named = (...headers: ReadonlyArray<string>): ReadonlyArray<string> =>
      readMime(multipart([...headers, 'Content-Transfer-Encoding: base64', '', 'QUJD'])).parts.map((part) => part.name);

    expect(named('Content-Type: application/pdf', 'Content-Disposition: attachment; filename="Contrat final.pdf"')).toStrictEqual(['Contrat final.pdf']);
    expect(named('Content-Type: application/pdf; name = "Contrat final.pdf"')).toStrictEqual(['Contrat final.pdf']);
  });

  it('leaves out the text before the first boundary and after the last, and takes the text of a part after a file', () => {
    const wrapped = lines('Subject: W', 'Content-Type: multipart/mixed; boundary="B"', '', 'This is a message in MIME format.', '--B', ...FILE, '--B', ...TEXT, '--B--', 'the end');

    expect(readMime(wrapped).text).toBe('**Subject:** W\n\nthe body');
  });

  it('takes a line of the text that looks like a header for the text it is', () => {
    expect(readMime(lines('Subject: H', 'Content-Type: text/plain', '', 'Cc: nobody@example.com')).text).toBe('**Subject:** H\n\nCc: nobody@example.com');
  });

  it('reads a message divided into parts with the line ends a Unix client writes', () => {
    const unix = multipart(TEXT, FILE).replace(/\r\n/g, '\n');

    expect(readMime(unix).parts).toStrictEqual([CARRIED]);
    expect(readMime(unix).text).toBe('**Subject:** Carried\n\nthe body');
  });

  // The line end before a boundary belongs to the boundary, so a file sent as it is ends where it ends.
  it('hands back a file sent 8-bit as the bytes it was, without the line end before the next boundary', () => {
    const sent = multipart(['Content-Type: application/pdf; name="x.pdf"', 'Content-Transfer-Encoding: 8bit', '', 'ABC']);

    expect(readMime(sent).parts).toStrictEqual([CARRIED]);
  });

  // A soft break ends a quoted-printable line that goes on, and the last line of a part can end in one.
  it('reads a quoted-printable text whose last line ends in a soft break as the text it was', () => {
    const soft = multipart(['Content-Type: text/plain', 'Content-Transfer-Encoding: quoted-printable', '', 'the bo=', 'dy=']);

    expect(readMime(soft).text).toBe('**Subject:** Carried\n\nthe body');
  });

  it('reads a part of headers and no body as a part, not its headers as the text', () => {
    expect(readMime(multipart(['Content-Type: text/plain', ''], TEXT)).text).toBe('**Subject:** Carried');
  });

  it('reads an encoding named in capitals as the one it names', () => {
    const shouted = multipart(['Content-Type: application/pdf; name="x.pdf"', 'Content-Transfer-Encoding: BASE64', '', 'QUJD']);

    expect(readMime(shouted).parts).toStrictEqual([CARRIED]);
  });
});

describe('a text file that a saved email carried', () => {
  const INVITE = ['Content-Type: text/calendar', '', 'BEGIN:VCALENDAR'];
  const partOf = (...headers: ReadonlyArray<string>): ReturnType<typeof readMime> => readMime(multipart(TEXT, [...headers, '', 'a;b']));

  it.each([
    ['text/csv; name="Seats.csv"', 'attachment; filename="Seats.csv"', 'Seats.csv', 'text/csv'],
    ['text/plain', 'ATTACHMENT', 'part-2.txt', 'text/plain'],
    ['text/html', 'inline; filename="Agenda.html"', 'Agenda.html', 'text/html'],
    ['text/plain; name="notes.txt"', 'inline', 'notes.txt', 'text/plain'],
    ['text/calendar; method=REQUEST', 'inline', 'part-2.ics', 'text/calendar'],
    ['text/css', 'inline', 'part-2.css', 'text/css'],
  ])('is one of its files, sent as %s and %s', (type, disposition, name, contentType) => {
    const read = partOf(`Content-Type: ${type}`, `Content-Disposition: ${disposition}`);

    expect(read).toEqual({ text: '**Subject:** Carried\n\nthe body', parts: [{ name, contentType, bytes: new TextEncoder().encode('a;b') }] });
  });

  it('is not taken for the text when it comes first', () => {
    const file = ['Content-Type: text/plain', 'Content-Disposition: attachment; filename="a.txt"', '', 'the file'];

    expect(readMime(multipart(file, TEXT)).text).toBe('**Subject:** Carried\n\nthe body');
  });

  it('is not what a text of the message is, inline and with no name, or when the message is that text alone', () => {
    expect(readMime(multipart(['Content-Type: text/plain', 'Content-Disposition: inline', '', 'the body'])).parts).toStrictEqual([]);
    expect(readMime(lines('Subject: a', 'Content-Disposition: attachment; filename="a.txt"', '', 'words')).text).toBe('**Subject:** a\n\nwords');
  });

  it('is the text when it is shown in a message with no other, and is not a file then', () => {
    const shown = ['Content-Type: text/plain; name="body.txt"', 'Content-Disposition: inline; filename="body.txt"', '', 'the body'];

    expect(readMime(multipart(shown, FILE))).toEqual({ text: '**Subject:** Carried\n\nthe body', parts: [CARRIED] });
    expect(readMime(multipart(shown, TEXT)).parts.map((part) => part.name)).toStrictEqual(['body.txt']);
  });

  it('gets the name that is written in a charset, on the disposition or on the type', () => {
    const names = ["text/csv\r\nContent-Disposition: inline; filename*=UTF-8''Caf%C3%A9%20a%3Db.csv; size=3", "text/plain; name*=iso-8859-1'fr'Caf%E9.txt"];

    names.push(
      'application/pdf\r\nContent-Disposition: attachment; filename*1*=%C3%A9; filename*0*=UTF-8\'\'Caf; filename*2=" 100%.pdf"',
      'application/pdf; name*0="long "; name*1="name.pdf"',
      "text/csv; name*0*=gb18030''%BB%E1; name*1*='a'=41.csv"
    );

    expect(names.map((type) => partOf(`Content-Type: ${type}`).parts[0]?.name)).toStrictEqual(['Café a=b.csv', 'Café.txt', 'Café 100%.pdf', 'long name.pdf', "会'a'=41.csv"]);
  });

  it('comes out of a part inside a part, and beside a message in two forms', () => {
    const both = ['Content-Type: multipart/alternative; boundary="IN"', '', '--IN', ...TEXT, '--IN', 'Content-Type: text/html', '', '<p>rich</p>', '--IN', ...INVITE, '--IN--'];
    const read = readMime(multipart(['Content-Type: multipart/related; boundary="OUT"', '', '--OUT', ...both, '--OUT', ...FILE, '--OUT--'], ['Content-Type: text/csv', '', 'a;b']));

    expect(read.text).toBe('**Subject:** Carried\n\nthe body');
    expect(read.parts.map((part) => part.name)).toStrictEqual(['part-3.ics', 'x.pdf', 'part-2.csv']);
  });

  it('is written in UTF-8 when it names another charset, and as it came when it names none', () => {
    const csv = (charset: string): ReadonlyArray<string> => [`Content-Type: text/csv; name="a.csv"${charset}`, 'Content-Transfer-Encoding: base64', '', 'Q2Fm6Q=='];

    expect(readMime(multipart(TEXT, csv('; charset="ISO-8859-1"'))).parts[0]?.bytes).toEqual(new TextEncoder().encode('Café'));
    expect(readMime(multipart(TEXT, ['Content-Type: application/pdf; charset=iso-8859-1', 'Content-Transfer-Encoding: base64', '', 'Q2Fm6Q=='])).parts[0]?.bytes).toHaveLength(4);
    expect(readMime(multipart(TEXT, csv(''))).parts[0]?.bytes).toEqual(new Uint8Array([67, 97, 102, 0xe9]));
    expect(readMime(multipart(TEXT, csv('; charset=UTF-8'))).parts[0]?.bytes).toEqual(new Uint8Array([67, 97, 102, 0xe9]));
  });
});

describe('more than one text, and more than one file of a name, in a saved email', () => {
  it('the text after a file stays in the words of the message, in its order', () => {
    const read = readMime(multipart(TEXT, FILE, ['Content-Type: text/plain', '', 'after', 'the file']));

    expect(read).toEqual({ text: '**Subject:** Carried\n\nthe body\n\nafter\nthe file', parts: [CARRIED] });
  });

  it('texts in HTML are one page, with a plain one between them as a paragraph', () => {
    const html = (text: string): ReadonlyArray<string> => ['Content-Type: text/html', '', text];
    const read = readMime(multipart(html('<p>one</p>'), FILE, ['Content-Type: text/plain', '', 'a < b & c > d', 'two'], html('<p>three</p>')));

    expect(read.rich?.html).toBe('<p>one</p>\n\n<p>a &lt; b &amp; c &gt; d<br>two</p>\n\n<p>three</p>');
    expect(read.parts).toEqual([CARRIED]);
  });

  it('a text after an empty one is kept as a file', () => {
    expect(readMime(multipart(['Content-Type: text/plain', '', ' '], TEXT)).parts.map((part) => part.name)).toStrictEqual(['part-2.txt']);
  });

  it('the HTML form is the message when its plain form is empty, alone or beside a file', () => {
    const both = [
      'Content-Type: multipart/alternative; boundary="IN"',
      '',
      '--IN',
      'Content-Type: text/plain',
      '',
      ' ',
      '--IN',
      'Content-Type: text/html',
      '',
      '<p>words</p>',
      '--IN--',
    ];

    expect(readMime(lines('Subject: S', ...both)).rich).toEqual({ head: '**Subject:** S', html: '<p>words</p>' });
    expect(readMime(multipart(both, FILE))).toMatchObject({ rich: { html: '<p>words</p>' }, parts: [CARRIED] });
  });

  it('what a page of the message uses is kept beside it, and is no words of it', () => {
    const related = [
      'Content-Type: multipart/related; boundary="IN"',
      '',
      '--IN',
      ...TEXT,
      '--IN',
      'Content-Type: text/css',
      '',
      'p{}',
      '--IN',
      'Content-Type: text/plain',
      '',
      'more',
      '--IN--',
    ];

    expect(readMime(multipart(related))).toMatchObject({ text: '**Subject:** Carried\n\nthe body', parts: [{ name: 'part-2.css' }, { name: 'part-3.txt' }] });
  });

  it('two files of one name are both kept, also when only the case of a letter differs', () => {
    const upper = ['Content-Type: application/pdf; name="X.pdf"', '', 'other'];

    expect(readMime(multipart(TEXT, FILE, upper, FILE)).parts.map((part) => part.name)).toStrictEqual(['x.pdf', 'X-2.pdf', 'x-3.pdf']);
  });

  it('a mail inside it is a mail, also with no name', () => {
    expect(readMime(multipart(TEXT, ['Content-Type: message/rfc822', '', 'Subject: Inner', '', 'Hi'])).parts[0]?.name).toBe('part-2.eml');
  });
});
