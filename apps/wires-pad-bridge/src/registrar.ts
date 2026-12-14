import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { launchPad, writePadInputFile, readPadResult, assertPadResultMatches, type PadAuthorization, type PadInput } from "./launch.js";

interface RegistrarSource {
  gate: { check(id: string): Promise<PadAuthorization> };
  getProposal(id: string): Promise<{
    id: string; contentHash: string; filaLibro: PadInput["fila"] | null; action: string;
  } | null>;
}

interface FiscalReceipt {
  proposalId: string;
  approvalId: string;
  contentHash: string;
  estado: string;
  respuesta: { estado: string } | null;
}

export async function registrarCompra(
  source: RegistrarSource,
  receipt: FiscalReceipt,
  options: { flowId: string; directory: string; dryRun?: boolean },
) {
  const { proposalId, contentHash, approvalId } = receipt;
  const proposal = await source.getProposal(proposalId);
  if (receipt.estado !== "RESPONDIDO" || receipt.respuesta?.estado !== "aceptado" ||
      !proposal?.filaLibro || proposal.id !== proposalId || proposal.action === "REJECT" ||
      proposal.contentHash !== contentHash) throw new Error("ERR_PAD_RECEIPT");
  const authorize = async () => {
    const verdict = await source.gate.check(proposalId);
    if (!verdict.allowed || !approvalId || verdict.approvalId !== approvalId) throw new Error("ERR_PAD_NOT_APPROVED");
    return verdict;
  };
  await authorize();
  const runId = randomUUID();
  const dir = path.resolve(options.directory, runId);
  await mkdir(options.directory, { recursive: true });
  await mkdir(dir, { mode: 0o700 });
  const resultFile = path.join(dir, "result.json");
  const inputFile = path.join(dir, "input.json");
  await writePadInputFile(inputFile, { proposalId, contentHash, runId, fila: proposal.filaLibro });
  const launch = await launchPad({ flowId: options.flowId, proposalId, resultFile, runId }, {
    authorization: await authorize(),
    ...(options.dryRun ? { dryRun: true, platform: "win32" as const } : {}),
  });
  return {
    ...launch, runId, inputFile, resultFile,
    async readResult() {
      const result = await readPadResult(resultFile, dir);
      assertPadResultMatches(result, { proposalId, contentHash, runId });
      await authorize();
      return result;
    },
  };
}
