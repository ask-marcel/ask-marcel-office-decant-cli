// The zones that got a new name: the old one, then the present one. They are one zone with one clock.
// Which of the two a system gives and knows is not the same everywhere: a Mac and Node.js have the old names
// here, Bun on Windows and Linux has the present ones. One knowledge base can be used on both, so a name that this
// system does not have is looked up under the other one, and the two are never a change of the zone.
const RENAMED: ReadonlyArray<readonly [string, string]> = [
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
];

const PRESENT = new Map(RENAMED);

const presentName = (zone: string): string => PRESENT.get(zone) ?? zone;

export const isSameZone = (left: string, right: string): boolean => presentName(left) === presentName(right);

// The name that `known` has for a zone, or nothing when it has none.
export const nameIn = (known: ReadonlySet<string>, zone: string): string | undefined => {
  if (known.has(zone)) return zone;
  return RENAMED.find((names) => names.includes(zone))?.find((name) => known.has(name));
};
