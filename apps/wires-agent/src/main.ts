import { readFileSync } from "node:fs";
import { createOfflineRuntime } from "@wires/wires-core";
import { runAgent } from "../src/agent.js";
import { DeterministicMockModel } from "../src/model.js";
import { createRuntimeToolbox } from "../src/runtime-toolbox.js";

const xml = readFileSync(
  new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url),
  "utf8",
);

const runtime = createOfflineRuntime();
const { document } = await runtime.ingestAndPropose(xml, "gmail");
if (document === null) {
  throw new Error("no se pudo ingerir el fixture");
}

const model = new DeterministicMockModel();
const result = await runAgent(document.id, createRuntimeToolbox(runtime), model);
console.log(JSON.stringify(result, null, 2));
