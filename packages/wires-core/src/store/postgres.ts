import postgres, { type Sql } from "postgres";
import type { ApprovalStore } from "@wires/approval-gate";
import { ApprovalSchema, ProposalSchema, ParsedInvoiceSchema, type Approval, type Proposal } from "@wires/core";
import type { DocumentEstado, DocumentRecord, DocumentStorePort } from "../ports.js";
import { createOfflineRuntime, type OfflineRuntimeOptions } from "../offline-runtime.js";

function dbState(state: DocumentEstado) {
  if (state === "EJECUTADO") return "REGISTRADO";
  if (state === "ERROR") return "EXCEPCION";
  return state;
}

export class PostgresDocumentStore implements DocumentStorePort {
  constructor(private sql: Sql | postgres.TransactionSql, private tenant: string) {}

  async saveDocument(d: DocumentRecord) {
    if (d.tenantId !== this.tenant) throw new Error("ERR_TENANT");
    const insert = async (tx: postgres.TransactionSql) => {
      await tx`insert into wires_documents
        (id,tenant_id,clave,tipo,emisor_id,receptor_id,fecha_emision,total_minor,moneda,
        xml_sha256,artifact_ref,fuente,uipath_queue_item_id,deadline_at,estado,creado_en,
        invoice_json,security_flags,runtime_error)
        values (${d.id},${this.tenant},${d.clave},${d.tipo},${d.emisorId},${d.receptorId},
        ${d.fechaEmision},${d.total},${d.moneda},${d.xmlSha256},${d.artifactRef},${d.fuente},
        ${d.uipathQueueItemId},${d.deadlineAt},${dbState(d.estado)},${d.createdAt},
        ${JSON.stringify(d.invoice)}::text::jsonb,${JSON.stringify(d.securityFlags)}::text::jsonb,${d.estado === "ERROR"})`;
      for (const r of d.reglas) {
        await tx`insert into wires_rule_results(document_id,regla,ok,detalle)
          values (${d.id},${r.regla},${r.ok},${r.detalle})`;
      }
    };
    if ("savepoint" in this.sql) await this.sql.savepoint(insert);
    else await this.sql.begin(insert);
  }

  private async select(where: postgres.PendingQuery<postgres.Row[]>) {
    const sql = this.sql;
    const rows = await sql`select d.*,
      coalesce((select json_agg(json_build_object('regla',regla,'ok',ok,'detalle',detalle) order by regla)
        from wires_rule_results where document_id=d.id),'[]') as reglas
      from wires_documents d where tenant_id=${this.tenant} and ${where}
      order by deadline_at nulls last,id`;
    return rows.map((r): DocumentRecord => {
      const invoice = r.invoice_json ? ParsedInvoiceSchema.parse(r.invoice_json) : null;
      return {
        id:r.id, tenantId:r.tenant_id, clave:r.clave, tipo:r.tipo, emisorId:r.emisor_id,
        receptorId:r.receptor_id, fechaEmision:invoice?.fechaEmision ?? r.fecha_emision.toISOString(),
        total:invoice?.resumen.totalComprobante ?? String(r.total_minor), moneda:r.moneda,
        xmlSha256:r.xml_sha256, artifactRef:r.artifact_ref, fuente:r.fuente,
        uipathQueueItemId:r.uipath_queue_item_id, deadlineAt:r.deadline_at?.toISOString() ?? null,
        estado:r.runtime_error ? "ERROR" : r.estado === "REGISTRADO" ? "EJECUTADO" : r.estado,
        invoice, reglas:r.reglas, securityFlags:r.security_flags, createdAt:r.creado_en.toISOString(),
      };
    });
  }

  async findByClave(tenant: string, clave: string) {
    if (tenant !== this.tenant) return null;
    return (await this.select(this.sql`clave=${clave}`))[0] ?? null;
  }
  async getDocument(id: string) {
    return (await this.select(this.sql`id=${id}`))[0] ?? null;
  }
  async listPending(tenant: string) {
    if (tenant !== this.tenant) return [];
    return this.select(this.sql`estado in ('EN_REVISION','EXCEPCION') and not runtime_error`);
  }
  async updateEstado(id: string, estado: DocumentEstado) {
    const rows = await this.sql`update wires_documents set estado=${dbState(estado)},
      runtime_error=${estado === "ERROR"} where id=${id} and tenant_id=${this.tenant}`;
    if (!rows.count) throw new Error("ERR_DOCUMENT_NOT_FOUND");
  }
}

