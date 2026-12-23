import { describe, expect, it } from 'bun:test';
import { cutsFor } from './zone-cuts.ts';
import { isSameZone, nameIn } from './zone-names.ts';
import { dayIn, isKnownZone, timeIn } from './zoned-day.ts';

// What Node.js 26 lists and Bun does not, with what Bun lists in its place.
const OLD_AND_PRESENT = [
  ['Africa/Asmera', 'Africa/Asmara'],
  ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
  ['America/Catamarca', 'America/Argentina/Catamarca'],
  ['America/Coral_Harbour', 'America/Atikokan'],
  ['America/Cordoba', 'America/Argentina/Cordoba'],
  ['America/Godthab', 'America/Nuuk'],
  ['America/Indianapolis', 'America/Indiana/Indianapolis'],
  ['America/Jujuy', 'America/Argentina/Jujuy'],
  ['America/Louisville', 'America/Kentucky/Louisville'],
  ['America/Mendoza', 'America/Argentina/Mendoza'],
  ['Asia/Calcutta', 'Asia/Kolkata'],
  ['Asia/Katmandu', 'Asia/Kathmandu'],
  ['Asia/Rangoon', 'Asia/Yangon'],
  ['Asia/Saigon', 'Asia/Ho_Chi_Minh'],
  ['Atlantic/Faeroe', 'Atlantic/Faroe'],
  ['Europe/Kiev', 'Europe/Kyiv'],
  ['Pacific/Enderbury', 'Pacific/Kanton'],
  ['Pacific/Ponape', 'Pacific/Pohnpei'],
  ['Pacific/Truk', 'Pacific/Chuuk'],
] as const;

const MOMENTS = ['2026-01-15T18:40:00Z', '2026-07-15T03:20:00Z', '2026-12-23T20:00:00Z'];

describe('a zone with two names', () => {
  it.each(OLD_AND_PRESENT)('%s and %s are accepted, and count the same day and time', (old, present) => {
    expect([isKnownZone(old), isKnownZone(present)]).toEqual([true, true]);
    expect(MOMENTS.map((at) => timeIn(at, old))).toEqual(MOMENTS.map((at) => timeIn(at, present)));
    expect(MOMENTS.map((at) => dayIn(at, old))).toEqual(MOMENTS.map((at) => dayIn(at, present)));
  });

  it.each(OLD_AND_PRESENT)('%s and %s are found on a system that has only one of them', (old, present) => {
    expect([nameIn(new Set(['UTC', old]), present), nameIn(new Set(['UTC', old]), old)]).toEqual([old, old]);
    expect([nameIn(new Set(['UTC', present]), old), nameIn(new Set(['UTC', present]), present)]).toEqual([present, present]);
  });

  it('counts the day of India under both names, not the day of UTC', () => {
    expect(['Asia/Calcutta', 'Asia/Kolkata'].map((zone) => dayIn('2026-12-23T20:00:00Z', zone))).toEqual(['2026-12-24', '2026-12-24']);
  });

  it('is no change of the zone, in both directions, and two zones are', () => {
    expect(isSameZone('Asia/Calcutta', 'Asia/Kolkata')).toBe(true);
    expect(isSameZone('Asia/Kolkata', 'Asia/Calcutta')).toBe(true);
    expect(isSameZone('Asia/Kolkata', 'Asia/Colombo')).toBe(false);
    expect(cutsFor([], 'Asia/Calcutta', 'Asia/Kolkata', ['2026-12-22'])).toStrictEqual([]);
  });

  it('a name that no system has is still found nowhere', () => {
    expect(nameIn(new Set(['UTC', 'Asia/Kolkata']), 'Nowhere/Land')).toBeUndefined();
    expect(nameIn(new Set(['UTC']), 'Asia/Calcutta')).toBeUndefined();
  });
});
