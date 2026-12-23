import { isSameZone } from './zone-names.ts';
import { dayAfter, dayIn, isKnownZone } from './zoned-day.ts';

// A knowledge base that changes its zone keeps the notes it has: each stands under the day of the zone it
// was written in. A cut is a change of the zone, with the first day that is counted in the new one.
export type ZoneCut = { readonly zone: string; readonly from: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// Each zone of these that this system does not know under any name, one time.
export const unknownZones = (zones: ReadonlyArray<string>): ReadonlyArray<string> => [...new Set(zones)].filter((zone) => !isKnownZone(zone));

export const parseCuts = (raw: unknown): ReadonlyArray<ZoneCut> =>
  Array.isArray(raw)
    ? raw.flatMap((entry: unknown) =>
        isRecord(entry) && typeof entry['zone'] === 'string' && typeof entry['from'] === 'string' ? [{ zone: entry['zone'], from: entry['from'] }] : []
      )
    : [];

// The cuts of notes that a run counting in `zone` goes on with. `first` is the zone before any cut, and
// `days` are the days that have a note. The new zone starts after the last of them, so no note there is
// changes its day.
export const cutsFor = (cuts: ReadonlyArray<ZoneCut>, first: string, zone: string, days: ReadonlyArray<string>): ReadonlyArray<ZoneCut> => {
  if (isSameZone(cuts.at(-1)?.zone ?? first, zone)) return cuts;
  const last = days.reduce((latest, day) => (day > latest ? day : latest), '');
  return [...cuts, { zone, from: dayAfter(last) ?? '' }];
};

// The day a moment is filed under. A moment that the zone before the cut puts on an earlier day stays
// there. Any other is counted in the new zone, and never lands before the cut: a zone further west would
// put the first hours on a day whose note is not written again. So each moment has one day, in each
// direction, and always the same.
export const filedDay = (instantIso: string, first: string, cuts: ReadonlyArray<ZoneCut>): string =>
  cuts.reduce(
    (day, cut) => {
      if (day < cut.from) return day;
      const counted = dayIn(instantIso, cut.zone);
      return counted < cut.from ? cut.from : counted;
    },
    dayIn(instantIso, first)
  );
