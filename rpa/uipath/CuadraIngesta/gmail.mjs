import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const messages = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const endpoint = "http://127.0.0.1:8790/ingest";
const digest = value => createHash("sha256").update(value).digest("hex");
function required(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("CONFIG");
  return value;
}
function segment(value) {
  if (!/^[a-zA-Z0-9_-]+$/.test(required(value))) throw new Error("ID");
  return value;
}

export function gmailRobot(token, transport = fetch) {
  async function request(url, init = {}) {
    const response = await transport(url, { ...init, redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(response.status === 429 || response.status >= 500 ? "RETRY" : "CONFIG");
    return response.json();
  }
  const gmail = (suffix, body) => request(messages + suffix, {
    headers: { Authorization: "Bearer " + required(token), "Content-Type": "application/json" },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });

  async function parts(messageId) {
    const path = "/" + segment(messageId);
    const { payload } = await gmail(path + "?format=full");
    const found = [];
    async function visit(part) {
      for (const child of part.parts ?? []) await visit(child);
      if (!/\.xml$/i.test(part.filename ?? "")) return;
      const { attachmentId, data, size } = part.body;
      const partId = part.partId || attachmentId || "root";
      if (size > 1048576) throw new Error("SIZE");
      const encoded = data ?? (await gmail(path + "/attachments/" + segment(attachmentId))).data;
      const bytes = Buffer.from(required(encoded), "base64url");
      if (bytes.length !== size) throw new Error("SIZE");
      const sha256 = digest(bytes);
      const reference = digest(JSON.stringify([messageId, partId, sha256]));
      found.push({ messageId, partId, sha256, reference, bytes });
    }
    await visit(payload);
    return found;
  }

  return {
    async list(labelId) {
      const rows = [];
      let cursor;
      do {
        const query = new URLSearchParams({ labelIds: segment(labelId), q: "is:unread" });
        if (cursor) query.set("pageToken", cursor);
        const page = await gmail("?" + query);
        for (const { id } of page.messages ?? []) {
          const attachments = await parts(id);
          if (!attachments.length) rows.push({ messageId: id, manual: true });
          for (const { bytes, ...item } of attachments) rows.push(item);
        }
        cursor = page.nextPageToken;
      } while (cursor);
      return rows;
    },
    async ingest(messageId, reference, queueItem) {
      const item = (await parts(messageId)).find(row => row.reference === reference);
      if (!item) throw new Error("MISMATCH");
      const xml = new TextDecoder("utf-8", { fatal: true }).decode(item.bytes);
      const body = JSON.stringify({ xml, fuente: "gmail", uipathQueueItemId: required(queueItem) });
      if (Buffer.byteLength(body) > 1048576) throw new Error("SIZE");
      const { estado, documentId, reglas } = await request(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body,
      });
      if (!["EN_REVISION", "ARCHIVADO", "DUPLICADO", "EXCEPCION"].includes(estado)) throw new Error("STATUS");
      return { reference, estado, documentId, fallos: reglas.filter(r => !r.ok).map(r => r.regla) };
    },
    async ack(messageId, processedLabelId) {
      await gmail("/" + segment(messageId) + "/modify", {
        addLabelIds: [segment(processedLabelId)], removeLabelIds: ["UNREAD"],
      });
      return { processed: true };
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.env.CI || process.env.VITEST || process.env.NODE_ENV === "test") throw new Error("OFFLINE");
    const [command, ...args] = process.argv.slice(2);
    if (!["list", "ingest", "ack"].includes(command)) throw new Error("COMMAND");
    const result = await gmailRobot(process.env.WIRES_GMAIL_ACCESS_TOKEN)[command](...args);
    console.log(JSON.stringify(result));
  } catch (e) {
    const code = ["CONFIG", "ID", "SIZE", "MISMATCH", "STATUS", "COMMAND", "OFFLINE"].includes(e.message)
      ? e.message : "RETRY";
    console.error(JSON.stringify({ error: code }));
    process.exitCode = code === "RETRY" ? 3 : 2;
  }
}
