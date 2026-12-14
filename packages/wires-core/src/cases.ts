import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MAX_XML_BYTES, parseIncomingInvoice } from "./xml/safe-parse.js";

const root = fileURLToPath(new URL("../../../evals/wires/", import.meta.url));
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export async function importCases(source: string | undefined, directory = join(root, "cases")) {
  const synthetic = new Set<string>();
  const syntheticKeys = new Set<string>();
  const fixtures = join(root, "synthetic");
  for (const name of await readdir(fixtures)) {
    if (!name.endsWith(".xml")) continue;
    const bytes = await readFile(join(fixtures, name));
    synthetic.add(hash(bytes));
    try {
      syntheticKeys.add(parseIncomingInvoice(bytes.toString("utf8")).clave);
    } catch {
      continue;
    }
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error("ERR_CASE_DIRECTORY");
  const stats = { valid: 0, imported: 0, duplicates: 0, invalid: 0, synthetic: 0 };
  const keys = new Set<string>();
  for (const folder of source ? [directory, source] : [directory]) {
    for (const name of await readdir(folder)) {
      if (!/\.xml$/i.test(name)) continue;
      const path = join(folder, name);
      const info = await lstat(path);
      if (!info.isFile() || info.size > MAX_XML_BYTES) { stats.invalid++; continue; }
      const bytes = await readFile(path);
      const digest = hash(bytes);
      if (synthetic.has(digest) || /synthetic/i.test(name)) { stats.synthetic++; continue; }
      let clave: string;
      try {
        clave = parseIncomingInvoice(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).clave;
      } catch {
        stats.invalid++;
        continue;
      }
      if (syntheticKeys.has(clave)) { stats.synthetic++; continue; }
      if (keys.has(clave)) { stats.duplicates++; continue; }
      if (folder !== directory) {
        await writeFile(join(directory, digest + ".xml"), bytes, { flag: "wx", mode: 0o600 });
        stats.imported++;
      }
      keys.add(clave);
      stats.valid++;
    }
  }
  return stats;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await importCases(process.argv[2]);
    console.log(JSON.stringify(result));
    if (result.invalid || result.synthetic) process.exitCode = 1;
  } catch {
    console.error("ERR_CASE_IMPORT");
    process.exitCode = 1;
  }
}
