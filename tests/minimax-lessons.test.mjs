// GameBoostForge MiniMax-lesson regression tests by A.R.J (2026-12-17).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { runProcess, killProcessGroup } = require('../back-law.js');
const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function assertDead(pid) {
  for (let i = 0; i < 60; i++) {
    try { process.kill(pid, 0); } catch { return; }
    await sleep(50);
  }
  assert.fail(`grandchild ${pid} is still alive (orphaned)`);
}

test('cap honesty: output cap kills the child and is reported, never silent', async () => {
  const r = await runProcess(process.execPath,
    ['-e', 'process.stdout.write("x".repeat(200000)); setTimeout(()=>{},30000);'],
    { timeoutMs: 10000, maxBuffer: 1000 });
  assert.equal(r.maxBufferExceeded, true);
  assert.equal(r.code, -1);
});

test('cancel path: group kill settles the runner and kills the grandchild', async () => {
  let child = null;
  const script = "const {spawn}=require('child_process');" +
    "const g=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'inherit'});" +
    "console.log('GPID '+g.pid); setTimeout(()=>{},30000);";
  let seen = '';
  const pending = runProcess(process.execPath, ['-e', script],
    { timeoutMs: 20000, onSpawn: c => { child = c; },
      onStdout: d => { seen += d; } });
  for (let i = 0; i < 250 && !/GPID \d+/.test(seen); i++) await sleep(20);
  assert.ok(child);
  assert.match(seen, /GPID \d+/, 'grandchild started');
  killProcessGroup(child, 'SIGTERM');
  const r = await pending;
  const m = seen.match(/GPID (\d+)/);
  assert.ok(m, r.out);
  await assertDead(Number(m[1]));
});

test('partial read-back: format verification rejects 300 partitions, not just partition 1', () => {
  const partitions = Array.from({ length: 300 }, (_, i) => ({
    path: `/dev/sdb${i + 1}`, fstype: 'vfat', label: 'USB',
  }));
  const v = core.verifyFormatResult({ partitions }, '/dev/sdb', 'fat32', 'USB');
  assert.equal(v.ok, false);
  assert.match(v.error, /found 300/);
  assert.equal(core.verifyFormatResult(
    { partitions: [{ path: '/dev/sdb1', fstype: 'vfat', label: 'usb' }] },
    '/dev/sdb', 'fat32', 'USB').ok, true, 'label compare is case-insensitive');
  assert.equal(core.verifyFormatResult(null, '/dev/sdb', 'fat32', 'USB').ok, false,
    'missing device fails closed');
});

test('bootable read-back: hashed byte count must equal the ISO size exactly (static)', () => {
  const main = read('main.js');
  assert.match(main, /hashStdoutLimit: plan\.params\.isoSize/);
  assert.match(main, /r\.hashedBytes !== plan\.params\.isoSize/,
    'a short/partial read-back fails verification');
  assert.match(main, /checksumsEqual\(r\.stdoutHash, plan\.params\.isoSha256\)/);
});

test('busy/timer: cancel escalation timer exists and nothing is unref’d', () => {
  const main = read('main.js');
  assert.match(main, /setTimeout\(\(\) => killProcessGroup\(child, 'SIGKILL'\), 3000\)/,
    'cancel escalates to SIGKILL for the whole group');
  for (const f of ['app.js', 'main.js', 'core.js', 'back-law.js'])
    assert.doesNotMatch(read(f), /\.unref\(\)/, `${f}: no unref timer`);
  const app = read('app.js');
  assert.match(app, /if \(state\.busy\) \{[\s\S]{0,200}Cancel the running USB operation/,
    'leaving mid-job asks first instead of silently abandoning it');
});

test('focus: progress updates fill/label in place, never re-renders the form', () => {
  const app = read('app.js');
  const onProgress = app.slice(app.indexOf('api.onProgress'));
  const body = onProgress.slice(0, onProgress.indexOf('\n});'));
  assert.match(body, /fill\.style\.width/);
  assert.doesNotMatch(body, /innerHTML|render\(\)/,
    'progress ticks must not destroy the focused confirm controls');
});
