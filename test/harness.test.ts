import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHarness, resolveHarnessLaunch, selectHarness } from '../src/main/harness';
import { harnessStateKey, withAgentInstructions } from '../src/shared/harness';
import { originalUserMessage, withPersonalContext } from '../src/shared/memoryPrompt';
import { FakeHermes, INSTALLED_WITH_AGENTS } from './fake/hermes';

describe('harness adapters', () => {
  let runtime: FakeHermes;
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'circe-harness-'));
    runtime = new FakeHermes(INSTALLED_WITH_AGENTS);
    vi.spyOn(runtime, 'paths').mockReturnValue({ bin: '/test/hermes', home });
  });
  afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

  it('keeps existing installations on Hermes with the same launch arguments and bookmarks', async () => {
    expect(await readHarness(runtime, 'ford')).toBe('hermes');
    expect(await resolveHarnessLaunch(runtime, 'ford')).toMatchObject({
      id: 'hermes', bin: '/test/hermes', args: ['-p', 'ford', 'acp', '--accept-hooks'],
      env: { HERMES_HOME: home, HERMES_ACCEPT_HOOKS: '1' },
    });
    expect(harnessStateKey('ford')).toBe('ford');
    expect(harnessStateKey('ford', 'freehand')).toBe('freehand:ford');
  });

  it('prepares a FreeHand workspace and persona while using its own configured credentials', async () => {
    const launch = await resolveHarnessLaunch(runtime, 'ford', 'freehand', {
      CIRCE_FREEHAND_BIN: process.execPath, FREEHAND_HOME: '/custom/freehand',
    }, 'darwin');
    expect(launch).toMatchObject({
      id: 'freehand', bin: process.execPath, args: ['acp'], cwd: join(home, 'circe/freehand/ford'),
      env: { FREEHAND_HOME: '/custom/freehand', HERMES_HOME: home },
    });
    expect(launch.instructions).toContain('# ford — a specialist');
    expect(launch.instructions).toContain(JSON.stringify(join(home, 'profiles/ford')));
    expect(launch.instructions).toContain('skills/circe-orchestrator/SKILL.md');
    expect(runtime.files.has('profiles/ford/circe-harness.json')).toBe(false);
  });

  it('saves a supported choice per agent only after the executable check passes', async () => {
    if (process.platform === 'win32') {
      await expect(selectHarness(runtime, 'ford', 'freehand')).rejects.toThrow('native Windows');
      expect(await readHarness(runtime, 'ford')).toBe('hermes');
      return;
    }
    vi.stubEnv('CIRCE_FREEHAND_BIN', join(home, 'missing'));
    await expect(selectHarness(runtime, 'ford', 'freehand')).rejects.toThrow('FreeHand is unavailable');
    expect(await readHarness(runtime, 'ford')).toBe('hermes');
    vi.stubEnv('CIRCE_FREEHAND_BIN', process.execPath);
    await selectHarness(runtime, 'ford', 'freehand');
    expect(await readHarness(runtime, 'ford')).toBe('freehand');
    expect(await readHarness(runtime, 'default')).toBe('hermes');
    await selectHarness(runtime, 'ford', 'hermes');
    expect(await readHarness(runtime, 'ford')).toBe('hermes');
  });

  it('rejects unsupported platforms and invalid selections without choosing another runtime', async () => {
    await expect(resolveHarnessLaunch(runtime, 'ford', 'freehand', {}, 'win32')).rejects.toThrow('native Windows');
    runtime.files.set('profiles/ford/circe-harness.json', '{"version":1,"harness":"unknown"}');
    await expect(readHarness(runtime, 'ford')).rejects.toThrow('Invalid harness selection');
    await expect(readHarness(runtime, '../other')).rejects.toThrow('Invalid agent profile');
  });

  it('keeps identity and memory scaffolding out of replayed user messages', () => {
    const user = 'Find my earlier decision';
    const wrapped = withAgentInstructions(withPersonalContext(user, 'Remembered fact'), 'Persona\n\nCurrent user message:\nquoted marker');
    expect(originalUserMessage(wrapped)).toBe(user);
    expect(originalUserMessage('[circe-agent-instructions-v1:50]\ntruncated')).toContain('truncated');
  });
});
