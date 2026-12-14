import { randomUUID } from "node:crypto";
import { KeyedLock, sha256Hex, type AuditEventInput } from "@wires/core";

/** Seudónimo estable para correlacionar sin guardar PII en la bitácora. */
function pseudonym(value: string): string {
  return sha256Hex(value).slice(0, 16);
}
import {
  parseIncomingInvoice,
  scanSuspiciousContent,
  XmlIngestError,
} from "./xml/safe-parse.js";
import { evaluateAllRules } from "./rules/index.js";
import type { RuleResult } from "./rules/types.js";
import type {
  DocumentEstado,
  DocumentRecord,
  DocumentStorePort,
  WiresPorts,
} from "./ports.js";

export interface IngestRequest {
  readonly tenantId: string;
  readonly xml: string;
  readonly fuente?: "gmail" | "manual";
  readonly uipathQueueItemId?: string | null;
  readonly artifactRef?: string;
}

export interface IngestResult {
  readonly estado: DocumentEstado;
  readonly documentId: string | null;
  readonly clave: string | null;
  readonly reglas: RuleResult[];
  readonly securityFlags: string[];
  readonly motivo?: string;
  /** true = excepción de sistema; el robot puede reintentar la ingesta. */
  readonly reintentable?: boolean;
}

export interface IngestDeps {
  readonly store: DocumentStorePort;
  readonly ports: WiresPorts;
  readonly pymeCedula: string;
}

/**
 * Ingesta: barrera de seguridad, parseo puro, reglas R1..R8 y persistencia.
 * No envía nada a Hacienda ni lanza Power Automate: eso cuelga de la compuerta.
 *
 * La sección crítica se serializa por tenant+clave dentro del proceso; en
 * Postgres el índice único (tenant_id, clave) es la barrera entre procesos.
 */
export class IngestService {
  private readonly locks = new KeyedLock();

  constructor(private readonly deps: IngestDeps) {}

  async ingest(request: IngestRequest): Promise<IngestResult> {
    const securityFlags = scanSuspiciousContent(request.xml);

    let invoice;
    try {
      invoice = parseIncomingInvoice(request.xml);
    } catch (err: unknown) {
      const motivo = err instanceof XmlIngestError ? err.code : "ERR_XML_UNKNOWN";
      await this.audit({
        tenantId: request.tenantId,
        documentId: null,
        tipo: "DOCUMENT_RECEIVED",
        actorType: "SYSTEM",
        actorId: "ingest",
        payloadRedactado: { resultado: "ARCHIVADO", motivo, securityFlags },
        creadoEn: this.deps.ports.clock.now().toISOString(),
      });
      return {
        estado: "ARCHIVADO",
        documentId: null,
        clave: null,
        reglas: [],
        securityFlags,
        motivo,
      };
    }

    return this.locks.run(`${request.tenantId}:${invoice.clave}`, () =>
      this.processParsed(request, invoice, securityFlags),
    );
  }

