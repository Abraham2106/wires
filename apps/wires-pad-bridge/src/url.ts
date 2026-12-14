/**
 * Lanzamiento de flujos de Power Automate Desktop (PAD) mediante el esquema
 * de URL registrado en Windows.
 *
 * El formato exacto de los argumentos se valida en Windows con Power Automate
 * Desktop: el esquema `ms-powerautomate:` lo resuelve el cliente instalado.
 * En la versión gratuita el flujo no puede dispararse desde la nube, así que
 * el lanzamiento siempre es local.
 */

export interface PadLaunchArgs {
  flowId: string;
  proposalId: string;
  resultFile: string;
  runId?: string;
}

const PAD_URL_PREFIX = "ms-powerautomate:/console/flow/run";

/**
 * Construye la URL `ms-powerautomate:` para ejecutar un flujo con sus
 * argumentos codificados como query string.
 *
 * @throws Error("ERR_PAD_ARG_REQUIRED") si algún argumento está vacío.
 */
/**
 * Rechaza rutas UNC y segmentos `..`: encodeURIComponent no neutraliza el
 * traversal, así que se valida antes de armar la URL.
 */
export function assertSafeResultFile(resultFile: string): void {
  const normalized = resultFile.replace(/\//g, "\\");
  if (normalized.startsWith("\\\\")) {
    throw new Error("ERR_PAD_ARG_INVALID: resultFile UNC");
  }
  if (normalized.split("\\").some((segment) => segment === "..")) {
    throw new Error("ERR_PAD_ARG_INVALID: resultFile traversal");
  }
}

export function buildPadUrl(args: PadLaunchArgs): string {
  const { flowId, proposalId, resultFile, runId } = args;
  assertSafeResultFile(resultFile);
  if (![flowId, proposalId, resultFile].every(v => v.trim())) throw new Error("ERR_PAD_ARG_REQUIRED");
  if (runId !== undefined && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(runId)) {
    throw new Error("ERR_PAD_ARG_INVALID: runId");
  }
  const query = new URLSearchParams({ workflowId: flowId });
  if (runId) query.set("runId", runId);
  query.set("inputArguments", JSON.stringify({ proposalId, resultFile, runId }));
  return PAD_URL_PREFIX + "?" + query.toString().replaceAll("+", "%20");
}

/**
 * Verifica que el lanzamiento sea posible en la plataforma actual.
 *
 * Power Automate Desktop solo existe para Windows, por lo que cualquier otra
 * plataforma debe rechazarse antes de intentar abrir la URL.
 *
 * @throws Error("ERR_PAD_WINDOWS_ONLY") en plataformas distintas de win32.
 */
export function assertPadLaunchAllowed(platform: NodeJS.Platform): void {
  if (platform !== "win32") {
    throw new Error("ERR_PAD_WINDOWS_ONLY");
  }
}
