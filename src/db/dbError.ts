/**
 * Detects PostgreSQL connectivity/DNS outages (e.g., ENOTFOUND, ECONNREFUSED, ETIMEDOUT)
 * so AgriGuide can degrade honestly to the local verified knowledge corpus & seed scheme rules.
 */
export function isDbConnectivityError(error: unknown): boolean {
  const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
  const errText = [
    error instanceof Error ? error.message : String(error ?? ''),
    cause instanceof Error ? cause.message : '',
    cause && typeof cause === 'object' && 'code' in cause
      ? String((cause as { code?: unknown }).code)
      : '',
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '',
  ].join(' ');

  return /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|Failed query|connection timeout|Connection terminated/i.test(
    errText,
  );
}
