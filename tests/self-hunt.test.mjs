// Self bug-hunt regression tests by A.R.J (2026-12-25, before review).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { runProcess } = require('../back-law.js');
const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('utf8: multi-byte output split byte-by-byte survives stdout and stderr', async () => {
  const script = 'const b=Buffer.from("label=USB-é€中😀 END","utf8");' +
    'let i=0;const t=setInterval(()=>{if(i>=b.length){clearInterval(t);' +
    'process.stderr.write(Buffer.from("err-é€中","utf8").subarray(0,4));' +
    'setTimeout(()=>process.stderr.write(Buffer.from("err-é€中","utf8").subarray(4)),20);return}' +
    'process.stdout.write(b.subarray(i,i+1));i++},2)';
  const r = await runProcess(process.execPath, ['-e', script], { timeoutMs: 10000 });
  assert.equal(r.code, 0);
  assert.equal(r.out, 'label=USB-é€中😀 END');
  assert.equal(r.err, 'err-é€中');
  assert.ok(!r.out.includes('�') && !r.err.includes('�'));
});

test('nested LUKS/LVM child holding root blocks the USB disk', () => {
  const json = JSON.stringify({ blockdevices: [{
    name: 'sdb', path: '/dev/sdb', size: 32e9, type: 'disk', rm: true,
    ro: false, tran: 'usb', model: 'Stick', serial: 'S1',
    children: [{ name: 'sdb1', path: '/dev/sdb1', size: 31e9, type: 'part',
      mountpoints: [], children: [{ name: 'root', path: '/dev/mapper/root',
        type: 'crypt', mountpoints: ['/'] }] }],
  }] });
  const devs = core.classifyDevices(core.parseLsblk(json),
    core.parseProcMounts('/dev/mapper/root / ext4 rw 0 0'));
  assert.equal(devs[0].eligible, false);
  assert.ok(devs[0].blockReasons.some(r => /running system/.test(r)));
});

test('unmount steps refuse a partition path belonging to another disk', () => {
  const dev = { path: '/dev/sdb', mountpoints: [],
    partitions: [{ path: '/dev/nvme0n1p2', mountpoints: ['/media/x'] },
      { path: '/dev/sdb1', mountpoints: ['/media/usb'] }] };
  const steps = core.unmountSteps(dev);
  assert.deepEqual(steps.map(s => s.argv[3]), ['/dev/sdb1']);
});

test('unknown transport fails closed even when removable', () => {
  const json = JSON.stringify({ blockdevices: [{
    name: 'sdb', path: '/dev/sdb', size: 32e9, type: 'disk', rm: true,
    ro: false, tran: null, model: '?', serial: 'S' }] });
  const devs = core.classifyDevices(core.parseLsblk(json), []);
  assert.equal(devs[0].eligible, false);
});

test('label limits match the real filesystem fields', () => {
  assert.equal(core.validateLabel('exfat', '12345678901').ok, true);
  assert.equal(core.validateLabel('exfat', '123456789012').ok, false,
    'exFAT label field holds 11 characters, not 15');
  assert.equal(core.validateLabel('ext4', 'é'.repeat(8)).ok, true, '16 bytes');
  assert.equal(core.validateLabel('ext4', 'é'.repeat(9)).ok, false, '18 bytes');
  assert.equal(core.validateLabel('ext4', '-F').ok, false, 'option-like label');
  assert.equal(core.validateLabel('fat32', '-USB').ok, false);
});

test('sanitizeText never leaves a lone surrogate at the cap', () => {
  const out = core.sanitizeText('😀'.repeat(100), 5);
  assert.equal([...out].length, 5);
  assert.ok(!/[\uD800-\uDBFF]$/.test(out));
});

test('lsblk caps are disclosed and truncated partitions fail verification', () => {
  const many = { blockdevices: Array.from({ length: 200 }, (_, i) => ({
    name: 'sd' + i, path: '/dev/sd' + i, size: 32e9, type: 'disk',
    rm: true, tran: 'usb' })) };
  const parsed = core.parseLsblkResult(JSON.stringify(many));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.devices.length, core.MAX_DEVICES);
  assert.equal(core.parseLsblkResult('not json').ok, false);
  assert.equal(core.parseLsblkResult('{}').ok, false);
  const v = core.verifyFormatResult(
    { partitionsTruncated: true, partitions: [] }, '/dev/sdb', 'fat32', 'USB');
  assert.equal(v.ok, false);
});

test('main: trusted tool dirs, absolute pkexec helpers, clean child env', () => {
  const main = read('main.js');
  assert.match(main, /TRUSTED_TOOL_DIRS = \['\/usr\/sbin'/);
  assert.doesNotMatch(main, /process\.env\.PATH \|\| ''\)\.split/,
    'inherited PATH must never resolve tools');
  assert.match(main, /function resolveStepArgv/);
  assert.match(main, /\['pkexec', helper, \.\.\.argv\.slice\(2\)\]/);
  assert.match(main, /LD_\|DYLD_/);
  assert.match(main, /env\.PATH = TRUSTED_TOOL_DIRS\.join\(':'\)/);
});

test('main: identity/mount re-pin and ISO re-stat before destructive steps', () => {
  const main = read('main.js');
  assert.match(main, /async function repinDevice/);
  assert.match(main, /\['wipe', 'partition', 'mkfs', 'write'\]\.includes\(step\.kind\)/);
  assert.match(main, /st\.mtimeMs !== plan\.params\.isoMtimeMs/);
  assert.match(main, /still mounted at/);
  assert.match(main, /changed while it was being hashed/);
});

test('main: IPC guard pins the exact index document and main frame', () => {
  const main = read('main.js');
  assert.match(main, /frame !== event\.sender\.mainFrame/);
  assert.match(main, /frame\.url !== INDEX_URL/);
  assert.match(main, /will-attach-webview/);
  assert.match(main, /setPermissionRequestHandler/);
});

test('renderer: stale-view guard, consumed plan, honest clipboard, focus trap', () => {
  const app = read('app.js');
  assert.match(app, /let viewGen = 0/);
  assert.match(app, /if \(gen !== viewGen\) return;/);
  assert.match(app, /let consumed = false/);
  assert.match(app, /Copy failed\. Select the hash/);
  assert.doesNotMatch(app, /writeText\(currentHash\)\.catch\(\(\) => \{\}\);\s*toast\('SHA-256 copied\.'\)/);
  assert.match(app, /e\.key === 'Tab'/);
  assert.match(app, /previouslyFocused\.focus\(\)/);
});

test('public docs carry no not-tested warnings', () => {
  for (const f of ['README.md', 'GUIDE.md', 'RELEASE_NOTES.md', 'guide.js']) {
    assert.doesNotMatch(read(f), /not\** tested|NOT TESTED|Honest limits/i, f);
  }
});
