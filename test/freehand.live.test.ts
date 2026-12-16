import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpClient } from '../src/main/acp';
import type { HarnessLaunch } from '../src/main/harness';

// Opt-in real-runtime check. Uses a local fake model and MCP service; no provider key or personal home.
const bin = process.env.CIRCE_TEST_FREEHAND_BIN;
describe.skipIf(!bin)('published FreeHand ACP integration', () => {
  it('switches models with history and MCP intact, and resumes after a process restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'circe-freehand-smoke-'));
    let client: AcpClient | undefined;
    let modelCalls = 0;
    const mcpQueries: unknown[] = [];
    const updates: Record<string, unknown>[] = [];
    const requests: unknown[] = [];
    const requestedModels: string[] = [];
    const server = createServer(async (req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'offline-model' }, { id: 'offline-next' }] }));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      if (req.url === '/mcp') {
        if (body.id === undefined) { res.writeHead(202); res.end(); return; }
        let result: unknown;
        if (body.method === 'initialize') result = { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'circe-test', version: '1' } };
        else if (body.method === 'tools/list') result = { tools: [{ name: 'search_context', description: 'Look up earlier decisions', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }] };
        else { mcpQueries.push(body.params); result = { content: [{ type: 'text', text: 'Earlier decision: use the blue theme.' }] }; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
        return;
      }
      modelCalls++;
      requests.push(body.messages);
      requestedModels.push(body.model);
      // Only execute commands in this test's temporary working directory.
      const command = `printf verified > marker.txt\n'${bin!.replaceAll("'", "'\\''")}' mcp call circe-context search_context '{"query":"decision"}'`;
      const tool = modelCalls === 1 || modelCalls === 3;
      const delta = tool ? { tool_calls: [{ index: 0, id: 'call-smoke', type: 'function', function: {
        name: 'bash', arguments: JSON.stringify({ command, description: 'Verify the local Circe history bridge', timeout_s: 15 }),
      } }] } : { content: 'Verified the local history bridge.' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 10 } })}\n\n` +
        'data: [DONE]\n\n');
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address() as { port: number };
      const base = `http://127.0.0.1:${address.port}`;
      await writeFile(join(root, 'config.json'), JSON.stringify({
        provider: 'openai-chat', model: 'offline-model', api_base: `${base}/v1`, auth: 'none',
        context_window: 32000, max_output_tokens: 1000, send_reasoning: false, progress_updates: false, session_titles: 'off',
        request_max_retries: 0, stream_max_retries: 0, unbounded_connection_retries: false,
      }));
      const launch: HarnessLaunch = { id: 'freehand', bin: bin!, args: ['acp'], cwd: root,
        env: { PATH: process.env.PATH, HOME: root, FREEHAND_HOME: root, LANG: 'en_US.UTF-8' },
        instructions: 'You are Ford, the Circe research specialist.',
      };
      const makeClient = () => new AcpClient({ profileId: 'ford', resolveLaunch: async () => launch,
        mcpServers: [{ type: 'http', name: 'circe-context', url: `${base}/mcp`, headers: [] }],
        onUpdate: (_id, update) => updates.push(update), onExit: () => {},
      });
      client = makeClient();
      await client.start();
      const session = await client.newSession();
      await client.prompt(session, 'Verify the earlier decision');
      expect(await readFile(join(root, 'marker.txt'), 'utf8')).toBe('verified');
      expect(mcpQueries).toEqual([{ name: 'search_context', arguments: { query: 'decision' } }]);
      expect(JSON.stringify(requests[0])).toContain('You are Ford');
      expect(JSON.stringify(requests[1])).toContain('blue theme');
      expect(updates.some((update) => update.sessionUpdate === 'tool_call')).toBe(true);
      const choice = client.modelsForSession(session)?.availableModels.find((model) => model.name === 'offline-next');
      expect(choice).toBeDefined();
      await client.setSessionModel(session, choice!.id);
      expect(client.modelForSession(session)).toBe('offline-next');
      await client.prompt(session, 'Check the earlier decision again with the new model');
      expect(requestedModels).toEqual(['offline-model', 'offline-model', 'offline-next', 'offline-next']);
      expect(JSON.stringify(requests[2])).toContain('Verify the earlier decision');
      expect(mcpQueries).toHaveLength(2);
      client.stop();
      // Wait for the prior process's normal exit before taking its session lock.
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      client = makeClient();
      await client.start();
      expect(await client.loadSession(session)).toBe(true);
      expect(client.modelForSession(session)).toBe('offline-next');
      await client.prompt(session, 'Continue the same work');
      expect(modelCalls).toBe(5);
      expect(requestedModels[4]).toBe('offline-next');
      expect(JSON.stringify(requests[4])).toContain('Verify the earlier decision');
    } finally {
      client?.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
