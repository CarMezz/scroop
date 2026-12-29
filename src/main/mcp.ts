import { createServer, Server } from 'node:http';

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'get_map_summary',
    description: 'Returns brush/entity counts, skyname, title, and Source map budget stats of the currently open map.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_srctext',
    description: 'Serializes the current map (or selection) as SrcText v2.',
    inputSchema: {
      type: 'object',
      properties: { selectedOnly: { type: 'boolean', description: 'Export selected objects only.' } }
    }
  },
  {
    name: 'apply_srctext',
    description: 'Parses and inserts a SrcText v2 snippet into the active map (single undo step).',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: { text: { type: 'string', description: 'SrcText v2 commands.' } }
    }
  },
  {
    name: 'check_map',
    description: 'Runs leak, I/O, door, ladder, displacement, and budget validation on the open map.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'optimize_map',
    description: 'Runs Auto-Nodraw on occluded world brush faces and optionally generates missing info_node grid.',
    inputSchema: {
      type: 'object',
      properties: { autoNodes: { type: 'boolean', description: 'Also generate info_node navigation grid.' } }
    }
  },
  {
    name: 'compile_map',
    description: 'Triggers vbsp/vvis/vrad compilation for the active map.',
    inputSchema: {
      type: 'object',
      properties: { run: { type: 'boolean', description: 'Launch or hot-reload HL2 after compile.' } }
    }
  },
  {
    name: 'capture_viewport',
    description: 'Captures the current 3D viewport as a PNG data URL.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_entities',
    description: 'Lists entities on the active map (optionally filtered by classname substring).',
    inputSchema: {
      type: 'object',
      properties: { classname: { type: 'string' } }
    }
  },
  {
    name: 'update_entity',
    description: 'Updates properties or outputs on a point entity or brush entity by id.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        props: { type: 'object' },
        outputs: { type: 'string' }
      }
    }
  },
  {
    name: 'add_sticky_note',
    description: 'Places a collaborative 3D sticky note comment at Source coordinates.',
    inputSchema: {
      type: 'object',
      required: ['x', 'y', 'z', 'text'],
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        z: { type: 'number' },
        text: { type: 'string' },
        author: { type: 'string' },
        color: { type: 'string' }
      }
    }
  }
];

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

/** Pure JSON-RPC 2.0 handler for MCP (also directly unit-testable without sockets). */
export async function handleMcpRpc(
  req: JsonRpcRequest,
  dispatch: (tool: string, args: Record<string, unknown>) => Promise<unknown>
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  const method = req.method ?? '';

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'srcoop-blockout', version: '1.0.0' }
      }
    };
  }
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS }
    };
  }
  if (method === 'tools/call') {
    const params = req.params ?? {};
    const toolName = String(params.name ?? '');
    const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    if (!MCP_TOOLS.some((t) => t.name === toolName)) {
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${toolName}` } };
    }
    try {
      const value = await dispatch(toolName, args);
      const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text }] }
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: { isError: true, content: [{ type: 'text', text: (err as Error).message }] }
      };
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

/**
 * Optional localhost-only (`127.0.0.1`) HTTP MCP server for direct AI-agent integration.
 * OFF by default; never binds to external interfaces.
 */
export class LocalMcpServer {
  private server: Server | null = null;
  private port = 3456;
  running = false;
  dispatch: (tool: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({ ok: false, error: 'Editor not ready' });

  get currentPort(): number {
    return this.port;
  }

  start(port = 3456): Promise<{ ok: boolean; port: number; error?: string }> {
    this.stop();
    const safePort = Math.max(1024, Math.min(65535, Math.floor(port)));
    this.port = safePort;
    return new Promise((resolve) => {
      const server = createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        if (req.method === 'GET' && req.url === '/health') {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, name: 'srcoop-blockout', version: '1.0.0' }));
          return;
        }
        if (req.method !== 'POST' || (req.url !== '/mcp' && req.url !== '/')) {
          res.writeHead(404);
          res.end(JSON.stringify({ error: 'Not found' }));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const ch of req) {
          const b = Buffer.from(ch as Uint8Array);
          size += b.length;
          if (size > 4 * 1024 * 1024) {
            res.writeHead(413);
            res.end(JSON.stringify({ error: 'Payload too large' }));
            return;
          }
          chunks.push(b);
        }
        try {
          const rpcReq = JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonRpcRequest;
          const reply = await handleMcpRpc(rpcReq, (tool, args) => this.dispatch(tool, args));
          if (reply === null) {
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(200);
          res.end(JSON.stringify(reply));
        } catch (err) {
          res.writeHead(400);
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: (err as Error).message } }));
        }
      });
      server.once('error', (err) => {
        resolve({ ok: false, port: safePort, error: err.message });
      });
      server.listen(safePort, '127.0.0.1', () => {
        this.server = server;
        this.running = true;
        resolve({ ok: true, port: safePort });
      });
    });
  }

  stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
    this.running = false;
  }
}
