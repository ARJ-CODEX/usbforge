// Similar-bug audit regression tests by A.R.J (2026-12-17).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { runProcess } = require('../back-law.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const GRANDCHILD = "const {spawn}=require('child_process');" +
  "const g=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'inherit'});" +
  "g.unref(); console.log('GPID '+g.pid);";
async function assertDead(pid) {
  for (let i = 0; i < 30; i++) {
    try { process.kill(pid, 0); } catch { return; }
    await sleep(100);
  }
  assert.fail('grandchild ' + pid + ' still alive (orphaned)');
}
function gpid(out) { const m = String(out).match(/GPID (\d+)/); assert.ok(m, out); return Number(m[1]); }

test('runner settles on exit and group-kills pipe-holding grandchild', async () => {
  const started = Date.now();
  const r = await runProcess(process.execPath, ['-e', GRANDCHILD], { timeoutMs: 10000 });
  assert.ok(Date.now() - started < 5000, 'must not hang on close');
  assert.equal(r.code, 0);
  await assertDead(gpid(r.out));
});
test('runner timeout escalates to whole group and always settles', async () => {
  const script = "process.on('SIGTERM',()=>{});" + GRANDCHILD + "setTimeout(()=>{},30000);";
  const started = Date.now();
  const r = await runProcess(process.execPath, ['-e', script], { timeoutMs: 4000 });
  assert.ok(Date.now() - started < 9000);
  assert.equal(r.timedOut, true);
  await assertDead(gpid(r.out));
});
test('path guard: /proc /sys /dev and symlink escapes are forbidden', async () => {
  for (const p of ['/proc/version', '/sys/class/drm', '/dev/sda', '/dev/null', 'relative', ''])
    assert.equal(core.isForbiddenSystemPath(p), true, p);
  assert.equal(core.isForbiddenSystemPath('/home/user/image.iso'), false);
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'usbforge-guard-'));
  const link = path.join(dir, 'trap.iso');
  await fsp.symlink('/proc/version', link);
  const real = await fsp.realpath(link);
  assert.equal(core.isForbiddenSystemPath(real), true, 'symlink into /proc caught after realpath');
  const dotdot = path.resolve(dir, '..', '..', 'proc', 'version');
  assert.equal(core.isForbiddenSystemPath(dotdot), true);
});
test('format verification checks every partition, label required', () => {
  const good = { partitions: [{ path: '/dev/sdb1', fstype: 'vfat', label: 'USB' }] };
  assert.equal(core.verifyFormatResult(good, '/dev/sdb', 'fat32', 'USB').ok, true);
  const extra = { partitions: [...good.partitions, { path: '/dev/sdb2', fstype: 'ext4', label: 'X' }] };
  assert.equal(core.verifyFormatResult(extra, '/dev/sdb', 'fat32', 'USB').ok, false, 'extra partition fails');
  const noLabel = { partitions: [{ path: '/dev/sdb1', fstype: 'vfat', label: '' }] };
  assert.equal(core.verifyFormatResult(noLabel, '/dev/sdb', 'fat32', 'USB').ok, false, 'missing label fails');
  const wrongNode = { partitions: [{ path: '/dev/sdc1', fstype: 'vfat', label: 'USB' }] };
  assert.equal(core.verifyFormatResult(wrongNode, '/dev/sdb', 'fat32', 'USB').ok, false);
});
test('CSP: style-src self kept, no inline style attributes', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  assert.match(html, /style-src 'self'/);
  assert.doesNotMatch(app + html, /style="/, 'inline style attributes are blocked by CSP');
  assert.match(css, /\.toolbar-spaced\{margin-top:14px\}/);
  assert.match(app, /fill\.style\.width/, 'progress width via CSSOM (allowed under CSP)');
});
test('job slot is claimed synchronously before awaits', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.match(main, /function claimJob/);
  assert.ok((main.match(/claimJob\(/g) || []).length >= 5, 'execute/eject/inspect/hash claim first');
  assert.doesNotMatch(main, /\.unref\(\)/, 'no unref timer can lose a SIGKILL escalation');
});

test('read-only listing cannot overwrite the job child record', () => {
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.match(main, /if \(trackJob && activeJob\) activeJob\.child = child/);
  assert.ok((main.match(/trackJob: true/g) || []).length >= 5,
    'hash/verify/steps/eject runs are job-owned');
  assert.doesNotMatch(main, /run\(\['lsblk'[^)]*trackJob/,
    'lsblk listing is not job-owned');
});
