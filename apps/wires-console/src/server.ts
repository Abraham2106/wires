import http from "node:http";
import fs from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createConsoleApi } from "./api.js";
import {
  asRecord,
  assertJsonPost,
  assertLoopbackRequest,
  HttpError,
  readJsonBody,
  sendJson,
} from "./http-utils.js";
import { createSeededRuntime } from "./seed.js";

const HOST = "127.0.0.1";
const DEFAULT_PORT = 8790;

export async function startServer(port = DEFAULT_PORT): Promise<http.Server> {
  const runtime = await createSeededRuntime();
  const api = createConsoleApi(runtime);
  const indexPath = new URL("../public/index.html", import.meta.url);
  // Con puerto 0 (tests) el puerto real lo asigna el sistema al escuchar.
  let boundPort = port;

  const server = http.createServer(async (req, res) => {
    try {
      assertLoopbackRequest(req, boundPort);
      const url = new URL(req.url ?? "/", `http://${HOST}:${boundPort}`);
      const method = req.method ?? "GET";

      if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        try {
          const html = await fs.readFile(indexPath, "utf8");
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(html);
        } catch {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
          res.end("Falta apps/wires-console/public/index.html");
        }
        return;
      }

      if (method === "GET" && url.pathname === "/api/documents") {
        sendJson(res, 200, await api.listDocuments());
        return;
      }

      // Contrato del robot de ingesta (UiPath): POST /ingest con el XML.
      if (method === "POST" && url.pathname === "/ingest") {
        assertJsonPost(req);
        const body = asRecord(await readJsonBody(req));
        const xml = body["xml"];
        if (typeof xml !== "string" || xml.trim().length === 0) {
          throw new HttpError(400, "ERR_XML_REQUIRED", "falta el XML");
        }
        const fuente = body["fuente"] === "gmail" ? "gmail" : "manual";
        const queueItem =
          typeof body["uipathQueueItemId"] === "string"
            ? body["uipathQueueItemId"]
            : null;
        const result = await runtime.ingestService.ingest({
          tenantId: runtime.tenantId,
          xml,
          fuente,
          uipathQueueItemId: queueItem,
        });
        // Sistema → 503 para que Orchestrator reintente; negocio → 200.
        sendJson(res, result.reintentable === true ? 503 : 200, result);
        return;
      }

      if (method === "GET" && url.pathname === "/api/audit") {
        sendJson(res, 200, {
          events: runtime.auditEvents(),
          chain: runtime.verifyAudit(),
        });
        return;
      }

      const decisionMatch = /^\/api\/proposals\/([^/]+)\/decision$/.exec(url.pathname);
      if (method === "POST" && decisionMatch?.[1] !== undefined) {
        assertJsonPost(req);
        const body = await readJsonBody(req);
        sendJson(res, 200, await api.decide(decodeURIComponent(decisionMatch[1]), body));
        return;
      }

      const editMatch = /^\/api\/proposals\/([^/]+)\/edit$/.exec(url.pathname);
      if (method === "POST" && editMatch?.[1] !== undefined) {
        assertJsonPost(req);
        const body = await readJsonBody(req);
        sendJson(res, 200, await api.edit(decodeURIComponent(editMatch[1]), body));
        return;
      }

      sendJson(res, 404, { error: "ERR_NOT_FOUND", path: url.pathname });
    } catch (err: unknown) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.code, message: err.message });
      } else {
        sendJson(res, 500, {
          error: "ERR_INTERNAL",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(port, HOST, () => resolve());
  });
  const address = server.address();
  if (address !== null && typeof address === "object") {
    boundPort = address.port;
  }
  console.log(`wires-console escuchando en http://${HOST}:${boundPort}`);
  return server;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  await startServer(Number(process.env["WIRES_CONSOLE_PORT"] ?? DEFAULT_PORT));
}
