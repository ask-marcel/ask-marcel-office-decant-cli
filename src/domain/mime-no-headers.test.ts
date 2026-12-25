import { describe, expect, it } from 'bun:test';
import { readMime } from './mime.ts';

const WORDS = ['Note: we meet at noon.', '', 'Bring the plan.', '', 'See you there.'];
const PDF = ['Content-Type: application/pdf; name="Plan.pdf"', '', 'ABC'];

const within = (boundary: string, ...parts: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> => [
  `Content-Type: multipart/mixed; boundary="${boundary}"`,
  '',
  ...parts.flatMap((part) => [`--${boundary}`, ...part]),
  `--${boundary}--`,
];

const NO_HEADERS = ['', ...WORDS];

describe.each([
  ['Windows', '\r\n'],
  ['Unix', '\n'],
])('a saved email with the line ends of %s', (_, end) => {
  const read = (...raw: ReadonlyArray<string>): ReturnType<typeof readMime> => readMime(raw.join(end));

  it.each([
    ['before a file', within('B', NO_HEADERS, PDF)],
    ['as the last part', within('B', PDF, NO_HEADERS)],
    ['in a part inside a part', within('B', within('IN', NO_HEADERS), PDF)],
  ])('keeps each paragraph of a text that starts with an empty line and no headers, %s', (_where, parts) => {
    const mail = read('Subject: Offsite', ...parts);

    expect(mail.text).toBe(['**Subject:** Offsite', '', ...WORDS].join('\n'));
    expect(mail.parts.map((part) => part.name)).toEqual(['Plan.pdf']);
  });

  it('is read by the headers of its parts also when an empty line too many comes before them', () => {
    const mail = read('Subject: Offsite', ...within('B', ['', 'content-type: text/html', '', '<p>Lunch</p>'], ['', ...PDF]));

    expect(mail.rich?.html).toBe('<p>Lunch</p>');
    expect(mail.parts).toEqual([{ name: 'Plan.pdf', contentType: 'application/pdf', bytes: new TextEncoder().encode('ABC') }]);
  });

  it('keeps each paragraph when it has no headers at all, also after an empty line', () => {
    const words = ['We meet at 12:30', '', 'Bring the plan'];

    expect(read(...words).text).toBe(words.join('\n'));
    expect(read('', ...words).text).toBe(words.join('\n'));
  });

  it('reads its headers also when an empty line comes before them', () => {
    expect(read('', 'Subject: Offsite', '', ...WORDS).text).toBe(['**Subject:** Offsite', '', ...WORDS].join('\n'));
  });

  it('begins such a text with its first word when it is kept as a file, after an empty text', () => {
    const [kept] = read('Subject: Offsite', ...within('B', ['Content-Type: text/plain', '', ' '], NO_HEADERS)).parts;

    expect(kept).toEqual({ name: 'part-2.txt', contentType: 'text/plain', bytes: new TextEncoder().encode(WORDS.join(end)) });
  });

  it('gives no text for an empty part, and none for a part of headers alone', () => {
    expect(read('Subject: Offsite', ...within('B', ['', ''], ['Content-Type: text/plain', '', ''], PDF))).toMatchObject({
      text: '**Subject:** Offsite',
      parts: [{ name: 'Plan.pdf' }],
    });
  });
});
