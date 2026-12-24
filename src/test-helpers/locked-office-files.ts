import { gunzipSync } from 'node:zlib';

// Two files as Office writes them when a password closes them, with made-up bytes inside: the container of a
// locked .docx, .pptx or .xlsx, and a .doc that says in the head of its text that it is locked.
const unpacked = (packed: string): Uint8Array<ArrayBuffer> => new Uint8Array(gunzipSync(Buffer.from(packed, 'base64')));

export const LOCKED_OFFICE_FILE = unpacked(
  'H4sIAAAAAAACA7twXvDBwo1SDxnQgB0DM8O//5wMbEhijEDMBOMIQPgg/O////8w4f+jYEiBv0D8bxSPaMwEzcOjeOThIIZ8ICxhUGBwZcgD0kUMlQykADEGVkZYWcJIpB5mWGUCpoIZMhiMgbCEwYvBlIFUIMTABLafCVr3EKuPBUqDfJ0M9nUB0AWZwLDIY/AE4jQgixggB7WfmQT7QV6PxWp/KkMKQwBDIlAkG0imA/mEgBLUfhggNvzZoWxzIzMjBgoACxA6AGmb1LzkosqCksz8PIWK3Jy8YluljJKSAit9/eLkjNTcxGK93Mzkovzi/LQSveT8XP38tLTM5FR9IwMDM32EViU7GySeHRH25yampCqUFjCMAvIAAKpfZOkACgAA'
);

export const LOCKED_DOC = unpacked(
  'H4sIAAAAAAACA7twXvDBwo1SDxnQgB0DM8O//5wMbEhijEDMBOMIQPgg/O////8w4f+jYEiBv0D8bxSP4lE8InEQQz4QljAoMLgy5AHpIoZKBlKAGAMrI6wsYSRSDzMQN8DrlGCGDAZjICxh8GIwZSAVCDEwge1ngtY9xOpjgdLhQN8XMaQwuADpZIZShlyGVHA4EAukoPbDADF6QOHkwEA9QKr9yMDcyMyISs5gZBgFQw4AAI4S7X8ACgAA'
);
