import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { AcpClient } from '../src/main/acp';
import type { HarnessLaunch } from '../src/main/harness';
import { originalUserMessage } from '../src/shared/memoryPrompt';

const clients: AcpClient[] = [];
afterEach(() => { for (const client of clients.splice(0)) client.stop(); });

describe('harness ACP transport', () => {
  it('uses adapter launch settings, supplies identity on create/resume, and streams replies', async () => {
    const seen: string[] = [];
    const client = new AcpClient({
      profileId: 'ford',
      resolveLaunch: async () => ({
        id: 'freehand', bin: process.execPath, args: [join(__dirname, 'fake/acp-server.cjs')],
        env: { ...process.env, CIRCE_FIXTURE_MARKER: 'adapter-env' }, cwd: __dirname,
        instructions: 'You are Ford, the research specialist.',
      }),
      mcpServers: [{ type: 'http', name: 'circe-context', url: 'http://127.0.0.1:1234/mcp', headers: [] }],
      onUpdate: (_id, update) => seen.push((update.content as { text: string }).text), onExit: () => {},
    });
    clients.push(client);
    await client.start();
    expect(client.harness).toBe('freehand');
    expect(client.canLoadSession).toBe(true);
    expect(client.canListSessions).toBe(false);
    const id = await client.newSession();
    await client.prompt(id, 'Research this');
    await client.prompt(id, 'Continue');
    const first = JSON.parse(seen[0]!);
    expect(first).toMatchObject({ cwd: __dirname, marker: 'adapter-env' });
    expect(first.prompt[0].text).toContain('You are Ford');
    expect(originalUserMessage(first.prompt[0].text)).toBe('Research this');
    expect(JSON.parse(seen[1]!).prompt[0].text).toBe('Continue');
    expect(await client.loadSession(id)).toBe(true);
    await client.prompt(id, 'After resume');
    expect(JSON.parse(seen[2]!).prompt[0].text).toContain('You are Ford');
  });

  it('does not spawn a delayed adapter after its tile has closed', async () => {
    let release!: (launch: HarnessLaunch) => void;
    const client = new AcpClient({ profileId: 'ford',
      resolveLaunch: () => new Promise((resolve) => { release = resolve; }),
      onUpdate: () => {}, onExit: () => {},
    });
    clients.push(client);
    const starting = client.start();
    client.stop();
    release({ id: 'freehand', bin: process.execPath, args: [], env: process.env });
    await expect(starting).rejects.toThrow('launch was cancelled');
    await expect(client.newSession()).rejects.toThrow('not running');
  });
});
