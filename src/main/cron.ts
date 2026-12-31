import type { CronJob, CronSnapshot } from '../shared/cron';
import { profileFilePath, type HermesRuntime } from './hermes/runtime';

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/** Read Hermes's profile-local store without invoking its repairing/mutating loader. */
export function parseCronJobs(raw: string): CronJob[] {
  const data: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''));
  const entries = Array.isArray(data) ? data : record(data)?.jobs;
  if (!Array.isArray(entries)) throw new Error('Unrecognized Hermes cron job format.');
  return entries.map((entry) => {
    const job = record(entry);
    if (!job || !text(job.id)) throw new Error('Hermes cron store contains an invalid job.');
    const schedule = record(job.schedule);
    return {
      id: text(job.id)!,
      name: text(job.name) ?? text(job.id)!,
      prompt: text(job.prompt),
      schedule: text(job.schedule_display) ?? text(schedule?.display) ??
        text(schedule?.expr) ?? text(job.schedule) ?? 'Schedule unavailable',
      state: job.state === 'completed' ? 'completed' :
        job.enabled === false || job.paused_at ? 'paused' : text(job.state) ?? 'scheduled',
      lastRunAt: text(job.last_run_at),
      nextRunAt: text(job.next_run_at),
      lastStatus: text(job.last_status),
      lastError: text(job.last_error),
      deliveryError: text(job.last_delivery_error),
      failureStreak: typeof job.failure_streak === 'number' && Number.isInteger(job.failure_streak)
        ? Math.max(0, job.failure_streak) : 0,
      pausedReason: text(job.paused_reason),
    };
  });
}

export async function readCronJobs(hermes: HermesRuntime, profileId: string): Promise<CronSnapshot> {
  const checkedAt = new Date().toISOString();
  try {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(profileId)) throw new Error('Invalid agent profile.');
    const raw = await hermes.readHomeFile(profileFilePath(profileId, 'cron/jobs.json'));
    return { jobs: raw === null ? [] : parseCronJobs(raw), error: null, checkedAt };
  } catch (error) {
    return { jobs: [], error: error instanceof Error ? error.message : String(error), checkedAt };
  }
}

/** The renderer never chooses a profile or reads schedules from another harness. */
export async function readTileCronJobs(
  hermes: HermesRuntime,
  tiles: { profileForSender(sender: unknown): string | null; harnessForProfile(profileId: string): string },
  sender: unknown,
): Promise<CronSnapshot> {
  const profileId = tiles.profileForSender(sender);
  if (profileId === null) throw new Error('Unknown agent tile.');
  if (tiles.harnessForProfile(profileId) !== 'hermes') throw new Error('Cron jobs are available only for Hermes agents.');
  return readCronJobs(hermes, profileId);
}
