// Second self bug-hunt regression tests by A.R.J (2026-12-26, before review).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const core = require('../core.js');
const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

const usbDev = over => ({
  name: 'sdb', path: '/dev/sdb', sizeBytes: 8e9, type: 'disk', removable: true,
  readOnly: false, transport: 'usb', model: 'Stick', serial: 'S1',
  mountpoints: [], descendantMountpoints: [], partitions: [], ...over,
});

test('mount below a system directory blocks the disk', () => {
  for (const mount of ['/var/lib/docker', '/home/user', '/boot/efi/EFI', '/usr/local']) {
    const dev = core.classifyDevice(usbDev({
      descendantMountpoints: [mount],
      partitions: [{ path: '/dev/sdb1', mountpoints: [mount] }],
    }), new Set());
    assert.equal(dev.eligible, false, mount);
  }
  assert.deepEqual(
    [...core.systemDiskPaths([{ source: '/dev/sdb1', mount: '/var/lib/docker', fstype: 'ext4' }])],
    ['/dev/sdb']);
  // A normal removable mount stays eligible.
  assert.equal(core.classifyDevice(usbDev({
    descendantMountpoints: ['/media/user/USB'],
    partitions: [{ path: '/dev/sdb1', mountpoints: ['/media/user/USB'] }],
  }), new Set()).eligible, true);
});

test('exFAT label limit counts UTF-16 code units, bidi controls rejected', () => {
  assert.equal(core.validateLabel('exfat', '😀'.repeat(11)).ok, false);
  assert.equal(core.validateLabel('exfat', '😀'.repeat(5) + 'a').ok, true);
  assert.equal(core.validateLabel('ext4', 'a\u202Eb').ok, false);
  assert.equal(core.sanitizeText('Safe\u202Eevil\u2066x'), 'Safeevilx');
});

test('device and partition names derive from the path, not lsblk name', () => {
  const devs = core.parseLsblk(JSON.stringify({ blockdevices: [{
    name: 'sda', path: '/dev/sdb', size: 8e9, type: 'disk', rm: true, tran: 'usb',
    children: [{ name: 'sda1', path: '/dev/sdb1', type: 'part', size: 8e9, mountpoints: [] }],
  }] }));
  assert.equal(devs[0].name, 'sdb');
  assert.equal(devs[0].partitions[0].name, 'sdb1');
});

test('format verification: exact label case and partition spans device', () => {
  const mk = (label, sizeBytes) => ({ sizeBytes: 8e9, partitions: [
    { path: '/dev/sdb1', fstype: 'ext4', label, sizeBytes }] });
  assert.equal(core.verifyFormatResult(mk('data', 8e9 - 2e6), '/dev/sdb', 'ext4', 'Data').ok, false);
  assert.equal(core.verifyFormatResult(mk('Data', 1024), '/dev/sdb', 'ext4', 'Data').ok, false);
  assert.equal(core.verifyFormatResult(mk('Data', 8e9 - 2e6), '/dev/sdb', 'ext4', 'Data').ok, true);
  const fat = { sizeBytes: 8e9, partitions: [
    { path: '/dev/sdb1', fstype: 'vfat', label: 'USB', sizeBytes: 8e9 - 2e6 }] };
  assert.equal(core.verifyFormatResult(fat, '/dev/sdb', 'fat32', 'USB').ok, true);
});

test('ISO stored on the target device mount is detected', () => {
  const dev = usbDev({ descendantMountpoints: ['/media/user/USB'],
    partitions: [{ path: '/dev/sdb1', mountpoints: ['/media/user/USB'] }] });
  assert.equal(core.isoOnDeviceMount(dev, '/media/user/USB/img.iso'), true);
  assert.equal(core.isoOnDeviceMount(dev, '/media/user/USB2/img.iso'), false);
  assert.equal(core.isoOnDeviceMount(dev, '/home/user/img.iso'), false);
  const main = read('main.js');
  assert.match(main, /isoOnDeviceMount\(dev, isoPath\)/);
  assert.match(main, /stored on the target device itself/);
});

test('main: hash honesty on both engines, ISO inode/ctime pin, C.UTF-8 tools', () => {
  const main = read('main.js');
  // Rust-helper branch re-stats before returning, like the Node fallback.
  assert.match(main, /after\.ino !== st\.ino/);
  assert.match(main, /st\.ctimeMs !== inspected\.ctimeMs/);
  assert.match(main, /st\.ctimeMs !== plan\.params\.isoCtimeMs/);
  assert.match(main, /env\.LC_ALL = 'C\.UTF-8'/);
  assert.match(main, /statfs timeout/);
  assert.match(main, /while \(plans\.size > 20\)/);
});

test('renderer: busy guard on plan buttons, stale completion cannot wipe new plan', () => {
  const app = read('app.js');
  assert.match(app, /btn\.disabled \|\| state\.busy/);
  assert.match(app, /if \(state\.plan === plan\) state\.plan = null;/);
  assert.match(app, /ext4: up to 16 bytes/);
  const css = read('style.css');
  assert.match(css, /content-visibility:auto/);
  assert.doesNotMatch(css, /backdrop-filter/);
});
