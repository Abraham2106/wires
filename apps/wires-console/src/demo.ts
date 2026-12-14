import { readFileSync } from "node:fs";
import { createOfflineRuntime, rebuildFiscalContent } from "@wires/wires-core";

/**
 * Demo de extremo a extremo offline: ingesta → reglas → propuesta → compuerta
 * → invalidación por edición → nueva aprobación → auditoría verificada.
 * No toca Hacienda, Gmail, UiPath ni Power Automate.
 */

const xml = readFileSync(
  new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url),
  "utf8",
);

function step(title: string): void {
  console.log(`\n=== ${title} ===`);
}

const runtime = createOfflineRuntime();

step("1. Ingesta y reglas");
const { ingest, document, proposal } = await runtime.ingestAndPropose(xml, "gmail");
console.log(`estado: ${ingest.estado}`);
for (const rule of ingest.reglas) {
  console.log(`  ${rule.ok ? "✓" : "✗"} ${rule.regla}: ${rule.detalle}`);
}
if (document === null || proposal === null || document.invoice === null) {
  throw new Error("la demo esperaba una propuesta");
}

step("2. Propuesta congelada");
console.log(`propuesta: ${proposal.id}`);
console.log(`acción: ${proposal.action}`);
console.log(`motivo: ${proposal.motivo}`);
console.log(`content_hash: ${proposal.contentHash}`);

step("3. Intentar ejecutar sin aprobación");
const denied = await runtime.gate.check(proposal.id);
console.log(JSON.stringify(denied));

step("4. Aprobación humana");
const approval = await runtime.gate.decide({
  proposalId: proposal.id,
  decision: "approved",
  actor: "ana-contadora",
  justificacion: "Revisé el comprobante y la cuenta propuesta",
});
console.log(`aprobación: ${approval.id} hash ${approval.contentHash}`);
const allowed = await runtime.gate.check(proposal.id);
console.log(JSON.stringify(allowed));

step("5. Editar después de aprobar: la aprobación vieja muere");
const fiscal = rebuildFiscalContent(
  document.invoice,
  "ACCEPT",
  "6-1-02",
  runtime.numeroConsecutivoReceptor,
  "La cuenta correcta es 6-1-02",
);
const edited = await runtime.gate.editProposal(proposal.id, {
  cuentaContable: "6-1-02",
  motivo: "La cuenta correcta es 6-1-02",
  ...fiscal,
});
const afterEdit = await runtime.gate.check(proposal.id);
console.log(`nueva versión: ${edited.version} hash ${edited.contentHash}`);
console.log(JSON.stringify(afterEdit));

step("6. Aprobar la versión nueva");
await runtime.gate.decide({
  proposalId: edited.id,
  decision: "approved",
  actor: "ana-contadora",
  justificacion: "Confirmo la cuenta corregida",
});
console.log(JSON.stringify(await runtime.gate.check(edited.id)));

step("7. Auditoría encadenada");
console.log(`eventos: ${runtime.auditEvents().length}`);
console.log(JSON.stringify(runtime.verifyAudit()));

step("Resultado");
console.log("La demo terminó: nada se ejecutó sin aprobación válida.");
