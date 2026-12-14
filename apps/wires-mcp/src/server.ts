import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { OfflineRuntime } from "@wires/wires-core";
import { createToolHandlers, TOOL_DEFINITIONS } from "./tools.js";

export function createWiresMcpServer(runtime: OfflineRuntime): Server {
  const handlers = createToolHandlers(runtime);
  const server = new Server(
    { name: "wires-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOL_DEFINITIONS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const handler = handlers[name];
    if (handler === undefined) {
      return {
        content: [{ type: "text", text: `herramienta desconocida: ${name}` }],
        isError: true,
      };
    }
    try {
      const result = await handler((args ?? {}) as Record<string, unknown>);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err: unknown) {
      return {
        content: [
          {
            type: "text",
            text: err instanceof Error ? err.message : String(err),
          },
        ],
        isError: true,
      };
    }
  });

  return server;
}

export async function connectStdio(runtime: OfflineRuntime): Promise<void> {
  const server = createWiresMcpServer(runtime);
  await server.connect(new StdioServerTransport());
}
