/** Thrown when the caller (HTTP request/queue timeout) aborted the export before it finished. */
export class ExportAbortedError extends Error {
  constructor() {
    super("export aborted");
    this.name = "ExportAbortedError";
  }
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ExportAbortedError();
}
