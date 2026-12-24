// A picture that a page of a notebook shows and its note does not hold. The library puts the pictures
// of a page into its text, and leaves the address of each one it could not take. `unknown` is a library
// that leaves the address and does not say why.
export type LostPicture = {
  readonly reason: 'refused' | 'too-large' | 'not-a-picture' | 'unknown';
  // What Microsoft 365 answered, with `refused`: its kind and its words.
  readonly answer?: string;
  // The number of that answer, when it had one.
  readonly status?: number;
};

// The picture of a page still shown by the address of its bytes, which opens for no reader.
const LEFT_ADDRESS = /!\[[^\]]*\]\(https:\/\/graph\.microsoft\.com\/v1\.0\/\S+?\/onenote\/resources\/\S+?\/\$value/g;

export const picturesLeft = (markdown: string): ReadonlyArray<LostPicture> => [...markdown.matchAll(LEFT_ADDRESS)].map(() => ({ reason: 'unknown' as const }));

const counted = (count: number, one: string, more: string): ReadonlyArray<string> => (count === 0 ? [] : [`${String(count)} ${count === 1 ? one : more}`]);

const isAskedAgain = (picture: LostPicture): boolean => picture.reason === 'refused' || picture.reason === 'unknown';

// What the note says of the pictures it does not hold. It names no cause of a refusal, so a page asked
// for again and refused in another way reads the same.
export const lostPicturesNotice = (lost: ReadonlyArray<LostPicture>): string | undefined => {
  if (lost.length === 0) return undefined;
  const numberOf = (reason: LostPicture['reason']): number => lost.filter((picture) => picture.reason === reason).length;
  const why = [
    ...counted(lost.filter(isAskedAgain).length, 'could not be read', 'could not be read'),
    ...counted(numberOf('too-large'), 'is larger than 2 MB', 'are larger than 2 MB'),
    ...counted(numberOf('not-a-picture'), 'is of a kind that is not kept', 'are of a kind that is not kept'),
  ].join(', ');
  return `_Not all pictures of this page are in this note: ${why}. Open the page in OneNote to see them._`;
};

// `lasting` is a failure of refusals only that do not pass by themselves: no access, or no such picture.
export type PicturesFailure = { readonly reason: string; readonly known: boolean; readonly lasting: boolean };

const isLasting = (picture: LostPicture): boolean => picture.status === 403 || picture.status === 404;

// Why the page is worth asking for again. A picture that is too large or no picture stays so, and is no
// failure.
export const lostPicturesFailure = (lost: ReadonlyArray<LostPicture>): PicturesFailure | undefined => {
  const refused = lost.find((picture) => picture.reason === 'refused');
  const lasting = lost.filter(isAskedAgain).every(isLasting);
  if (refused !== undefined) return { reason: `the pictures could not be read: ${refused.answer ?? 'no reason given'}`, known: true, lasting };
  return lost.some(isAskedAgain) ? { reason: 'the pictures could not be read, for a reason that is not known', known: false, lasting } : undefined;
};
