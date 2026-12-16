import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isHarnessId, type HarnessId } from '../shared/harness';
import { profileFilePath, type HermesRuntime } from './hermes/runtime';

export interface HarnessLaunch {
  id: HarnessId;
  bin: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  instructions?: string;
}

const run = promisify(execFile);
const SELECTION_FILE = 'circe-harness.json';

function validateProfileId(profileId: string): void {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(profileId)) throw new Error('Invalid agent profile.');
}

export async function readHarness(runtime: HermesRuntime, profileId: string): Promise<HarnessId> {
  validateProfileId(profileId);
  const raw = await runtime.readHomeFile(profileFilePath(profileId, SELECTION_FILE));
  if (raw === null) return 'hermes';
  const record = JSON.parse(raw) as { version?: unknown; harness?: unknown } | null;
  if (record?.version !== 1 || !isHarnessId(record.harness)) {
    throw new Error('Invalid harness selection. Restore or remove this profile’s circe-harness.json.');
  }
  return record.harness;
}

/** Validate the new runtime before committing a selection; failures retain the current backend. */
export async function selectHarness(runtime: HermesRuntime, profileId: string, id: HarnessId): Promise<void> {
  await resolveHarnessLaunch(runtime, profileId, id);
  await runtime.writeHomeFile(profileFilePath(profileId, SELECTION_FILE), JSON.stringify({ version: 1, harness: id }, null, 2));
}

export async function resolveHarnessLaunch(
  runtime: HermesRuntime,
  profileId: string,
  selected?: HarnessId,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<HarnessLaunch> {
  validateProfileId(profileId);
  const id = selected ?? await readHarness(runtime, profileId);
  const { bin, home } = runtime.paths();
  const inherited = { ...env, HERMES_HOME: home, HERMES_ACCEPT_HOOKS: '1' };
  if (id === 'hermes') return { id, bin, args: ['-p', profileId, 'acp', '--accept-hooks'], env: inherited };
  if (platform === 'win32') throw new Error('FreeHand requires macOS or Linux. Use Hermes on native Windows.');
  const freehandBin = env.CIRCE_FREEHAND_BIN ?? join(homedir(), '.local', 'bin', 'freehand');
  try {
    await run(freehandBin, ['--version'], { env: inherited, timeout: 10_000, maxBuffer: 64 * 1024 });
  } catch {
    throw new Error('FreeHand is unavailable. Install FreeHand, run `freehand login`, and set CIRCE_FREEHAND_BIN if it is installed outside ~/.local/bin.');
  }
  const persona = await runtime.readHomeFile(profileFilePath(profileId, 'SOUL.md'));
  if (!persona?.trim()) throw new Error('This agent needs a SOUL.md persona before using FreeHand.');
  // A stable, per-agent cwd keeps resume compatible and avoids loading an unrelated project's instructions.
  const cwd = join(home, 'circe', 'freehand', profileId);
  await mkdir(cwd, { recursive: true });
  const profileRoot = join(home, profileId === 'default' ? '' : `profiles/${profileId}`);
  const instructions = [
    'You are this Circe agent. Use the following persona and responsibilities:',
    persona,
    `Your Hermes profile id is ${profileId}. Its files live at ${JSON.stringify(profileRoot)}.`,
    'Circe uses Hermes profiles for identities and fleet discovery, while FreeHand executes this conversation.',
    `The FreeHand executable is ${JSON.stringify(freehandBin)}. Use its absolute path for MCP discovery and calls if freehand is unavailable on PATH.`,
    'For Circe operations or creating agents, read skills/circe-orchestrator/SKILL.md and its references/circe.md inside that profile directory when present.',
    'Circe supplies personal context and history tools separately. Previous Hermes conversations have not been imported into this session.',
  ].join('\n\n');
  return { id, bin: freehandBin, args: ['acp'], env: inherited, cwd, instructions };
}
