import { describe, expect, it } from 'bun:test';
import { readMime } from './mime.ts';

const lines = (...parts: ReadonlyArray<string>): string => parts.join('\r\n');

const multipart = (...parts: ReadonlyArray<ReadonlyArray<string>>): string =>
  lines('Subject: Offsite', 'Content-Type: multipart/mixed; boundary="B"', '', ...parts.flatMap((part) => ['--B', ...part]), '--B--');

const HEAD = '**Subject:** Offsite';
const TEXT = ['Content-Type: text/plain', '', 'the body'];
const PDF = ['Content-Type: application/pdf; name="Plan.pdf"', '', 'ABC'];

const namesIn = (raw: string): ReadonlyArray<string> => readMime(raw).parts.map((part) => part.name);

// The name of the one file of a message, whose part has these headers.
const nameFrom = (...headers: ReadonlyArray<string>): ReadonlyArray<string> => namesIn(multipart(TEXT, [...headers, '', 'ABC']));

describe('where a part of a saved email begins and ends', () => {
  it.each([
    ['bare', 'Part_12', 'Part_12'],
    ['quoted, with a space in it', '"Part 12"', 'Part 12'],
  ])('is told by the whole boundary, %s, and not by a line of the text that begins like it', (_, written, boundary) => {
    const text = ['Agenda', '--Part two', 'Lunch'];
    const raw = lines('Subject: Offsite', `Content-Type: multipart/mixed; boundary=${written}`, '', `--${boundary}`, 'Content-Type: text/plain', '', ...text, `--${boundary}--`);

    expect(readMime(raw).text).toBe(`${HEAD}\n\n${text.join('\n')}`);
  });

  it('is found also when a space follows the boundary on its line', () => {
    const raw = multipart(TEXT, PDF).replaceAll('--B\r\n', '--B \r\n');

    expect(readMime(raw)).toEqual({ text: `${HEAD}\n\nthe body`, parts: [{ name: 'Plan.pdf', contentType: 'application/pdf', bytes: new TextEncoder().encode('ABC') }] });
  });

  it('leaves no line end at the end of a file in a message with the line ends of a Unix client', () => {
    const [plan] = readMime(multipart(TEXT, PDF).replaceAll('\r\n', '\n')).parts;

    expect(plan?.bytes).toEqual(new TextEncoder().encode('ABC'));
  });
});

describe('the name of a file that a saved email carried', () => {
  it.each([
    ['holds a quote mark where a bare name has one', 'attachment; filename=Screen-27"-black.pdf', 'Screen-27"-black.pdf'],
    ['holds a quote mark where a bare piece of a name has one', 'attachment; filename*0=Screen-27"-; filename*1=black.pdf', 'Screen-27"-black.pdf'],
    ['is read when it names no charset', 'attachment; filename*=Caf%C3%A9.pdf', 'Café.pdf'],
  ])('%s', (_, disposition, name) => {
    expect(nameFrom('Content-Type: application/pdf', `Content-Disposition: ${disposition}`)).toEqual([name]);
  });

  it('is whole when it came in more than ten pieces', () => {
    const words = ['The ', 'long ', 'plan ', 'of ', 'the ', 'offsite ', 'in ', 'June ', 'with ', 'all ', 'costs', '.pdf'];
    const pieces = words.map((word, at) => `filename*${at}="${word}"`);

    expect(nameFrom('Content-Type: application/pdf', `Content-Disposition: attachment; ${pieces.join('; ')}`)).toEqual([words.join('')]);
  });

  it('has the ending of a web page when the message gives a web page with no name', () => {
    expect(nameFrom('Content-Type: text/html', 'Content-Disposition: attachment')).toEqual(['part-2.html']);
  });
});

describe('what a part of a saved email is', () => {
  it.each([['text/vcard'], ['text/x-vcard']])('a contact card is a file also when it is shown in the message, sent as %s', (kind) => {
    const read = readMime(multipart(TEXT, [`Content-Type: ${kind}`, 'Content-Disposition: inline', '', 'BEGIN:VCARD']));

    expect([read.text, read.parts.map((part) => part.contentType)]).toEqual([`${HEAD}\n\nthe body`, [kind]]);
  });

  it('a kind is read in any letters and with a space after it', () => {
    const [seats] = readMime(multipart(TEXT, ['Content-Type: Text/CSV ; name="Seats.csv"', '', 'a;b'])).parts;

    expect(seats).toMatchObject({ name: 'Seats.csv', contentType: 'text/csv' });
  });

  it('a text shown after a file is the text of a message that has no other, also when it is named attachment.txt', () => {
    const shown = ['Content-Type: text/plain', 'Content-Disposition: inline; filename=attachment.txt', '', 'the body'];
    const read = readMime(multipart(PDF, shown));

    expect([read.text, read.parts.map((part) => part.name)]).toEqual([`${HEAD}\n\nthe body`, ['Plan.pdf']]);
  });

  it('a message that is one file and nothing else gives the file, and no text of it', () => {
    const read = readMime(lines('Subject: Offsite', ...PDF));

    expect([read.text, read.parts.map((part) => part.name)]).toEqual([HEAD, ['Plan.pdf']]);
  });

  it('a file with no name and nothing in it is told as missing by its place in the message', () => {
    expect(readMime(multipart(TEXT, ['Content-Type: application/pdf', ''])).missing).toEqual([{ name: 'part-2.pdf', why: 'empty' }]);
  });
});
