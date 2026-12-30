import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir, tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { AcpClient } from '../src/main/acp';
import { ContextServer } from '../src/main/memory/contextServer';
import { FactStore } from '../src/main/memory/store';
import { PersonalMemory } from '../src/main/memory/service';
import { withPersonalContext } from '../src/shared/memoryPrompt';

const bin = process.env.CIRCE_TEST_HERMES_BIN;

/** Reuse installed code/dependencies, while all runtime state and credentials remain isolated. */
async function isolateDependencies(root: string) {
  const home = process.env.CIRCE_TEST_HERMES_HOME ?? join(homedir(), '.hermes');
  const source = join(home, 'hermes-agent');
  const key = createHash('sha256').update(source).digest('hex').slice(0, 16);
  const state = join(home, 'installs', key);
  const facts = JSON.parse(await readFile(join(state, 'facts.json'), 'utf8'));
  const environment: string = facts.packages.venv.environment;
  const generation = dirname(environment);
  const isolatedState = join(root, 'installs', key);
  const isolatedGeneration = join(isolatedState, 'environments', 'circe-test');
  await mkdir(dirname(isolatedGeneration), { recursive: true });
  if (process.platform === 'darwin') await promisify(execFile)('/bin/cp', ['-cR', generation, isolatedGeneration]);
  else await cp(generation, isolatedGeneration, { recursive: true });
  facts.packages.venv.environment = join(isolatedGeneration, 'venv');
  await writeFile(join(isolatedState, 'facts.json'), JSON.stringify(facts));
  await cp(join(state, 'inputs'), join(isolatedState, 'inputs'), { recursive: true });
}

