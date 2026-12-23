// A zone in the settings that this computer does not know: a word mistyped by hand, or a name of a newer
// system. `named` is the value as it stands in the file. A caller finds the line by its start, `warning: `.
export const renderUnknownZone = (named: string, used: string): string =>
  `warning: the time zone ${named} in .sync-settings.json is not one that this computer knows, so this run counts its days in ${used}. To set another one, run once with --timezone, for example --timezone Asia/Shanghai.`;
