export type StepError = {
  readonly step: string;
  readonly cause: string;
  readonly message: string;
  // The HTTP status of a refusal by Microsoft, when it gave one.
  readonly status?: number;
};
