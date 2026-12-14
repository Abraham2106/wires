import { mkdtemp, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { importCases } from "../src/cases.js";

it("separa fixtures, duplicados y XML inválidos sin copiar nombres de origen", async () => {
  const from = await mkdtemp(join(tmpdir(), "wires-in-"));
  const to = await mkdtemp(join(tmpdir(), "wires-cases-"));
  const xml = await readFile(new URL("../../../evals/wires/synthetic/synthetic-valid-baseline.xml", import.meta.url), "utf8");
  await writeFile(join(from, "fixture.xml"), xml);
  await writeFile(join(from, "bad.xml"), "<!DOCTYPE bad>");
  const distinct = xml.replace(/<Clave>\d{50}/, "<Clave>" + "9".repeat(50));
  await writeFile(join(from, "one.xml"), distinct + "\n");
  await writeFile(join(from, "two.xml"), distinct + "\n\n");
  expect(await importCases(from, to)).toEqual({ valid: 1, imported: 1, duplicates: 1, invalid: 1, synthetic: 1 });
  expect((await readdir(to))[0]).toMatch(/^[a-f0-9]{64}\.xml$/);
  expect((await importCases(from, to)).imported).toBe(0);
});
