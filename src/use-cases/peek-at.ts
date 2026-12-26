import type { Files } from './ports/files.ts';

// A look at a note of which nothing goes into another text: whether it says something, or says the same.
export const peekAt = async (files: Pick<Files, 'readText' | 'peekText'>, path: string): ReturnType<Files['readText']> => (files.peekText ?? files.readText)(path);
