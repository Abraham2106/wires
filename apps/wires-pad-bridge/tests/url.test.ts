import { describe, expect, it } from "vitest";
import type { PadLaunchArgs } from "../src/url.js";
import { assertPadLaunchAllowed, buildPadUrl } from "../src/url.js";

const BASE_ARGS: PadLaunchArgs = {
  flowId: "flow-123",
  proposalId: "propuesta-456",
  resultFile: "C:\\wires\\resultados\\propuesta-456.json",
};

describe("buildPadUrl", () => {
  it("construye una URL estable con el esquema y la ruta esperados", () => {
    expect(buildPadUrl(BASE_ARGS)).toBe(
      "ms-powerautomate:/console/flow/run?flowId=flow-123&proposalId=propuesta-456&resultFile=C%3A%5Cwires%5Cresultados%5Cpropuesta-456.json",
    );
  });

  it("codifica caracteres especiales en cada argumento", () => {
    const args: PadLaunchArgs = {
      flowId: "flujo 1&2",
      proposalId: "prop/3?x=1",
      resultFile: "C:\\Resultados\\propuesta #7 (final).json",
    };

    const url = buildPadUrl(args);
    // Los `&` de los valores no deben confundirse con separadores de query.
    expect(url.split("&")).toHaveLength(3);

    const parsed = new URL(url);
    expect(parsed.protocol).toBe("ms-powerautomate:");
    expect(parsed.pathname).toBe("/console/flow/run");
    expect(parsed.searchParams.get("flowId")).toBe(args.flowId);
    expect(parsed.searchParams.get("proposalId")).toBe(args.proposalId);
    expect(parsed.searchParams.get("resultFile")).toBe(args.resultFile);
  });

  it.each(["flowId", "proposalId", "resultFile"] as const)(
    "rechaza el argumento %s vacío",
    (field) => {
      expect(() => buildPadUrl({ ...BASE_ARGS, [field]: "" })).toThrow(
        "ERR_PAD_ARG_REQUIRED",
      );
    },
  );

  it("rechaza argumentos con solo espacios en blanco", () => {
    expect(() => buildPadUrl({ ...BASE_ARGS, resultFile: "   " })).toThrow(
      "ERR_PAD_ARG_REQUIRED",
    );
  });

  it("rechaza traversal y rutas UNC en resultFile", () => {
    expect(() =>
      buildPadUrl({
        ...BASE_ARGS,
        resultFile: "..\\..\\secreto.json",
      }),
    ).toThrow("ERR_PAD_ARG_INVALID");
    expect(() =>
      buildPadUrl({
        ...BASE_ARGS,
        resultFile: "\\\\servidor\\share\\x.json",
      }),
    ).toThrow("ERR_PAD_ARG_INVALID");
  });
});

describe("assertPadLaunchAllowed", () => {
  it("permite win32", () => {
    expect(() => assertPadLaunchAllowed("win32")).not.toThrow();
  });

  it.each(["linux", "darwin"] as const)("rechaza %s", (platform) => {
    expect(() => assertPadLaunchAllowed(platform)).toThrow("ERR_PAD_WINDOWS_ONLY");
  });
});
