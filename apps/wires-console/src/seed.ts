import { readFileSync } from "node:fs";
import { createOfflineRuntime, type OfflineRuntime } from "@wires/wires-core";

const SEED_FIXTURES = [
  "synthetic-valid-baseline.xml",
  "synthetic-total-mismatch.xml",
  "synthetic-injected-instructions.xml",
] as const;

function readFixture(name: string): string | null {
  try {
    return readFileSync(
      new URL(`../../../evals/wires/synthetic/${name}`, import.meta.url),
      "utf8",
    );
  } catch {
    return null;
  }
}

/** Runtime de la consola de demo: 3 facturas sintéticas, ninguna real. */
export async function createSeededRuntime(): Promise<OfflineRuntime> {
  const runtime = createOfflineRuntime();
  for (const name of SEED_FIXTURES) {
    const xml = readFixture(name);
    if (xml !== null) {
      await runtime.ingestAndPropose(xml, "gmail");
    }
  }
  return runtime;
}
