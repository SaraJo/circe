import { describe, expect, it, vi } from 'vitest';
import { parseCronJobs, readCronJobs, readTileCronJobs } from '../src/main/cron';
import { cronNeedsAttention, cronOutcome, cronOverdue } from '../src/shared/cron';
import { FakeHermes, INSTALLED_EMPTY } from './fake/hermes';

const job = {
  id: 'daily', name: 'Daily briefing', prompt: 'Summarize the news',
  schedule: { kind: 'cron', expr: '0 9 * * *', display: 'Every day at 9am' },
  state: 'scheduled', enabled: true, last_run_at: '2026-10-12T13:00:00Z',
  next_run_at: '2026-10-13T13:00:00Z', last_status: 'error',
  last_error: 'Provider authentication expired', failure_streak: 2,
};
const parse = (overrides = {}) => parseCronJobs(JSON.stringify({ jobs: [{ ...job, ...overrides }] }))[0]!;

describe('agent cron inspection', () => {
  it('reads only the requested profile and never writes or queries the agent', async () => {
    const hermes = new FakeHermes(INSTALLED_EMPTY);
    hermes.files.set('cron/jobs.json', JSON.stringify({ jobs: [{ ...job, id: 'root' }] }));
    hermes.files.set('profiles/ford/cron/jobs.json', JSON.stringify({ jobs: [job] }));
    const before = [...hermes.files];
    expect((await readCronJobs(hermes, 'ford')).jobs.map((job) => job.id)).toEqual(['daily']);
    expect((await readCronJobs(hermes, 'default')).jobs.map((job) => job.id)).toEqual(['root']);
    expect([...hermes.files]).toEqual(before);
    expect(hermes.queries).toEqual([]);
  });

  it('distinguishes an absent store from unreadable or malformed data', async () => {
    const hermes = new FakeHermes(INSTALLED_EMPTY);
    expect(await readCronJobs(hermes, 'ford')).toMatchObject({ jobs: [], error: null });
    hermes.files.set('profiles/ford/cron/jobs.json', '{broken');
    expect((await readCronJobs(hermes, 'ford')).error).toBeTruthy();
    vi.spyOn(hermes, 'readHomeFile').mockRejectedValue(new Error('Permission denied'));
    expect((await readCronJobs(hermes, 'ford')).error).toBe('Permission denied');
  });

  it('rejects path traversal before reading files', async () => {
    const hermes = new FakeHermes(INSTALLED_EMPTY);
    const read = vi.spyOn(hermes, 'readHomeFile');
    expect((await readCronJobs(hermes, '../other')).error).toBe('Invalid agent profile.');
    expect(read).not.toHaveBeenCalled();
  });

  it('exposes last run, schedule and the actual failure reason', () => {
    expect(parse()).toMatchObject({
      schedule: 'Every day at 9am', lastRunAt: job.last_run_at, nextRunAt: job.next_run_at,
      lastStatus: 'error', lastError: job.last_error, failureStreak: 2,
    });
    expect(cronOutcome(parse())).toBe('Failed');
    expect(cronNeedsAttention(parse(), 0)).toBe(true);
  });

  it('keeps delivery and configuration failures distinct from successful runs', () => {
    const delivery = parse({ last_status: 'delivery_failed', last_error: null, last_delivery_error: 'Telegram rejected message' });
    expect(cronOutcome(delivery)).toBe('Delivery failed');
    expect(delivery.deliveryError).toBe('Telegram rejected message');
    expect(cronNeedsAttention(delivery, 0)).toBe(true);
    expect(cronOutcome(parse({ last_status: 'blocked_config' }))).toBe('Blocked by configuration');
    expect(cronOutcome(parse({ last_status: 'new-status' }))).toContain('new-status');
    expect(cronNeedsAttention(parse({ last_status: 'ok', last_error: null }), 0)).toBe(false);
    expect(cronNeedsAttention(parse({ last_status: 'delivery_queued', last_error: null }), 0)).toBe(false);
  });

  it('flags overdue active jobs without flagging paused or completed schedules', () => {
    const now = Date.parse('2026-10-13T14:00:00Z');
    expect(cronOverdue(parse(), now)).toBe(true);
    expect(cronOverdue(parse(), Date.parse('2026-10-13T13:10:00Z'))).toBe(false);
    expect(cronOverdue(parse({ enabled: false }), now)).toBe(false);
    const completed = parse({ enabled: false, state: 'completed' });
    expect(completed.state).toBe('completed');
    expect(cronOverdue(completed, now)).toBe(false);
  });

  it('handles empty, legacy and BOM stores and surfaces invalid job formats', () => {
    expect(parseCronJobs('{"jobs":[]}')).toEqual([]);
    expect(parseCronJobs('\uFEFF' + JSON.stringify([job]))).toHaveLength(1);
    expect(cronOutcome(parse({ last_status: null, last_run_at: null }))).toBe('No run recorded');
    expect(() => parseCronJobs('{"jobs":{}}')).toThrow('format');
    expect(() => parseCronJobs('{"jobs":[null]}')).toThrow('invalid job');
  });
});

describe('tile Cron access boundary', () => {
  const sender = {};
  const registry = (profile: string | null, harness: 'hermes' | 'freehand' = 'hermes') => ({
    profileForSender: (candidate: unknown) => candidate === sender ? profile : null,
    harnessForProfile: () => harness,
  });

  it('derives the profile from the sender rather than a supplied profile', async () => {
    const hermes = new FakeHermes(INSTALLED_EMPTY);
    hermes.files.set('cron/jobs.json', JSON.stringify({ jobs: [{ ...job, id: 'other-private-job' }] }));
    hermes.files.set('profiles/ford/cron/jobs.json', JSON.stringify({ jobs: [job] }));
    expect((await readTileCronJobs(hermes, registry('ford'), sender)).jobs.map(j => j.id)).toEqual(['daily']);
  });

  it('rejects unknown windows before reading any store', async () => {
    const hermes = new FakeHermes(INSTALLED_EMPTY);
    const read = vi.spyOn(hermes, 'readHomeFile');
    await expect(readTileCronJobs(hermes, registry('ford'), {})).rejects.toThrow('Unknown agent tile');
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects FreeHand tiles before reading a Hermes store', async () => {
    const hermes = new FakeHermes(INSTALLED_EMPTY);
    const read = vi.spyOn(hermes, 'readHomeFile');
    await expect(readTileCronJobs(hermes, registry('ford', 'freehand'), sender)).rejects.toThrow('Hermes');
    expect(read).not.toHaveBeenCalled();
  });
});
