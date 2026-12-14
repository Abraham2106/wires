import { parseIncomingInvoice } from "../src/xml/safe-parse.js";
import type { ParsedInvoice } from "@wires/core";

/** Atajo de pruebas: el parser público ya valida todo. */
export function parseIncomingXmlForTest(xml: string): ParsedInvoice {
  return parseIncomingInvoice(xml);
}
