/**
 * An error whose message is written for the person using the MCP client:
 * it says what went wrong and what to do about it.
 */
export class MixingStationError extends Error {
  override name = 'MixingStationError';

  /** @param status HTTP status of the Mixing Station answer that caused the error, if any. */
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export function unreachableError(baseUrl: string, port: number, detail?: string): MixingStationError {
  return new MixingStationError(
    `Mixing Station is not reachable at ${baseUrl}${detail ? ` (${detail})` : ''}. ` +
      `Open Mixing Station Desktop, enable the REST API in Global settings (port ${port}), and try again.`,
  );
}

export function notConnectedError(topState: string, state: string): MixingStationError {
  return new MixingStationError(
    `Mixing Station is not connected to a mixer (state: ${topState}/${state}). ` +
      'Connect to a console or start offline mode in Mixing Station, then try again.',
  );
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
