import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../core.js');
const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = fs.readFileSync(path.join(here, '..', 'fixtures', 'lsblk-mixed.json'), 'utf8');
const mountsText = fs.readFileSync(path.join(here, '..', 'fixtures', 'proc-mounts.txt'), 'utf8');
const devices = core.classifyDevices(core.parseLsblk(fixture), core.parseProcMounts(mountsText));
const byPath = p => devices.find(d => d.path === p);

test('only removable USB/SD disks are eligible', () => {
  assert.equal(byPath('/dev/sdb').eligible, true);
  assert.equal(byPath('/dev/sdc').eligible, true);
  assert.equal(byPath('/dev/mmcblk0').eligible, true);
});

test('system disk trap: internal NVMe with root/home/boot is blocked', () => {
  const d = byPath('/dev/nvme0n1');
  assert.equal(d.eligible, false);
  assert.ok(d.blockReasons.some(r => /running system/.test(r)));
  assert.ok(d.blockReasons.some(r => /Not removable/.test(r)));
});

test('internal SATA disk is blocked even when mounted as data', () => {
  assert.equal(byPath('/dev/sda').eligible, false);
});

test('USB enclosure reporting rm=false is blocked (fail closed)', () => {
  const d = byPath('/dev/sde');
  assert.equal(d.eligible, false);
  assert.ok(d.blockReasons.some(r => /Not removable/.test(r)));
});

test('removable USB holding root mount is permanently blocked', () => {
  const d = byPath('/dev/sdf');
  assert.equal(d.eligible, false);
  assert.ok(d.blockReasons.some(r => /running system/.test(r)));
});

test('read-only removable device is blocked', () => {
  assert.equal(byPath('/dev/sdd').eligible, false);
});

test('loop and virtio devices never appear as disks/targets', () => {
  assert.equal(byPath('/dev/loop0'), undefined);
  assert.equal(byPath('/dev/vda').eligible, false);
});

test('hostile model/label strings are sanitized and escaped', () => {
  const d = byPath('/dev/sdc');
  assert.ok(!d.model.includes('\u001b'));
  const escaped = core.escHtml(d.model) + core.escHtml(d.partitions[0].label);
  assert.ok(!escaped.includes('<script>'));
  assert.ok(!escaped.includes('<img'));
  assert.ok(escaped.includes('&lt;script&gt;'));
});

test('device path validation is strict', () => {
  for (const ok of ['/dev/sdb', '/dev/sdaa', '/dev/nvme1n1', '/dev/mmcblk0']) {
    assert.equal(core.isDevicePath(ok), true, ok);
  }
  for (const bad of ['/dev/sdb1', '/dev/loop0', '/dev/vda', '/dev/sdb;rm', '../sdb',
    '/dev/sd', '/dev/nvme0', '/dev/mapper/root', 'sdb', '/dev/SDB', '/dev/sdb ',
    '/dev/sdb\n', '', null, 42]) {
    assert.equal(core.isDevicePath(bad), false, String(bad));
  }
});

test('partition path derivation', () => {
  assert.equal(core.partitionPath('/dev/sdb'), '/dev/sdb1');
  assert.equal(core.partitionPath('/dev/nvme1n1'), '/dev/nvme1n1p1');
  assert.equal(core.partitionPath('/dev/mmcblk0'), '/dev/mmcblk0p1');
  assert.equal(core.partitionPath('/dev/loop0'), null);
});

test('parent disk derivation', () => {
  assert.equal(core.parentDiskPath('/dev/sdb12'), '/dev/sdb');
  assert.equal(core.parentDiskPath('/dev/nvme0n1p2'), '/dev/nvme0n1');
  assert.equal(core.parentDiskPath('/dev/mmcblk0p1'), '/dev/mmcblk0');
  assert.equal(core.parentDiskPath('/dev/mapper/root'), null);
});

test('system disk set from mounts includes root and swap parents', () => {
  const sys = core.systemDiskPaths(core.parseProcMounts(mountsText));
  assert.ok(sys.has('/dev/nvme0n1'));
  assert.ok(sys.has('/dev/sda')); // swap partition parent
  assert.ok(!sys.has('/dev/sdb'));
});

test('identity check catches replug/device-node reuse', () => {
  const a = { path: '/dev/sdb', sizeBytes: 100, serial: 'A', model: 'M' };
  assert.equal(core.sameDeviceIdentity(a, { ...a }), true);
  assert.equal(core.sameDeviceIdentity(a, { ...a, serial: 'B' }), false);
  assert.equal(core.sameDeviceIdentity(a, { ...a, sizeBytes: 200 }), false);
  assert.equal(core.sameDeviceIdentity(a, { ...a, serial: '' }), false);
  const noSerial = { path: '/dev/sdb', sizeBytes: 100, serial: '', model: 'M' };
  assert.equal(core.sameDeviceIdentity(noSerial, { ...noSerial }), true);
  assert.equal(core.sameDeviceIdentity(noSerial, { ...noSerial, model: 'Other' }), false);
});

