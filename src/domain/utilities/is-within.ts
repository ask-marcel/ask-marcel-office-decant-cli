// Whether the characters of `part` are all in `text`, in this order, with any others between them.
export const isWithin = (part: string, text: string): boolean => {
  let at = 0;
  for (const character of text) if (part.startsWith(character, at)) at += character.length;
  return at === part.length;
};
