// The two PDF renders ask-marcel-office-sync asks for, of a deck attached to a mail and to a group post, moved to
// `@ask-marcel/office-write` in version 3.0: Graph converts the file after a short upload to the
// OneDrive of the user, which the read package does not do. They run on the graph of the write
// package, whatever graph the reader passes, and no other write command reaches ask-marcel-office-sync.
import type { MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { withWholeAnswers } from '../infra/whole-answers.ts';

type Registry = Readonly<Partial<Record<string, MarcelCommand>>>;

const PDF_RENDERS = ['convert-mail-attachment-to-pdf', 'convert-group-post-attachment-to-pdf'];

const onGraph = (command: MarcelCommand, graph: unknown): MarcelCommand => ({ execute: async (_graph, params) => command.execute(withWholeAnswers(graph), params) });

export const withPdfRenders = (registry: Registry, write: Registry, writeGraph: unknown): Registry => {
  const renders = PDF_RENDERS.flatMap((name) => {
    const command = write[name];
    return command === undefined ? [] : [[name, onGraph(command, writeGraph)]];
  });
  return { ...registry, ...Object.fromEntries(renders) };
};
