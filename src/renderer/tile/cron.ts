import { cronNeedsAttention, cronOutcome, cronOverdue, type CronJob, type CronSnapshot } from '../../shared/cron';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  return element;
}

function time(value: string | null, fallback: string): string {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? `Unrecognized time: ${value}` : date.toLocaleString();
}

function jobCard(job: CronJob): HTMLElement {
  const card = node('article');
  card.className = `cron-job${cronNeedsAttention(job) ? ' needs-attention' : ''}`;
  card.append(node('h3', job.name));
  const outcome = node('p', `${job.state} · ${cronOutcome(job)}`);
  outcome.className = 'cron-outcome';
  card.append(outcome);
  const facts = node('dl');
  for (const [label, value] of [
    ['Schedule', job.schedule],
    ['Last run', time(job.lastRunAt, 'No run recorded')],
    [cronOverdue(job) ? 'Overdue since' : 'Next run', time(job.nextRunAt, 'Not scheduled')],
    ['Consecutive failures', String(job.failureStreak)],
  ] as const) {
    facts.append(node('dt', label), node('dd', value));
  }
  card.append(facts);
  for (const [label, reason] of [
    ['Run error', job.lastError], ['Delivery error', job.deliveryError], ['Paused', job.pausedReason],
  ] as const) {
    if (!reason) continue;
    const error = node('div');
    error.className = 'cron-error';
    error.append(node('strong', label), node('pre', reason));
    card.append(error);
  }
  if (cronNeedsAttention(job) && !job.lastError && !job.deliveryError && !cronOverdue(job)) {
    card.append(node('p', 'Hermes has not recorded an error message for this outcome.'));
  }
  if (job.prompt) {
    const details = node('details');
    details.append(node('summary', 'Task instructions'), node('pre', job.prompt));
    card.append(details);
  }
  card.append(node('small', `Job ID: ${job.id}`));
  return card;
}

/** This local inspector tab never creates or switches a Hermes conversation. */
export class CronView {
  hasTab = false;
  active = false;
  private pending = false;
  private available = false;
  private generation = 0;
  private readonly panel = document.getElementById('cron-panel')!;
  private readonly status = node('p');
  private readonly list = node('div');
  private readonly refresh = node('button', 'Refresh');

  constructor(private readonly read: () => Promise<CronSnapshot>, private readonly changed: () => void) {
    const header = node('div');
    header.className = 'cron-heading';
    this.refresh.type = 'button';
    header.append(node('h2', 'Cron jobs'), this.refresh);
    this.status.role = 'status';
    this.status.setAttribute('aria-live', 'polite');
    this.panel.append(header, node('p', 'Schedules and latest outcomes from Hermes. Times use your local time zone.'), this.status, this.list);
    this.refresh.addEventListener('click', () => void this.load());
    document.getElementById('cron-button')!.addEventListener('click', () => this.show());
    const timer = window.setInterval(() => {
      if (this.active && !document.hidden) void this.load();
    }, 30_000);
    window.addEventListener('beforeunload', () => window.clearInterval(timer));
  }

  setHarness(harness: string): void {
    this.available = harness === 'hermes';
    document.getElementById('cron-button')!.hidden = !this.available;
    if (!this.available) {
      this.generation++;
      this.hasTab = false;
      this.setActive(false, false);
      this.list.replaceChildren();
      this.status.textContent = '';
    }
  }

  show(): void {
    if (!this.available) return;
    this.hasTab = true;
    this.setActive(true);
    void this.load();
  }

  hide(): void { this.setActive(false); }

  private setActive(active: boolean, notify = true): void {
    this.active = active;
    document.querySelector('.tile')!.classList.toggle('cron-open', active);
    this.panel.hidden = !active;
    document.getElementById('cron-button')!.setAttribute('aria-pressed', String(active));
    if (notify) this.changed();
  }

  appendTab(list: HTMLElement): void {
    if (!this.hasTab) return;
    const item = node('div');
    item.className = `conversation-tab${this.active ? ' active' : ''}`;
    const select = node('button', 'Cron jobs');
    select.type = 'button';
    select.className = 'tab-select';
    select.role = 'tab';
    select.id = 'cron-tab';
    select.setAttribute('aria-selected', String(this.active));
    select.setAttribute('aria-controls', 'cron-panel');
    select.addEventListener('click', () => this.show());
    const close = node('button', '×');
    close.type = 'button';
    close.className = 'tab-close';
    close.setAttribute('aria-label', 'Close cron jobs');
    close.addEventListener('click', () => {
      this.hasTab = false;
      this.hide();
    });
    item.append(select, close);
    list.append(item);
  }

  private async load(): Promise<void> {
    if (this.pending || !this.available) return;
    const generation = this.generation;
    this.pending = true;
    this.refresh.disabled = true;
    this.status.textContent = 'Loading cron jobs…';
    try {
      const snapshot = await this.read();
      if (generation !== this.generation) return;
      this.list.replaceChildren();
      if (snapshot.error) {
        this.status.textContent = `Could not read cron jobs: ${snapshot.error}`;
        return;
      }
      const attention = snapshot.jobs.filter((job) => cronNeedsAttention(job)).length;
      this.status.textContent = snapshot.jobs.length
        ? `${snapshot.jobs.length} ${snapshot.jobs.length === 1 ? 'job' : 'jobs'} · ${attention} ${attention === 1 ? 'needs' : 'need'} attention · Updated ${time(snapshot.checkedAt, 'now')}`
        : 'No cron jobs found for this agent.';
      const jobs = [...snapshot.jobs].sort((a, b) =>
        Number(cronNeedsAttention(b)) - Number(cronNeedsAttention(a)) || a.name.localeCompare(b.name));
      this.list.append(...jobs.map(jobCard));
    } catch (error) {
      if (generation !== this.generation) return;
      this.list.replaceChildren();
      this.status.textContent = `Could not read cron jobs: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.pending = false;
      this.refresh.disabled = false;
    }
  }
}
