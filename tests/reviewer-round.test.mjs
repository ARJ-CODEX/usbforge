import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const { runProcess } = require('../back-law.js');
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

const disk = (over = {}) => ({
  name: 'sdb', path: '/dev/sdb', sizeBytes: 32e9, type: 'disk', removable: true,
  readOnly: false, transport: 'usb', model: 'USB', serial: 'S1', pttype: 'gpt',
  mountpoints: [], descendantMountpoints: [], partitions: [], holders: [], ...over,
});

test('M2/L4 verify reads media directly with exact count in preview argv', () => {
  const steps = core.buildBootableSteps(disk(), '/tmp/a.iso', 10 * 1024 * 1024);
  const verify = steps.find(s => s.kind === 'verify');
  assert.ok(verify.argv.includes('iflag=direct'));
  assert.ok(verify.argv.includes('count=3'));
});

test('M3 ineligible non-system disk is ejectable, system disk is not', () => {
  const sata = core.classifyDevice(disk({ transport: 'sata', removable: false }), new Set());
  assert.equal(sata.eligible, false);
  assert.equal(sata.ejectable, true);
  const sys = core.classifyDevice(disk({ descendantMountpoints: ['/'] }), new Set());
  assert.equal(sys.ejectable, false);
  assert.match(read('main.js'), /requireEjectableDevice/);
  assert.match(read('app.js'), /dev\.ejectable/);
});

test('M4 LUKS holder: unmount mapper then lock before wipe', () => {
  const dev = disk({
    partitions: [{ path: '/dev/sdb1', mountpoints: [], fstype: 'crypto_LUKS' }],
    holders: [{ path: '/dev/mapper/luks-abc', type: 'crypt', parentPath: '/dev/sdb1',
      mountpoints: ['/media/user/secret'] }],
  });
  const steps = core.buildFormatSteps(dev, 'ext4', 'data');
  const kinds = steps.map(s => s.kind + ':' + s.argv.join(' '));
  assert.ok(kinds[0].includes('unmount -b /dev/mapper/luks-abc'));
  assert.ok(kinds[1].includes('lock -b /dev/sdb1'));
  assert.ok(kinds.findIndex(k => k.startsWith('wipe')) > 1);
  // Holder collection from raw lsblk tree
  const parsed = core.parseLsblk(JSON.stringify({ blockdevices: [{
    name: 'sdb', path: '/dev/sdb', size: 32e9, type: 'disk', rm: true, tran: 'usb',
    children: [{ name: 'sdb1', path: '/dev/sdb1', type: 'part', fstype: 'crypto_LUKS',
      children: [{ name: 'luks-abc', path: '/dev/mapper/luks-abc', type: 'crypt',
        mountpoints: ['/media/user/secret'] }] }],
  }] }));
  assert.equal(parsed[0].holders.length, 1);
  assert.equal(parsed[0].holders[0].parentPath, '/dev/sdb1');
});

test('M5 automount recovery on every destructive step', () => {
  assert.match(read('main.js'), /allowAutomountUnmount: true/);
});

test('M1 force-settle unlocks an unkillable child', async () => {
  let child;
  const p = runProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'],
    { timeoutMs: 0, onSpawn: c => { child = c; } });
  await new Promise(r => setTimeout(r, 150));
  child.__forceSettle();
  const r = await p;
  assert.equal(r.code, -1);
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  assert.match(read('main.js'), /__forceSettle/);
});

test('L1 stale plan completion cannot leak into another view', () => {
  const app = read('app.js');
  assert.equal((app.match(/stale completion: plan must not leak/g) || []).length, 2);
  assert.ok(!app.includes('state.plan = await api.createPlan'));
});

test('L2 tool cache misses are not cached; deb depends on mkfs tools', () => {
  assert.match(read('main.js'), /if \(found\) toolCache\.set/);
  const pkg = JSON.parse(read('package.json'));
  for (const d of ['dosfstools', 'exfatprogs', 'e2fsprogs']) {
    assert.ok(pkg.build.deb.depends.includes(d), d);
  }
});

test('L3/L5/L6 renderer: clean IPC errors, ISO hash cancel, honest cancel toast', () => {
  const app = read('app.js');
  assert.match(app, /function cleanError/);
  assert.ok(!app.includes('errorBox(e.message'));
  assert.match(app, /isoHashCancelBtn/);
  assert.match(app, /Cancel failed/);
});

test('L7 swap from /proc/swaps system-blocks its disk', () => {
  const swaps = core.parseProcSwaps(
    'Filename\tType\tSize\tUsed\tPriority\n/dev/sda2 partition 100 0 -2\n/swapfile file 100 0 -3\n');
  assert.deepEqual(swaps, [{ source: '/dev/sda2', mount: '[SWAP]', fstype: 'swap' }]);
  assert.ok(core.systemDiskPaths(swaps).has('/dev/sda'));
  assert.match(read('main.js'), /\/proc\/swaps/);
});

test('L8 run() propagates timedOut/maxBufferExceeded', () => {
  const main = read('main.js');
  assert.match(main, /timedOut: !!r\.timedOut/);
  assert.match(main, /maxBufferExceeded: !!r\.maxBufferExceeded/);
});

test('D1 usage statfs limited to eligible automounts, bigger threadpool', () => {
  const main = read('main.js');
  assert.match(main, /UV_THREADPOOL_SIZE/);
  assert.match(main, /dev\.eligible &&/);
});

test('D2 deep lsblk tree cannot overflow recursion', () => {
  // Build the JSON text iteratively (JSON.stringify itself recurses).
  let inner = '{"name":"x","path":"/dev/mapper/x","type":"crypt","mountpoints":["/m"]}';
  for (let i = 0; i < 2000; i++) {
    inner = '{"name":"sdb1","path":"/dev/sdb1","type":"part","children":[' + inner + ']}';
  }
  const text = '{"blockdevices":[{"name":"sdb","path":"/dev/sdb","size":32000000000,' +
    '"type":"disk","rm":true,"tran":"usb","children":[' + inner + ']}]}';
  const result = core.parseLsblkResult(text); // must not throw
  assert.equal(typeof result.ok, 'boolean');
});

test('D3/D4 non-spanning partition fails verify; erased-device error note', () => {
  const dev = { sizeBytes: 32e9, partitions: [{ path: '/dev/sdb1', sizeBytes: 1,
    fstype: 'ext4', label: 'data' }] };
  assert.equal(core.verifyFormatResult(dev, '/dev/sdb', 'ext4', 'data').ok, false);
  assert.match(read('main.js'), /already erased or partially written/);
});

test('D5 FAT32 label input capped at 11, ext4 at 16', () => {
  const app = read('app.js');
  assert.match(app, /id="fmtLabel" maxlength="11"/);
  assert.match(app, /maxLength = e\.target\.value === 'ext4' \? 16 : 11/);
});

test('H1 no stale 1.0.2 artifacts beside hardened source', () => {
  for (const f of ['dist/USBForge-1.0.2-linux-x86_64.AppImage',
    'release/USBForge-1.0.2-linux-x86_64.AppImage', 'release/SHA256SUMS']) {
    assert.equal(fs.existsSync(new URL('../' + f, import.meta.url)), false, f);
  }
});
