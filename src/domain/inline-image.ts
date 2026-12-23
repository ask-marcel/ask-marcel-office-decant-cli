import { linkDestination } from './markdown-link.ts';
// A picture pasted into a mail travels as an attachment the body points at by a `cid:`, and the
// library renders that pointer as `[inline image: <label>]` rather than as bytes, so the body stays
// the size of its text. The label is the attachment's name when the library had a list to read it
// from, and otherwise the `alt` text or the content id cut at its `@`: three shapes, one picture.

// Turndown escapes the brackets on its way out of HTML, so both forms are matched. A label holds
// neither a bracket nor a backslash, which is what ends it.
const PLACEHOLDER = /\\?\[inline image: ([^\\\]]+)\\?\]/g;

// Enough of the marker to survive either escaping, so a message with no picture costs no listing.
const MARKER = '[inline image: ';

export const carriesInlineImage = (body: string): boolean => body.includes(MARKER);

// The pattern cannot match without its label, so the slice is that label and nothing else.
export const inlineImageLabels = (body: string): ReadonlyArray<string> => [...body.matchAll(PLACEHOLDER)].flatMap((found) => found.slice(1, 2));

export type InlineImage = { readonly name: string; readonly contentId: string };

export type InlineImagePair = { readonly label: string; readonly image: InlineImage };

// The three shapes the label can take, tried in the order the library falls back through them.
const answersTo = (image: InlineImage, label: string): boolean => label === image.name || label === image.contentId || label === image.contentId.split('@')[0];

const byIdentity = (labels: ReadonlyArray<string>, images: ReadonlyArray<InlineImage>): ReadonlyArray<InlineImagePair> =>
  labels.flatMap((label) => {
    const image = images.find((candidate) => answersTo(candidate, label));
    return image === undefined ? [] : [{ label, image }];
  });

// When one placeholder and one picture are left over, they are each other: nothing else is in the
// message for either to be. Two of either way and the guess stops, because a wrong pairing shows a
// reader the wrong picture, where an unmatched placeholder only leaves the text as it already was.
export const pairInlineImages = (labels: ReadonlyArray<string>, images: ReadonlyArray<InlineImage>): ReadonlyArray<InlineImagePair> => {
  const paired = byIdentity(labels, images);
  const [label, ...restLabels] = labels.filter((candidate) => !paired.some((pair) => pair.label === candidate));
  const [image, ...restImages] = images.filter((candidate) => !paired.some((pair) => pair.image === candidate));
  const alone = label !== undefined && image !== undefined && restLabels.length === 0 && restImages.length === 0;
  return alone ? [...paired, { label, image }] : paired;
};

// `name` is the picture's own name, for a label that is only a content id or an alternative text.
export type InlineImageLink = { readonly label: string; readonly path: string; readonly name?: string };

// A picture as the thread shows it. Exported because a picture no placeholder claimed is shown the
// same way, after the text rather than in it.
export const showPicture = (label: string, path: string): string => `![${label}](${linkDestination(path)})`;

const shown = (label: string, link: InlineImageLink): string => showPicture(label, link.path);

// The converter carries the emphasis the surrounding HTML had onto the placeholder, and a signature
// block is bold, so a picture arrives as `**\[inline image: logo.png\]**`. Emphasis around a lone
// picture means nothing, so it goes.
//
// Only when the markers wrap the placeholder and NOTHING else, which is why the pattern demands the
// same marker on both sides with the placeholder alone between them: a bold sentence that happens to
// contain a picture is somebody's emphasis, and eating its markers would unbold their words.
const WRAPPED_ALONE = /(\*\*|__|\*|_)(\\?\[inline image: [^\\\]]+\\?\])\1/g;

// What is left once every picture that could be shown has been. A placeholder still standing names
// a file nothing was placed for: a Teams notification carries its icons named by a machine id with
// no extension, so nothing could read them, and the marker says only that something unreadable was
// once there. Worse than noise, in fact: `\[…\]` is LaTeX display-math, so a renderer with maths
// support sets the id in italic serif as though it meant something. The run's report is where the
// record belongs, and it already holds one line per file.
//
// The whole line goes when the marker was all it held, or a table of icons leaves a ladder of empty
// cells behind it.
const ORPHANED_LINE = /^[ \t>|-]*(?:\\?\[inline image: [^\\\]]+\\?\][ \t|]*)+$\n?/gm;

// A signature logo usually links to the sender's site. Once its marker is gone the link has no text,
// and `[](https://…)` shows nothing at all, so the address stands in for the picture. A picture with
// no description, `![](…)`, is not a link and stays as it is.
const EMPTIED_LINK = /(?<!!)\[[ \t]*\]\(([^()\s]+)\)/g;

export const withoutPlaceholders = (body: string): string =>
  body.replace(ORPHANED_LINE, '').replace(PLACEHOLDER, '').replace(EMPTIED_LINK, '[$1]($1)').replace(WIDENED_GAP, '\n\n');

// Taking a marker out leaves the blank lines that surrounded it next to each other.
const WIDENED_GAP = /\n{3,}/g;

export const linkInlineImages = (body: string, links: ReadonlyArray<InlineImageLink>): string =>
  body.replace(WRAPPED_ALONE, '$2').replace(PLACEHOLDER, (placeholder, label: string) => {
    const link = links.find((candidate) => candidate.label === label);
    return link === undefined ? placeholder : shown(link.name ?? label, link);
  });