describe.skipIf(!bin)('installed Hermes ACP compatibility', () => {
  it('preserves context tools, model selection, history, and explicit approvals across a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'circe-hermes-live-'));
    let client: AcpClient | undefined;
    const runtimeEnv = { PATH: process.env.PATH, HOME: root, HERMES_HOME: root, HERMES_DISABLE_LAZY_INSTALLS: '1', HERMES_ACCEPT_HOOKS: '1', LANG: 'en_US.UTF-8' };
    const stopGateway = async () => { await promisify(execFile)(bin!, ['gateway', 'stop'], { env: runtimeEnv, timeout: 15_000, maxBuffer: 1024 * 1024 }); };
    const memory = new PersonalMemory(await FactStore.open(join(root, 'memory.sqlite')), {
      embed: async texts => texts.map(() => [1, 0]), extract: async () => [], check: async () => 'Ready',
    });
    const context = new ContextServer(memory);
    const profileId = 'synthetic';
    let stage = 'recall', step = 0, receiptId = '', sourceId = '', deferred = false;
    const requests: { stage: string; body: any }[] = [];
    const permissions: string[] = [];
    const server = createServer(async (req, res) => {
      try {
        if (req.method === 'GET' || req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'circe-fixture-a' }, { id: 'circe-fixture-b' }] })); return;
        }
        const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const raw = Buffer.concat(chunks).toString();
        if (!raw.trim()) { res.writeHead(204); res.end(); return; }
        const body = JSON.parse(raw);
        if (!Array.isArray(body.messages)) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
        requests.push({ stage, body });
        const tools: any[] = body.tools ?? [];
        let tool: any, args: unknown;
        if (stage.startsWith('recall') || stage === 'switch') {
          const direct = tools.find(t => t.function?.name.includes('search_context'));
          if (tools.length && step === 0) deferred = !direct;
          if (!deferred) {
            if (step === 0) { tool = direct; args = { query: 'refundable', receipt_id: receiptId }; }
            if (step === 1) { tool = tools.find(t => t.function?.name.includes('read_context')); args = { source_id: sourceId, receipt_id: receiptId }; }
          } else {
            // Newer Hermes discovers deferred MCP tools before invoking them through tool_call.
            const names = new Set<string>();
            for (const message of body.messages) {
              if (message.role !== 'tool') continue;
              const blocks = typeof message.content === 'string' ? [message.content] : (message.content ?? []).map((c: any) => c.text ?? '');
              for (const text of blocks) {
                try { for (const name of Object.keys(JSON.parse(text).tools ?? {})) names.add(name); } catch { /* Other tool results. */ }
              }
            }
            const search = [...names].find(name => name.endsWith('search_context'));
            const read = [...names].find(name => name.endsWith('read_context'));
            if (step === 0) { tool = tools.find(t => t.function?.name === 'tool_search'); args = { queries: ['circe-context search_context', 'circe-context read_context'], limit: 5 }; }
            if (step === 1 && search && read) { tool = tools.find(t => t.function?.name === 'tool_describe'); args = { names: [search, read] }; }
            if (step === 2 && search) { tool = tools.find(t => t.function?.name === 'tool_call'); args = { calls: [{ name: search, arguments: { query: 'refundable', receipt_id: receiptId } }] }; }
            if (step === 3 && read) { tool = tools.find(t => t.function?.name === 'tool_call'); args = { calls: [{ name: read, arguments: { source_id: sourceId, receipt_id: receiptId } }] }; }
          }
        } else if ((stage === 'deny' || stage === 'allow') && step === 0) {
          tool = tools.find(t => t.function?.name === 'terminal');
          args = { command: 'printf verified > permission-marker.txt', timeout: 10 };
        }
        if (tool) step++;
        const message = tool ? { role: 'assistant', content: null, tool_calls: [{ id: `call-${stage}-${step}`, type: 'function',
          function: { name: tool.function.name, arguments: JSON.stringify(args) } }] }
          : { role: 'assistant', content: 'The hotel must be refundable. Nothing has been booked.' };
        const finish = tool ? 'tool_calls' : 'stop';
        if (body.stream) {
          const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, ...message.tool_calls![0] }] } : { role: 'assistant', content: message.content };
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n` +
            `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 } })}\n\ndata: [DONE]\n\n`);
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'fixture', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 } }));
        }
      } catch { res.writeHead(500); res.end(); }
    });
    try {
      await isolateDependencies(root);
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
      await writeFile(join(root, 'config.yaml'), JSON.stringify({
        model: { provider: 'custom:circe-fixture', default: 'circe-fixture-a', base_url: base, api_mode: 'chat_completions', context_length: 131072 },
        providers: { 'circe-fixture': { name: 'Circe fixture', base_url: base, api_key: 'synthetic', api_mode: 'chat_completions',
          models: ['circe-fixture-a', 'circe-fixture-b'], context_length: 131072, discover_models: false } },
        memory: { memory_enabled: false, user_profile_enabled: false, provider: '' }, compression: { enabled: false },
        approvals: { mode: 'manual', timeout: 5, tools: { terminal: 'ask' } },
        agent: { max_turns: 8, reasoning_effort: 'none' }, display: { prompt_suggestions: false },
      }));
      const seed = await memory.prepare('Plan the synthetic trip. Keep the hotel refundable.', { profileId, sessionId: 'task' });
      await memory.startTurn('Plan the synthetic trip. Keep the hotel refundable.', seed);
      memory.completeTurn('Plan the synthetic trip. Keep the hotel refundable.', 'We need to choose lodging.', seed); await memory.idle();
      sourceId = memory.history(profileId, 'task').sources.find(s => s.role === 'user')!.id;
      await context.start();
      const makeClient = () => new AcpClient({ profileId, cwd: root,
        resolveLaunch: async () => ({ id: 'hermes', bin: bin!, args: ['acp', '--accept-hooks'], cwd: root,
          env: runtimeEnv }),
        mcpServers: context.config(profileId), onUpdate: () => {}, onExit: () => {},
        onPermission: async request => { permissions.push(request.command); return stage === 'deny' ? 'deny' : 'allow_once'; },
      });
      client = makeClient(); await client.start();
      const session = await client.newSession();
      const recall = async (nextStage: string) => {
        stage = nextStage; step = 0;
        const prepared = await memory.prepare('Check our earlier refundable-hotel decision.', { profileId, sessionId: 'task' });
        receiptId = prepared.receipt.id;
        await client!.prompt(session, withPersonalContext('Check our earlier refundable-hotel decision.', prepared.text));
        expect(step).toBe(deferred ? 4 : 2);
        expect(memory.receipt(profileId, receiptId)?.toolSources?.some(s => s.id === sourceId)).toBe(true);
        expect(JSON.stringify(requests.filter(r => r.stage === stage))).toContain('Keep the hotel refundable.');
      };
      await recall('recall');
      const choice = client.modelsForSession(session)?.availableModels.find(m => m.name === 'circe-fixture-b');
      expect(choice, 'The configured alternate model must be advertised').toBeDefined();
      await client.setSessionModel(session, choice!.id); expect(client.modelForSession(session)).toBe('circe-fixture-b');
      await recall('switch');
      expect(requests.some(r => r.stage === 'switch' && r.body.model === 'circe-fixture-b')).toBe(true);
      stage = 'deny'; step = 0; await client.prompt(session, 'Run the synthetic permission check.');
      expect(permissions).toHaveLength(1); await expect(access(join(root, 'permission-marker.txt'))).rejects.toThrow();
      stage = 'allow'; step = 0; await client.prompt(session, 'Repeat the synthetic check with explicit permission.');
      expect(permissions).toHaveLength(2); expect(await readFile(join(root, 'permission-marker.txt'), 'utf8')).toBe('verified');
      client.stop(); await new Promise(resolve => setTimeout(resolve, 400)); await stopGateway();
      client = makeClient(); await client.start(); expect(await client.loadSession(session)).toBe(true);
      expect(client.modelForSession(session)).toBe('circe-fixture-b');
      stage = 'resume'; await client.prompt(session, 'Resume the synthetic trip after restart.');
      const resumed = [...requests].reverse().find(r => r.stage === 'resume' && r.body.messages.some((m: any) => typeof m.content === 'string' && m.content.includes('Resume the synthetic trip after restart.')));
      expect(JSON.stringify(resumed?.body.messages)).toContain('Check our earlier refundable-hotel decision.');
      await recall('recall-after-restart');
    } catch (error) {
      await cp(join(root, 'logs'), '/tmp/circe-hermes-fixture-logs', { recursive: true }).catch(() => {});
      console.log('Synthetic Hermes failure stage:', stage, 'model requests:', requests.length);
      console.log('Synthetic model tools:', JSON.stringify([...new Set(requests.flatMap(r => (r.body.tools ?? []).map((t: any) => t.function?.name)))]));
      throw error;
    } finally {
      client?.stop(); await stopGateway().catch(() => {}); await context.close(); server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 120_000);
});
