// Marks that turn the direction of a text, which make the rest of a line read as something else.
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const BREAKS = /[\p{Cc}\u2028\u2029]+/gu;

// A name that somebody else wrote, as text for one line: it can neither start a line of its own nor turn the line around.
export const oneLine = (name: string): string => name.replace(DIRECTION_MARKS, '').replace(BREAKS, ' ').trim();
