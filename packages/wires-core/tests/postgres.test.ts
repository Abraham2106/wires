import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { expect, it } from "vitest";
import { createOfflineRuntime, PostgresApprovalStore, PostgresDocumentStore } from "../src/index.js";

const url = process.env["DATABASE_URL"];
it.skipIf(!url)("Postgres conserva reglas, propuesta y decisión entre instancias", async () => {
  const db = postgres(url!, { max: 1 });
  const tenantId = randomUUID();
  const rollback = new Error("rollback");
  try {
    await db.begin(async tx => {
      const schema = tx("test_" + tenantId.replaceAll("-", ""));
      await tx`create schema ${schema}`;
      await tx`set local search_path to ${schema}`;
      for (const file of ["001_init", "002_runtime"]) {
        const ddl = readFileSync(new URL("../migrations/" + file + ".sql", import.meta.url), "utf8");
        await tx.unsafe(ddl.replace(/^(BEGIN|COMMIT);/gm, "")).simple();
      }
      await tx`insert into wires_tenants(id,slug) values (${tenantId},${tenantId})`;
      const open = () => createOfflineRuntime({
        tenantId,
        documentStore: new PostgresDocumentStore(tx, tenantId),
        approvalStore: new PostgresApprovalStore(tx, tenantId),
        now: () => new Date("2026-12-14T12:00:00Z"),
      });
      const xml = readFileSync(new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url), "utf8");
      const { document, proposal } = await open().ingestAndPropose(xml);
      if (!document || !proposal) throw new Error("fixture");
      const next = open();
      expect(await next.getDocument(document.id)).toEqual(document);
      expect(await next.getProposal(proposal.id)).toEqual(proposal);
      expect(await next.listDocuments()).toHaveLength(1);
      expect(await new PostgresDocumentStore(tx, randomUUID()).getDocument(document.id)).toBeNull();
      expect(await new PostgresApprovalStore(tx, randomUUID()).getProposal(proposal.id)).toBeNull();
      expect((await next.ingestService.ingest({ xml, tenantId })).estado).toBe("DUPLICADO");
      await next.gate.decide({ proposalId: proposal.id, actor: "test", justificacion: "fixture", decision: "approved" });
      expect((await open().gate.check(proposal.id)).allowed).toBe(true);
      await next.gate.editProposal(proposal.id, { motivo: "Cambio de motivo" });
      expect((await open().gate.check(proposal.id)).allowed).toBe(false);
      await next.documentStore.updateEstado(document.id, "EJECUTADO");
      expect((await open().getDocument(document.id))?.estado).toBe("EJECUTADO");
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  } finally {
    await db.end();
  }
}, 30000);