  private async processParsed(
    request: IngestRequest,
    invoice: Awaited<ReturnType<typeof parseIncomingInvoice>>,
    securityFlags: string[],
  ): Promise<IngestResult> {
    const now = this.deps.ports.clock.now();
    const existing = await this.deps.store.findByClave(request.tenantId, invoice.clave);
    if (existing !== null) {
      await this.audit({
        tenantId: request.tenantId,
        documentId: existing.id,
        tipo: "EXCEPTION_RAISED",
        actorType: "RULE",
        actorId: "R4",
        payloadRedactado: {
          motivo: "clave duplicada",
          clavePseudonimo: pseudonym(invoice.clave),
        },
        creadoEn: now.toISOString(),
      });
      return {
        estado: "DUPLICADO",
        documentId: existing.id,
        clave: invoice.clave,
        reglas: [{ regla: "R4", ok: false, detalle: "clave ya registrada" }],
        securityFlags,
        motivo: "DUPLICATE_CLAVE",
      };
    }

    const reglas = await evaluateAllRules({
      tenantId: request.tenantId,
      pymeCedula: this.deps.pymeCedula,
      invoice,
      rawXml: request.xml,
      ports: this.deps.ports,
    });

    if (reglas.some((r) => r.sistema === true)) {
      // No se persiste: un reintento debe poder re-evaluar la misma clave.
      await this.audit({
        tenantId: request.tenantId,
        documentId: null,
        tipo: "DOCUMENT_RECEIVED",
        actorType: "SYSTEM",
        actorId: "ingest",
        payloadRedactado: {
          resultado: "ERROR_SISTEMA",
          clavePseudonimo: pseudonym(invoice.clave),
          reglas: reglas.filter((r) => r.sistema === true).map((r) => r.regla),
        },
        creadoEn: now.toISOString(),
      });
      return {
        estado: "ERROR",
        documentId: null,
        clave: invoice.clave,
        reglas,
        securityFlags,
        motivo: "SYSTEM_EXCEPTION",
        reintentable: true,
      };
    }

    const r3 = reglas.find((r) => r.regla === "R3");
    const r4 = reglas.find((r) => r.regla === "R4");
    const blocking = reglas.filter((r) => !r.ok && r.regla !== "R4" && r.regla !== "R3");

    let estado: DocumentEstado;
    if (r3 !== undefined && !r3.ok) {
      estado = "ARCHIVADO";
    } else if (r4 !== undefined && !r4.ok) {
      estado = "DUPLICADO";
    } else if (blocking.length > 0) {
      estado = "EXCEPCION";
    } else {
      estado = "EN_REVISION";
    }

    const documentId = randomUUID();
    const deadlineAt = this.deps.ports.deadline
      .deadlineFor(new Date(invoice.fechaEmision))
      .toISOString();

    const record: DocumentRecord = {
      id: documentId,
      tenantId: request.tenantId,
      clave: invoice.clave,
      tipo: invoice.tipoComprobante,
      emisorId: invoice.emisor.numeroIdentificacion,
      receptorId: invoice.receptor.numeroIdentificacion,
      fechaEmision: invoice.fechaEmision,
      total: invoice.resumen.totalComprobante,
      moneda: invoice.resumen.codigoMoneda,
      xmlSha256: invoice.xmlSha256,
      artifactRef: request.artifactRef ?? `sha256:${invoice.xmlSha256}`,
      fuente: request.fuente ?? "manual",
      uipathQueueItemId: request.uipathQueueItemId ?? null,
      deadlineAt,
      estado,
      invoice,
      reglas,
      securityFlags,
      createdAt: now.toISOString(),
    };
    await this.deps.store.saveDocument(record);

    await this.audit({
      tenantId: request.tenantId,
      documentId,
      tipo: "DOCUMENT_RECEIVED",
      actorType: "ROBOT",
      actorId: request.fuente === "gmail" ? "uipath-ingesta" : "manual",
      payloadRedactado: {
        clavePseudonimo: pseudonym(invoice.clave),
        emisorPseudonimo: pseudonym(invoice.emisor.numeroIdentificacion),
        moneda: invoice.resumen.codigoMoneda,
        estado,
        reglas: reglas.map((r) => ({ regla: r.regla, ok: r.ok })),
        securityFlags,
      },
      creadoEn: now.toISOString(),
    });

    if (estado === "EXCEPCION") {
      await this.audit({
        tenantId: request.tenantId,
        documentId,
        tipo: "EXCEPTION_RAISED",
        actorType: "RULE",
        actorId: blocking.map((r) => r.regla).join(",") || "R?",
        payloadRedactado: {
          reglas: blocking.map((r) => ({ regla: r.regla, detalle: r.detalle })),
        },
        creadoEn: now.toISOString(),
      });
    }

    return { estado, documentId, clave: invoice.clave, reglas, securityFlags };
  }

  private async audit(draft: AuditEventInput & { creadoEn: string }): Promise<void> {
    await this.deps.ports.audit.append(draft);
  }
}
