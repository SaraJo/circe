// Offline ACP fixture: exercise the real subprocess transport without any provider requests.
const { createInterface } = require('node:readline');
let sequence = 0;
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const update = (sessionId, text) => process.stdout.write(JSON.stringify({
  jsonrpc: '2.0', method: 'session/update',
  params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
}) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') reply(id, { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } });
  else if (method === 'session/new') reply(id, { sessionId: `offline-${++sequence}` });
  else if (method === 'session/load') reply(id, {});
  else if (method === 'session/prompt') {
    update(params.sessionId, JSON.stringify({ prompt: params.prompt, cwd: process.cwd(), marker: process.env.CIRCE_FIXTURE_MARKER }));
    reply(id, { stopReason: 'end_turn' });
  }
});
