// The licence texts of the packages whose code is inside the two bundled libraries of a release.
// Their licences (BSD, MIT, ISC) ask for the text to go with each copy, and a bundle holds none. What
// is really inside is read from the bundles: Bun writes a comment with the path before each file.
// The texts are in vendor/licenses/, one file a package, from the build that made the library.

export const NOTICES = 'THIRD-PARTY-NOTICES';

export type Notice = { readonly name: string; readonly text: string };

const INLINED = /^[ \t]*\/\/ (?:\S*\/)?node_modules\/((?:@[^/\s]+\/)?[^@./\s][^/\s]*)\//gm;

const FILE_COMMENT = /^[ \t]*\/\/ \S+\.[cm]?[jt]s$/m;

// A bundle with no such comment (a minified one) would pass as a bundle that holds nobody's code.
export const inlinedPackages = (bundle: string): ReadonlyArray<string> => {
  if (!FILE_COMMENT.test(bundle)) throw new Error('third-party-notices: the bundle does not say which files it holds');
  return Array.from(new Set(Array.from(bundle.matchAll(INLINED), ([, name]) => name ?? ''))).toSorted((a, b) => a.localeCompare(b, 'en'));
};

const HEAD = 'This package holds code of the packages below. Each licence text belongs to its package.\n';

export const noticesOf = (notices: ReadonlyArray<Notice>): string => [HEAD, ...notices.map(({ name, text }) => `## ${name}\n\n${text.trim()}\n`)].join('\n');

const entryOf = (notices: string, name: string): string => notices.split(`\n## ${name}\n`)[1]?.split('\n## ', 1)[0] ?? '';

export const noticeProblems = (notices: string | undefined, inlined: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (notices === undefined) return [`${NOTICES} is missing`];
  return inlined.filter((name) => !entryOf(notices, name).toLowerCase().includes('copyright')).map((name) => `${NOTICES} has no licence text of ${name}`);
};
