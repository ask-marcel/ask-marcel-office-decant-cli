// The child process `convert-in-child.ts` starts for each conversion: it reads the parameters of
// `convert-local-file-to-markdown` as JSON on its standard input, runs the command through the
// library, and writes the result as JSON on its standard output. A conversion that throws is written
// as a failed result, so the parent always reads a result from a child that ended on its own.
import { commands, createLocalFileReader } from '@ask-marcel/office-read';
import { formatError } from '../domain/utilities/format-error.ts';
import { utf8Bytes } from '../domain/utf8-bytes.ts';

const failed = (message: string): string => JSON.stringify({ ok: false, error: { type: 'api_error', message } });

// The library reads a text as UTF-8 alone. Every file that ask-marcel-office-sync converts is read here, from a
// library, a mail, an event or the disk, so this is the one place that turns another encoding into UTF-8. The file
// on the disk stays as it came.
const createUtf8Reader = (): ReturnType<typeof createLocalFileReader> => {
  const reader = createLocalFileReader();
  return {
    readBytes: async (path) => {
      const read = await reader.readBytes(path);
      return read.ok ? { ok: true, value: utf8Bytes(read.value, path) } : read;
    },
  };
};

export const answerConversion = async (input: string): Promise<string> => {
  try {
    const params: unknown = JSON.parse(input);
    const command = commands['convert-local-file-to-markdown'];
    if (command?.executeLocal === undefined) return failed('the library has no convert-local-file-to-markdown');
    return JSON.stringify(await command.executeLocal(createUtf8Reader(), params as Record<string, string>));
  } catch (error) {
    return failed(formatError(error));
  }
};

// Run only when started as the child, so a module that imports this file converts nothing.
if (import.meta.main) await Bun.write(Bun.stdout, await answerConversion(await Bun.stdin.text()));
