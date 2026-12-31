import { type EngineConnection, EngineStatus, ErrorResponse } from "@openagent/protocol";

/** Asks a running engine for its status. Throws when it is unreachable or refuses. */
export async function fetchStatus(
  connection: Pick<EngineConnection, "url" | "token">,
): Promise<EngineStatus> {
  const response = await fetch(new URL("/status", connection.url), {
    headers: { authorization: `Bearer ${connection.token}` },
    signal: AbortSignal.timeout(5_000),
  });
  const body: unknown = await response.json();
  if (!response.ok) {
    const parsed = ErrorResponse.safeParse(body);
    throw new Error(parsed.success ? parsed.data.error : `Engine answered ${response.status}`);
  }
  return EngineStatus.parse(body);
}
