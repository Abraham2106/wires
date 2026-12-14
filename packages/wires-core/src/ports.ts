import type { AuditEvent, AuditEventInput, ParsedInvoice } from "@wires/core";

/**
 * Puertos de salida del núcleo. Las reglas nunca hablan con la red ni con la
 * base: reciben estos puertos. Los adaptadores reales viven en apps/.
 */

export interface SignatureVerifierPort {
  verify(xml: string): Promise<{ valid: boolean; detail?: string }>;
}

export type HaciendaEstado = "aceptada" | "rechazada" | "no_encontrada" | "error";

export interface HaciendaStatusPort {
  consultStatus(clave: string): Promise<{ estado: HaciendaEstado; detalle?: string }>;
}

export interface TaxpayerLookupPort {
  lookupTaxpayer(
    cedula: string,
  ): Promise<{ nombre: string; activo: boolean } | null>;
}

export interface CabysLookupPort {
  lookup(codigo: string): Promise<{ descripcion: string; impuesto: number } | null>;
}

export interface DeadlinePort {
  deadlineFor(fechaEmision: Date): Date;
  businessDaysRemaining(deadline: Date, now: Date): number;
}

export interface DuplicateClavePort {
  exists(tenantId: string, clave: string): Promise<boolean>;
}

export interface ClockPort {
  now(): Date;
}

export interface LedgerSuggestionPort {
  suggestAccount(input: {
    emisorCedula: string;
    emisorNombre: string;
    cabysCodes: string[];
  }): Promise<{ cuenta: string; motivo: string } | null>;
}

export interface AuditSinkPort {
  append(draft: AuditEventInput & { creadoEn: string }): Promise<AuditEvent>;
}

export interface WiresPorts {
  readonly signatures: SignatureVerifierPort;
  readonly haciendaStatus: HaciendaStatusPort;
  readonly taxpayer: TaxpayerLookupPort;
  readonly cabys: CabysLookupPort;
  readonly deadline: DeadlinePort;
  readonly duplicates: DuplicateClavePort;
  readonly clock: ClockPort;
  readonly ledger: LedgerSuggestionPort;
  readonly audit: AuditSinkPort;
}

export type DocumentEstado =
  | "RECIBIDO"
  | "EN_REVISION"
  | "EXCEPCION"
  | "DUPLICADO"
  | "ARCHIVADO"
  | "APROBADO"
  | "EJECUTADO"
  | "ERROR";

export interface DocumentRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly clave: string | null;
  readonly tipo: string;
  readonly emisorId: string | null;
  readonly receptorId: string | null;
  readonly fechaEmision: string | null;
  readonly total: string | null;
  readonly moneda: string | null;
  readonly xmlSha256: string;
  readonly artifactRef: string;
  readonly fuente: "gmail" | "manual";
  readonly uipathQueueItemId: string | null;
  readonly deadlineAt: string | null;
  readonly estado: DocumentEstado;
  readonly invoice: ParsedInvoice | null;
  readonly reglas: readonly {
    readonly regla: string;
    readonly ok: boolean;
    readonly detalle: string;
  }[];
  readonly securityFlags: readonly string[];
  readonly createdAt: string;
}

export interface DocumentStorePort {
  saveDocument(document: DocumentRecord): Promise<void>;
  findByClave(tenantId: string, clave: string): Promise<DocumentRecord | null>;
  getDocument(documentId: string): Promise<DocumentRecord | null>;
  listPending(tenantId: string): Promise<DocumentRecord[]>;
  updateEstado(documentId: string, estado: DocumentEstado): Promise<void>;
}
