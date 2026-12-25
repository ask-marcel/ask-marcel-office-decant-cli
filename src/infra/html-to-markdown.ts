import type { HtmlToMarkdown } from '../use-cases/saved-mail-text.ts';
import { textFrom } from './drive-reader-marcel.ts';
import type { ConvertBytes } from './drive-reader-marcel.ts';

// The converter tells the kinds apart by the name.
const HTML_NAME = 'mail.html';

// The HTML body of a mail, read by the converter of every other file, in a child process with a time limit.
export const createHtmlToMarkdown =
  (convertBytes: ConvertBytes): HtmlToMarkdown =>
  async (html) =>
    textFrom(await convertBytes(new TextEncoder().encode(html), HTML_NAME, {}), 'mail');
