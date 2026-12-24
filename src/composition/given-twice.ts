// The flags that can be there more than once: each value joins the ones before it, or the flag takes `all`
// and nothing else. Any other flag holds one value, and the last one would win with no word.
const JOINING: ReadonlySet<string> = new Set([
  '--drive-id',
  '--only',
  '--skip',
  '--prune-skip',
  '--prune-keep-folder',
  '--sites',
  '--loop',
  '--teams',
  '--groups',
  '--todo-lists',
  '--notebooks',
  '--plans',
  '--chats',
]);

// The flags that name one source: what one of it is called, and the flag that takes every one.
const ONE_SOURCE: ReadonlyMap<string, readonly [string, string]> = new Map([
  ['--site-id', ['site', '--sites all']],
  ['--site-url', ['site', '--sites all']],
  ['--group-id', ['group inbox', '--groups all']],
  ['--todo-list', ['To Do list', '--todo-lists all']],
  ['--team', ['team', '--teams all']],
  ['--notebook', ['notebook', '--notebooks all']],
  ['--lists', ['site', '--lists all']],
  ['--plan', ['plan', '--plans all']],
  ['--chat', ['chat', '--chats all']],
]);

// Whether the flag with this value holds the one place there is for it. `--lists all` takes a whole kind.
export const holdsOnePlace = (flag: string, value: string): boolean => !JOINING.has(flag) && !(flag === '--lists' && value === 'all');

const refusalOf = (flag: string, copies: boolean): string => {
  const source = copies ? ONE_SOURCE.get(flag) : undefined;
  if (source === undefined) return `${flag} takes one value, and this command gives it more than once: give it one time`;
  const [one, all] = source;
  return `${flag} takes one ${one}, and this command gives it more than once: run ask-marcel-office-sync one time for each, or give ${all} to take every one`;
};

const ONE_SITE = 'give --site-id or --site-url, not both';

// Why a command line loses a value, or nothing when it loses none. `given` are its flags that hold one place. Only a
// command that `copies` sources is told how to take two of them: `get`, for one, takes no flag for every one.
export const givenTwice = (given: ReadonlyArray<string>, copies: boolean): string | undefined => {
  const twice = given.find((flag, index) => given.indexOf(flag) !== index);
  if (twice !== undefined) return refusalOf(twice, copies);
  if (!given.includes('--site-id') || !given.includes('--site-url')) return undefined;
  return copies ? `${ONE_SITE}: run ask-marcel-office-sync one time for each site, or give --sites all to take every one` : ONE_SITE;
};
