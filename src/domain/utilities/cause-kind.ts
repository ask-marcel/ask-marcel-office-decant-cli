// What of a failure goes in a log line. A conversion fails with `<kind>: <message>`, and the message
// can hold the path of a file, so the name of a person (rule 27). The report keeps the whole reason.
export const causeKind = (reason: string): string => reason.split(':', 1).join('');