test('label validation per filesystem', () => {
  assert.deepEqual(core.validateLabel('fat32', 'my usb'), { ok: true, label: 'MY USB' });
  assert.equal(core.validateLabel('fat32', 'TOOLONGNAME1').ok, false);
  assert.equal(core.validateLabel('fat32', 'BAD;LABEL').ok, false);
  assert.equal(core.validateLabel('exfat', 'Backup 2026').ok, true);
  assert.equal(core.validateLabel('exfat', '1234567890123456').ok, false);
  assert.equal(core.validateLabel('ext4', 'linux-home').ok, true);
  assert.equal(core.validateLabel('ext4', 'a/b').ok, false);
  assert.equal(core.validateLabel('ntfs', 'X').ok, false);
  assert.equal(core.validateLabel('fat32', '  ').ok, false);
});

test('format steps: unmount first, pkexec-only privileged, exact target', () => {
  const steps = core.buildFormatSteps(byPath('/dev/sdb'), 'fat32', 'MY USB');
  assert.deepEqual(steps[0].argv, ['udisksctl', 'unmount', '-b', '/dev/sdb1']);
  for (const s of steps.slice(1, -1)) assert.equal(s.argv[0], 'pkexec', s.description);
  const mkfs = steps.find(s => s.kind === 'mkfs');
  assert.deepEqual(mkfs.argv, ['pkexec', 'mkfs.vfat', '-F', '32', '-n', 'MY USB', '/dev/sdb1']);
  assert.ok(steps.every(s => !s.argv.join(' ').includes('sudo')));
  assert.ok(steps.every(s => !s.argv.some(a => /[;&|`$]/.test(a) && !a.includes(' '))));
});

test('format steps for exfat/ext4 and mmc partition naming', () => {
  const ex = core.buildFormatSteps(byPath('/dev/mmcblk0'), 'exfat', 'SD CARD');
  assert.deepEqual(ex.find(s => s.kind === 'mkfs').argv,
    ['pkexec', 'mkfs.exfat', '-n', 'SD CARD', '/dev/mmcblk0p1']);
  const ext = core.buildFormatSteps(byPath('/dev/sdb'), 'ext4', 'data');
  assert.deepEqual(ext.find(s => s.kind === 'mkfs').argv,
    ['pkexec', 'mkfs.ext4', '-F', '-L', 'data', '/dev/sdb1']);
});

test('bootable steps write raw image then verify read-back', () => {
  const steps = core.buildBootableSteps(byPath('/dev/sdb'), '/home/user/ubuntu.iso');
  const write = steps.find(s => s.kind === 'write');
  assert.deepEqual(write.argv, ['pkexec', 'dd', 'if=/home/user/ubuntu.iso',
    'of=/dev/sdb', 'bs=4M', 'status=progress', 'conv=fsync']);
  assert.equal(steps[steps.length - 1].kind, 'verify');
});

test('command preview quotes unsafe arguments', () => {
  assert.equal(core.previewCommand(['pkexec', 'mkfs.vfat', '-n', 'MY USB', '/dev/sdb1']),
    "pkexec mkfs.vfat -n 'MY USB' /dev/sdb1");
  assert.equal(core.quoteArg("a'b"), "'a'\\''b'");
});

test('required tools fail-closed lists', () => {
  assert.ok(core.requiredTools('format', 'fat32').includes('mkfs.vfat'));
  assert.ok(core.requiredTools('format', 'fat32').includes('pkexec'));
  assert.ok(core.requiredTools('bootable').includes('dd'));
  assert.deepEqual(core.requiredTools('eject'), ['udisksctl']);
});

test('checksum validation and comparison', () => {
  const h = 'a'.repeat(64);
  assert.equal(core.isSha256Hex(h), true);
  assert.equal(core.isSha256Hex('xyz'), false);
  assert.equal(core.checksumsEqual(h, h.toUpperCase()), true);
  assert.equal(core.checksumsEqual(h, 'b'.repeat(64)), false);
  assert.equal(core.checksumsEqual(h, 'not-a-hash'), false);
});

test('dd progress parsing takes the latest value', () => {
  const text = '1048576 bytes (1.0 MB, 1.0 MiB) copied, 0.1 s, 10 MB/s\r' +
    '4194304 bytes (4.2 MB, 4.0 MiB) copied, 0.4 s, 10 MB/s';
  assert.deepEqual(core.parseDdProgress(text), { bytes: 4194304 });
  assert.equal(core.parseDdProgress('no progress here'), null);
});

test('ISO header detection', () => {
  const buf = new Uint8Array(40000);
  buf[510] = 0x55; buf[511] = 0xaa;
  'CD001'.split('').forEach((c, i) => { buf[32769 + i] = c.charCodeAt(0); });
  assert.deepEqual(core.isoHeaderInfo(buf), { hasBootSignature: true, isIso9660: true });
  assert.deepEqual(core.isoHeaderInfo(new Uint8Array(100)),
    { hasBootSignature: false, isIso9660: false });
});

test('malformed lsblk output yields no devices (fail closed)', () => {
  assert.deepEqual(core.parseLsblk('not json'), []);
  assert.deepEqual(core.parseLsblk('{}'), []);
  assert.deepEqual(core.parseLsblk(''), []);
});

test('en-US formatting regardless of locale', () => {
  assert.equal(core.formatBytes(32010928128), '29.8 GB');
  assert.match(core.formatDateEnUS(Date.UTC(2026, 11, 16, 12, 0)), /Dec 16, 2026/);
});

test('health notes are honest about SMART', () => {
  const notes = core.healthNotes(byPath('/dev/sdb'));
  assert.ok(notes.some(n => /SMART/.test(n)));
  assert.ok(notes.some(n => /GPT/.test(n)));
});
