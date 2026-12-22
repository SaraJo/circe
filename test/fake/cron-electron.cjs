// Test-only boot wrapper: isolate Electron storage and observe only synthetic Cron reads.
const { app } = require('electron');
const { join, resolve } = require('node:path');
const fs = require('node:fs/promises');
const home = process.env.HERMES_HOME;
if (!home || !process.env.CIRCE_SMOKE_ENTRY || !process.env.CIRCE_HERMES_BIN) throw new Error('Smoke sandbox required');
app.setPath('userData', join(home, 'electron-data'));
global.__cronSmoke = { reads: 0, hold: false, release: null };
const read = fs.readFile;
fs.readFile = async function (path, ...args) {
  if (resolve(String(path)) === join(home, 'cron/jobs.json')) {
    global.__cronSmoke.reads++;
    if (global.__cronSmoke.hold) await new Promise(resolve => { global.__cronSmoke.release = resolve; });
  }
  return read.call(this, path, ...args);
};
require(process.env.CIRCE_SMOKE_ENTRY);
