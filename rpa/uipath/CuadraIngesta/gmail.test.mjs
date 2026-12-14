import { it, expect, vi } from "vitest";
import { gmailRobot } from "./gmail.mjs";

it("distingue adjuntos homónimos y verifica los bytes al reprocesar sin propagar OAuth", async () => {
  let xml = "<x/>";
  const transport = vi.fn(async (url, init) => {
    if (url.includes("127.0.0.1")) {
      expect(init.headers.Authorization).toBeUndefined();
      expect(JSON.parse(init.body)).toEqual({ xml, fuente: "gmail", uipathQueueItemId: "Q1" });
      return Response.json({ estado: "DUPLICADO", documentId: "d", reglas: [{ regla: "R4", ok: false }] });
    }
    if (url.endsWith("/modify")) return Response.json({});
    if (url.includes("attachments/")) return Response.json({ data: Buffer.from(xml).toString("base64url") });
    if (url.includes("format=full")) return Response.json({ payload: { parts: ["1", "2"].map(partId => ({
      partId, filename: "a.xml", body: { size: 4, attachmentId: "A" + partId },
    })) } });
    return Response.json({ messages: [{ id: "m" }] });
  });
  const robot = gmailRobot("local", transport);
  const [a,b] = await robot.list("Facturas");
  expect(a.reference).not.toBe(b.reference);
  expect(a).not.toHaveProperty("bytes");
  expect(await robot.ingest("m", a.reference, "Q1")).toMatchObject({ estado: "DUPLICADO", fallos: ["R4"] });
  xml = "<y/>";
  await expect(robot.ingest("m", a.reference, "Q1")).rejects.toThrow("MISMATCH");
  expect(transport.mock.calls.some(([url]) => url.endsWith("/modify"))).toBe(false);
  await robot.ack("m", "Label_1");
  expect(JSON.parse(transport.mock.lastCall[1].body)).toEqual({ addLabelIds: ["Label_1"], removeLabelIds: ["UNREAD"] });
});

it("separa los errores de cuota de los de configuración", async () => {
  for (const status of [403, 429, 503]) {
    const robot = gmailRobot("local", async () => new Response(null, { status }));
    await expect(robot.list("Label_1")).rejects.toThrow(status === 403 ? "CONFIG" : "RETRY");
  }
});
