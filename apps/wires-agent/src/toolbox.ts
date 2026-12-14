export interface AgentInvoiceView {
  readonly documentId: string;
  readonly estado: string;
  readonly clave: string | null;
  readonly emisor: { nombre: string; numeroIdentificacion: string } | null;
  readonly receptor: { nombre: string; numeroIdentificacion: string } | null;
  readonly fechaEmision: string | null;
  readonly resumen: {
    totalVentaNeta: string;
    totalImpuesto: string;
    totalComprobante: string;
    codigoMoneda: "CRC" | "USD";
  } | null;
  readonly lineas: ReadonlyArray<{ codigoCabys: string | null; montoTotal: string }>;
  readonly reglas: ReadonlyArray<{ regla: string; ok: boolean; detalle: string }>;
  readonly deadlineAt: string | null;
}

export interface CreateProposalInput {
  readonly documentId: string;
  readonly action: "ACCEPT" | "PARTIAL" | "REJECT";
  readonly cuentaContable: string;
  readonly motivo: string;
  readonly explicacion: string;
}

export interface AgentToolbox {
  invoiceGet(documentId: string): Promise<AgentInvoiceView>;
  suggestAccount(documentId: string): Promise<{ cuenta: string; motivo: string } | null>;
  cabysLookup(codigo: string): Promise<{ descripcion: string; impuesto: number } | null>;
  deadlineCheck(documentId: string): Promise<{ deadlineAt: string; diasHabilesRestantes: number }>;
  createProposal(input: CreateProposalInput): Promise<{ proposalId: string; contentHash: string }>;
  explainException(documentId: string, explicacion: string): Promise<void>;
}
