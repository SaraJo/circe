export interface CronJob {
  id: string;
  name: string;
  prompt: string | null;
  schedule: string;
  state: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  deliveryError: string | null;
  failureStreak: number;
  pausedReason: string | null;
}

export interface CronSnapshot {
  jobs: CronJob[];
  error: string | null;
  checkedAt: string;
}

export function cronOutcome(job: CronJob): string {
  switch (job.lastStatus) {
    case 'ok': return 'Succeeded';
    case 'error': return 'Failed';
    case 'delivery_failed': return 'Delivery failed';
    case 'delivery_queued': return 'Delivery queued';
    case 'blocked_config': return 'Blocked by configuration';
    case null: return job.lastRunAt ? 'Outcome unavailable' : 'No run recorded';
    default: return `Unknown outcome: ${job.lastStatus}`;
  }
}

export function cronNeedsAttention(job: CronJob, now = Date.now()): boolean {
  return !!job.lastError || !!job.deliveryError ||
    (job.lastStatus !== null && !['ok', 'delivery_queued'].includes(job.lastStatus)) ||
    cronOverdue(job, now);
}

export function cronOverdue(job: CronJob, now = Date.now()): boolean {
  return job.state === 'scheduled' && job.nextRunAt !== null &&
    Date.parse(job.nextRunAt) < now - 15 * 60_000;
}
