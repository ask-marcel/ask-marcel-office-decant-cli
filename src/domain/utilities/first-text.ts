// The first text that says something. Microsoft 365 can give a person with no name, or with an empty one: the mail
// address stands in its place, or the id when there is none, so that nobody goes from a list without a word.
export const firstText = (...texts: ReadonlyArray<string | undefined>): string => texts.find((text) => text !== undefined && text.trim() !== '') ?? '';
