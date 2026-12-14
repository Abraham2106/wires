import { describe, expect, it } from "vitest";
import {
  canonicalJsonString,
  sha256CanonicalJson,
  sha256Hex,
} from "../src/hash.js";

describe("canonicalJsonString", () => {
  it("ordena claves sin importar el orden de inserción", () => {
    const a = { b: 2, a: 1, c: 3 };
    const b = { c: 3, a: 1, b: 2 };
    expect(canonicalJsonString(a)).toBe(canonicalJsonString(b));
    expect(canonicalJsonString(a)).toBe('{"a":1,"b":2,"c":3}');
  });

  it("canonicaliza objetos anidados", () => {
    const a = { outer: { z: 1, a: { y: true, x: null } }, first: "v" };
    const b = { first: "v", outer: { a: { x: null, y: true }, z: 1 } };
    expect(canonicalJsonString(a)).toBe(canonicalJsonString(b));
  });

  it("canonicaliza elementos de arrays pero preserva su orden", () => {
    const a = [{ b: 1, a: 2 }, 3, [{ d: 4, c: 5 }]];
    const b = [{ a: 2, b: 1 }, 3, [{ c: 5, d: 4 }]];
    expect(canonicalJsonString(a)).toBe(canonicalJsonString(b));
    expect(canonicalJsonString([1, 2])).not.toBe(canonicalJsonString([2, 1]));
  });
});

describe("sha256CanonicalJson", () => {
  it("es determinista e ignora el orden de las claves", () => {
    const h1 = sha256CanonicalJson({ b: [1, { d: 4, c: 3 }], a: "x" });
    const h2 = sha256CanonicalJson({ a: "x", b: [1, { c: 3, d: 4 }] });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("cambia si cambia un valor", () => {
    const base = { invoice: { total: 1000, currency: "CRC" } };
    expect(sha256CanonicalJson(base)).not.toBe(
      sha256CanonicalJson({ invoice: { total: 1001, currency: "CRC" } }),
    );
  });
});

describe("sha256Hex", () => {
  it("hashea strings UTF-8", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("hashea Uint8Array igual que su string equivalente", () => {
    const bytes = new TextEncoder().encode("abc");
    expect(sha256Hex(bytes)).toBe(sha256Hex("abc"));
  });
});
