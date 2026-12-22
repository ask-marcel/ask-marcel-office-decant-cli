import { describe, expect, it } from 'bun:test';
import { inlinedPackages, noticeProblems, noticesOf } from './third-party-notices.ts';

// The bundle of a library holds the code of other packages, with a comment of Bun before each file.
// Their licences ask for their text to go with each copy.

const BUNDLE = [
  '// ../core/src/domain/result.ts',
  '// ../node_modules/diff/libesm/line.js',
  'var a = 1;',
  '// ../node_modules/diff/libesm/base.js',
  '// node_modules/@example/tool/index.js',
].join('\n');

describe('the packages inside a bundle', () => {
  it('are named by the comments of Bun, each one time, in the order of their names', () => {
    expect(inlinedPackages(BUNDLE)).toEqual(['@example/tool', 'diff']);
  });

  it('are found by the last folder of packages in a path, where Bun keeps each package apart', () => {
    expect(inlinedPackages('  // ../node_modules/.bun/diff@9.0.0/node_modules/diff/line.js')).toEqual(['diff']);
  });

  it('cannot be told of a bundle without comments, so it is refused rather than passed', () => {
    expect(() => inlinedPackages('var a=1;var b=2;')).toThrow('does not say');
  });

  it('are none in a bundle of our own files, and a text with the same words is not a comment', () => {
    expect(inlinedPackages('// ../core/src/a.ts\nconst path = "// node_modules/diff/a.js";')).toStrictEqual([]);
  });
});

describe('the notices file', () => {
  const notices = noticesOf([
    { name: '@example/tool', text: 'MIT License\n\nCopyright (c) somebody\n' },
    { name: 'diff', text: 'BSD 3-Clause License\n\nCopyright (c) somebody else\n' },
  ]);

  it('has the text of each package under its name', () => {
    expect(notices).toContain('\n## diff\n\nBSD 3-Clause License\n\nCopyright (c) somebody else\n');
  });

  it('passes the check when each package of the bundles is in it', () => {
    expect(noticeProblems(notices, ['@example/tool', 'diff'])).toStrictEqual([]);
  });

  it('fails the check when it is not there', () => {
    expect(noticeProblems(undefined, ['diff'])).toStrictEqual(['THIRD-PARTY-NOTICES is missing']);
  });

  it('fails the check when a package has no entry, or an entry with no licence text', () => {
    const empty = noticesOf([{ name: 'diff', text: '' }]);

    expect(noticeProblems(notices, ['diff', 'other'])).toStrictEqual(['THIRD-PARTY-NOTICES has no licence text of other']);
    expect(noticeProblems(empty, ['diff'])).toStrictEqual(['THIRD-PARTY-NOTICES has no licence text of diff']);
  });
});
