// A zone in the settings that this computer does not know: a word mistyped by hand, or a name of a newer
// system. `file` is the settings file that the run read, and `named` the value as it stands there. A caller finds the line by its start, `warning: `.
export const renderUnknownZone = (file: string, named: string, used: string): string =>
  `warning: the time zone ${named} in ${file} is not one that this computer knows, so this run counts its days in ${used}. To set another one, run once with --timezone, for example --timezone Asia/Shanghai.`;
