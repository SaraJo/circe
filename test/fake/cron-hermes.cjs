// No network, tools, credentials or personal data: only synthetic CLI and ACP responses.
const { createInterface } = require('node:readline');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Hermes Agent v0.14.0'); process.exit(0); }
if (args[0] === 'profile' && args[1] === 'list') { console.log('default synthetic-model'); process.exit(0); }
if (args[0] === 'status') { console.log('Provider: synthetic'); process.exit(0); }
let sequence = 0;
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const update = (sessionId, text) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update',
  params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') reply(id, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  else if (method === 'session/new') reply(id, { sessionId: `cron-smoke-${++sequence}` });
  else if (method === 'session/load') reply(id, {});
  else if (method === 'session/prompt') {
    update(params.sessionId, 'Synthetic reply started. ');
    setTimeout(() => { update(params.sessionId, 'Synthetic reply complete.'); reply(id, { stopReason: 'end_turn' }); }, 500);
  }
});
