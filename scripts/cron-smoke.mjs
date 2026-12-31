// Requires npm run build. Uses the real app/preload/IPC with temporary, credential-free data.
import { _electron as electron } from 'playwright-core';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import initSqlJs from 'sql.js';

if (process.platform === 'win32') throw new Error('The offline Cron UI smoke requires macOS or Linux for its synthetic executable launcher; Windows uses unit tests and packaging CI.');

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, '..');
const home = await mkdtemp(join(tmpdir(), 'circe-cron-smoke-'));
const cronPath = join(home, 'cron/jobs.json');
let app;
const checks = [];
try {
  await mkdir(join(home, 'circe'), { recursive: true });
  await mkdir(join(home, 'cron'));
  const persona = '# Clockwork — synthetic schedule inspector\nYou are Clockwork, a synthetic test agent.\n';
  await writeFile(join(home, 'SOUL.md'), persona);
  await writeFile(join(home, 'circe/last-launch.json'), JSON.stringify({ version: 3, mainProfileId: 'default', orchestratorProfileId: null, ignoredProfileIds: [] }));
  // Disable memory in this new, empty database so no Ollama/provider request is made.
  const SQL = await initSqlJs(); const db = new SQL.Database();
  db.run('CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.run('INSERT INTO metadata VALUES (?, ?)', ['settings', JSON.stringify({ enabled: false, contextEnabled: false, telegramEnabled: false })]);
  await writeFile(join(home, 'circe/memory.sqlite'), db.export()); db.close();
  const launcher = join(home, 'hermes');
  await writeFile(launcher, `#!${process.execPath}\nrequire(${JSON.stringify(join(root, 'test/fake/cron-hermes.cjs'))});\n`, { mode: 0o700 });
  const job = (id, overrides = {}) => ({ id, name: id, state: 'scheduled', schedule: { display: 'Every day at 9am' },
    next_run_at: new Date(Date.now() + 86400_000).toISOString(), last_run_at: '2026-10-12T13:00:00Z',
    last_status: 'ok', failure_streak: 0, ...overrides });
  await writeFile(cronPath, JSON.stringify({ jobs: [job('Healthy'), job('Failed', { last_status: 'error', last_error: '<img src=x onerror=alert(1)>', failure_streak: 2, prompt: '<script>private instructions</script>' }),
    job('Overdue', { next_run_at: '2020-01-01T00:00:00Z' }), job('Paused', { enabled: false, paused_reason: 'Owner paused it' })] }));
  app = await electron.launch({ executablePath: require('electron'), args: [join(root, 'test/fake/cron-electron.cjs')],
    env: { ...process.env, HERMES_HOME: home, CIRCE_HERMES_BIN: launcher, CIRCE_FREEHAND_BIN: launcher, CIRCE_SMOKE_ENTRY: join(root, 'out/main/index.js') }, timeout: 30_000 });
  let page = await app.firstWindow();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('#cron-button:not([hidden])');
  const waitText = text => page.waitForFunction(text => document.querySelector('#cron-panel').textContent.includes(text), text);
  const reads = () => app.evaluate(() => global.__cronSmoke.reads);
  const release = () => app.evaluate(() => { global.__cronSmoke.hold = false; global.__cronSmoke.release?.(); });
  await app.evaluate(() => { global.__cronSmoke.hold = true; });
  await page.click('#cron-button'); await waitText('Loading cron jobs');
  await release(); await waitText('4 jobs'); checks.push('loading and populated state');
  assert.deepEqual(await page.locator('.cron-job h3').allTextContents(), ['Failed', 'Overdue', 'Healthy', 'Paused']);
  await page.locator('.cron-job').first().locator('summary').click();
  assert.match(await page.locator('#cron-panel').textContent(), /<script>private instructions<\/script>/);
  assert.equal(await page.locator('#cron-panel script, #cron-panel img').count(), 0);
  checks.push('failure/overdue ordering, paused details, literal instructions/errors');
  await mkdir(join(root, '.superpowers/cron-evidence'), { recursive: true });
  await writeFile(cronPath, JSON.stringify({ jobs: [job('Morning briefing', { last_status: 'error', last_error: 'Provider authentication expired', failure_streak: 2, prompt: 'Summarize the synthetic daily news.' }), job('Weekly summary', { next_run_at: '2020-01-01T00:00:00Z' })] }));
  await page.getByRole('button', { name: 'Refresh', exact: true }).click(); await waitText('2 jobs');
  await page.evaluate(() => { document.querySelector('#cron-panel').scrollTop = 0; });
  await page.screenshot({ path: join(root, '.superpowers/cron-evidence/populated.png') });
  await writeFile(cronPath, '{bad'); await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await waitText('Could not read cron jobs'); checks.push('malformed store error');
  await writeFile(cronPath, '{"jobs":[]}'); await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await waitText('No cron jobs found'); checks.push('empty state and manual refresh');
  await page.screenshot({ path: join(root, '.superpowers/cron-evidence/empty.png') });
  await page.getByRole('button', { name: 'Close cron jobs', exact: true }).click();
  await page.fill('#input', 'A preserved draft'); await page.click('#cron-button');
  await page.locator('#tab-list .tab-select').first().click();
  assert.equal(await page.inputValue('#input'), 'A preserved draft');
  await page.fill('#input', 'Synthetic chat'); await page.click('#send');
  await page.waitForFunction(() => document.querySelector('#log').textContent.includes('Synthetic reply started'));
  await page.click('#cron-button'); await page.locator('#tab-list .tab-select').first().click();
  await page.waitForFunction(() => document.querySelector('#log').textContent.includes('Synthetic reply complete'));
  assert.equal(await page.locator('#cron-panel').isVisible(), false);
  checks.push('draft preservation and return to a streaming chat');
  await page.click('#cron-button'); await page.click('#new-tab');
  assert.equal(await page.locator('#cron-panel').isVisible(), false);
  await page.waitForFunction(() => document.querySelectorAll('#tab-list .tab-select').length >= 3);
  await page.locator('#tab-list .tab-select').first().click();
  await page.waitForFunction(() => document.querySelector('#tab-list .tab-select').getAttribute('aria-selected') === 'true');
  checks.push('new conversation leaves inspector and existing conversation remains selectable');
  // Install a virtual renderer clock, then reload so the inspector's interval is registered with it.
  await page.clock.install(); await page.reload();
  await page.evaluate(() => window.circe.newTab());
  await page.waitForSelector('#cron-button:not([hidden])');
  await page.click('#cron-button'); await waitText('No cron jobs found');
  let before = await reads(); await page.clock.runFor(30_001);
  await page.waitForFunction(() => !document.querySelector('.cron-heading button').disabled);
  assert.equal(await reads(), before + 1);
  // A hidden document must never poll; a visibility event also describes the production transition.
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }));
  before = await reads(); await page.clock.runFor(60_001); assert.equal(await reads(), before);
  await page.evaluate(() => delete document.hidden);
  await page.getByRole('button', { name: 'Close cron jobs', exact: true }).click();
  before = await reads(); await page.clock.runFor(60_001); assert.equal(await reads(), before);
  checks.push('visible-only polling and close lifecycle');
  // Exercise the actual chooser and registry transition, using only the synthetic runtime.
  await app.evaluate(({ dialog }) => { global.__oldDialog = dialog.showMessageBox; dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  await page.click('#cron-button'); await page.click('#model-picker');
  const replacement = app.waitForEvent('window');
  await page.click('#harness');
  page = await replacement;
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector('#harness').textContent.includes('FreeHand'));
  assert.equal(await page.locator('#cron-button').isVisible(), false);
  assert.equal(await page.locator('#cron-panel').isVisible(), false);
  assert.equal(await page.locator('#cron-panel .cron-job').count(), 0);
  const denial = await page.evaluate(async () => { try { await window.circe.cronJobs(); return ''; } catch (e) { return e.message; } });
  assert.match(denial, /only for Hermes/);
  await page.clock.install();
  before = await reads(); await page.clock.runFor(60_001); assert.equal(await reads(), before);
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = global.__oldDialog; });
  checks.push('FreeHand hides/closes inspector and IPC denies reads');
  const unknownDenial = await app.evaluate(async ({ BrowserWindow }, preload) => {
    const unknown = new BrowserWindow({ show: false, webPreferences: { preload, contextIsolation: true, sandbox: true } });
    try {
      await unknown.loadURL('data:text/html,<p>Synthetic unknown window</p>');
      return await unknown.webContents.executeJavaScript(`(async () => { try { await window.circe.cronJobs(); return ''; } catch (e) { return e.message; } })()`);
    } finally { unknown.close(); }
  }, join(root, 'out/preload/tile.js'));
  assert.match(unknownDenial, /Unknown agent tile/); assert.equal(await reads(), before);
  checks.push('unregistered window IPC denial');
  assert.equal(await readFile(join(home, 'SOUL.md'), 'utf8'), persona);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: checks, sandbox: home, rendererErrors: errors }, null, 2));
} finally {
  if (app) await app.close();
  await rm(home, { recursive: true, force: true });
}
