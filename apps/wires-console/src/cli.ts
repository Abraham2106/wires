import fs from "node:fs/promises";
import { createOfflineRuntime } from "@wires/wires-core";

const [command = "demo", ...args] = process.argv.slice(2);

if (command === "demo") {
  await import("./demo.js");
} else if (command === "serve") {
  await import("./server.js");
} else if (command === "ingest") {
  const file = args[0];
  if (file === undefined) {
    console.error("uso: wires ingest <archivo.xml>");
    process.exit(1);
  }
  const xml = await fs.readFile(file, "utf8");
  const runtime = createOfflineRuntime();
  const { ingest, document, proposal, draft } = await runtime.ingestAndPropose(
    xml,
    "manual",
  );
  console.log(
    JSON.stringify(
      {
        estado: ingest.estado,
        documentId: ingest.documentId,
        clave: ingest.clave,
        securityFlags: ingest.securityFlags,
        reglas: ingest.reglas,
        propuesta:
          proposal === null
            ? null
            : {
                id: proposal.id,
                action: proposal.action,
                cuentaContable: proposal.cuentaContable,
                contentHash: proposal.contentHash,
                mensajeReceptor: draft?.mensajeReceptorXml ?? null,
              },
        plazo: document?.deadlineAt ?? null,
      },
      null,
      2,
    ),
  );
} else {
  console.error(`comando desconocido: ${command}. Usá "demo", "serve" o "ingest".`);
  process.exit(1);
}
