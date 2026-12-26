import { expect, it } from 'bun:test';
import { contentCode, noteTextHash } from './note-texts.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

it('the hash of a text does not count its line ends, and the one of a file counts each byte', () => {
  expect(contentCode('a\r\nb')).toBe(noteTextHash('a\nb'));
  expect(contentCode(bytes('a\nb'))).toBe(noteTextHash('a\nb'));
  expect(contentCode(bytes('a\r\nb'))).not.toBe(noteTextHash('a\nb'));
  expect(contentCode(bytes('a\r\nb'))).toHaveLength(32);
});