export class PostgresApprovalStore implements ApprovalStore {
  constructor(private sql: Sql | postgres.TransactionSql, private tenant: string) {}

  async saveProposal(p: Proposal) {
    ProposalSchema.parse(p);
    const rows = await this.sql`insert into wires_proposals
      (id,document_id,version,accion,cuenta_contable,motivo,mensaje_receptor_xml,
       fila_libro_json,explicacion_agente,modelo_usado,content_hash,creado_en)
      select ${p.id},d.id,${p.version},${p.action},${p.cuentaContable},${p.motivo},
       ${p.mensajeReceptorXml},${JSON.stringify(p.filaLibro)}::text::jsonb,${p.explicacionAgente},
       ${p.modeloUsado},${p.contentHash},${p.creadoEn}
      from wires_documents d where d.id=${p.documentId} and tenant_id=${this.tenant}`;
    if (!rows.count) throw new Error("ERR_DOCUMENT_NOT_FOUND");
  }

  private async proposal(byDocument: boolean, id: string) {
    const sql = this.sql;
    const [r] = await sql`select p.* from wires_proposals p join wires_documents d on d.id=p.document_id
      where d.tenant_id=${this.tenant} and ${byDocument ? sql`d.id=${id}` : sql`p.id=${id}`}
      order by p.version desc limit 1`;
    if (!r) return null;
    return ProposalSchema.parse({
      id:r.id, documentId:r.document_id, version:r.version, action:r.accion,
      cuentaContable:r.cuenta_contable, motivo:r.motivo, mensajeReceptorXml:r.mensaje_receptor_xml,
      filaLibro:r.fila_libro_json, explicacionAgente:r.explicacion_agente, modeloUsado:r.modelo_usado,
      contentHash:r.content_hash, creadoEn:r.creado_en.toISOString(),
    });
  }
  getProposal(id: string) { return this.proposal(false, id); }
  latestProposalForDocument(id: string) { return this.proposal(true, id); }

  async saveApproval(a: Approval) {
    ApprovalSchema.parse(a);
    const rows = await this.sql`insert into wires_approvals
      (id,proposal_id,content_hash,decision,actor,justificacion,decidido_en,valida)
      select ${a.id},p.id,p.content_hash,${a.decision},${a.actor},${a.justificacion},${a.decididoEn},${a.valida}
      from wires_proposals p join wires_documents d on d.id=p.document_id
      where p.id=${a.proposalId} and d.tenant_id=${this.tenant} and p.content_hash=${a.contentHash}
      and not exists (select 1 from wires_proposals newer where newer.document_id=d.id and newer.version>p.version)`;
    if (!rows.count) throw new Error("ERR_STALE_PROPOSAL");
  }
  async listApprovals(id: string) {
    const rows = await this.sql`select a.* from wires_approvals a join wires_proposals p on p.id=a.proposal_id
      join wires_documents d on d.id=p.document_id
      where a.proposal_id=${id} and d.tenant_id=${this.tenant} order by a.decision_order`;
    return rows.map(r => ApprovalSchema.parse({
      id:r.id, proposalId:r.proposal_id, contentHash:r.content_hash, decision:r.decision,
      actor:r.actor, justificacion:r.justificacion, decididoEn:r.decidido_en.toISOString(), valida:r.valida,
    }));
  }
  async latestApproval(id: string) { return (await this.listApprovals(id)).at(-1) ?? null; }
  async invalidateApprovals(id: string) {
    const rows = await this.sql`update wires_approvals a set valida=false
      from wires_proposals p join wires_documents d on d.id=p.document_id
      where a.proposal_id=p.id and p.id=${id} and d.tenant_id=${this.tenant} and a.valida`;
    return rows.count;
  }
}

export function createPostgresRuntime(url: string, options: OfflineRuntimeOptions & { tenantId: string }) {
  const sql = postgres(url);
  return {
    ...createOfflineRuntime({
      ...options,
      documentStore: new PostgresDocumentStore(sql, options.tenantId),
      approvalStore: new PostgresApprovalStore(sql, options.tenantId),
    }),
    close: () => sql.end(),
  };
}

