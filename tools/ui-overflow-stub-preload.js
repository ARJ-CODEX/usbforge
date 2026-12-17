'use strict';
/* USBForge overflow-audit stub by A.R.J. Hostile seeded data only:
   long unbroken device models, serials, paths, labels, mount points
   and huge sizes. No device access. */
const { contextBridge } = require('electron');
const LONG = 'extremely-long-unbroken-hostile-label-that-must-never-overflow-its-frame-0123456789';
const HASH = 'a'.repeat(64);
const device = {
  name: 'sdz', path: '/dev/disk/by-id/usb-' + LONG + '-0:0',
  model: LONG + ' USB Storage Device', serial: LONG + '-SERIAL-0123456789',
  transport: 'usb-' + LONG, removable: true, readOnly: false, pttype: 'gpt',
  sizeBytes: 9876543210987654, eligible: true, blockReasons: [],
  health: [LONG + ' ' + LONG, 'SMART data is not reported for this device.'],
  partitions: [
    { path: '/dev/disk/by-partuuid/' + LONG, sizeBytes: 8765432109876543,
      fstype: 'exfat-' + LONG, label: LONG,
      mountpoints: ['/media/user/' + LONG + '/mounted-volume'],
      usage: { used: 7654321098765432, total: 8765432109876543 } },
    { path: '/dev/sdz2', sizeBytes: 1073741824, fstype: 'vfat', label: 'EFI',
      mountpoints: [], usage: null },
  ],
};
const blocked = {
  name: 'nvme0n1', path: '/dev/nvme0n1', model: LONG + ' Internal NVMe',
  serial: LONG, transport: 'nvme', removable: false, readOnly: false,
  pttype: 'gpt', sizeBytes: 1099511627776, eligible: false,
  blockReasons: [LONG + ' ' + LONG, 'This is the system disk.'],
  health: [], partitions: [],
};
contextBridge.exposeInMainWorld('usbForge', {
  reportExitState: () => {},
  meta: async () => ({ simulate: true }),
  listDevices: async () => ({
    devices: [device, blocked],
    tools: { lsblk: true, ['missing-tool-' + LONG]: false },
    simulate: true,
  }),
  createPlan: async payload => ({
    planId: 'overflow-plan', action: payload.action,
    expiresAt: Date.now() + 300000, device,
    warnings: [LONG + ' ' + LONG, 'All data on the target device will be erased.'],
    steps: [
      { preview: 'pkexec /usr/sbin/wipefs --all ' + device.path + ' # ' + LONG },
      { preview: 'pkexec /usr/sbin/mkfs.exfat -n ' + LONG + ' ' + device.path + '-part1' },
    ],
  }),
  executePlan: async () => ({ ok: true, message: 'Simulated: ' + LONG }),
  eject: async () => ({ ok: true, message: 'Ejected ' + LONG }),
  unmount: async () => ({ ok: true, message: 'Unmounted ' + LONG }),
  cancel: async () => ({ ok: true }),
  pickFile: async () => ({ path: '/home/user/downloads/' + LONG + '/ubuntu-image.iso' }),
  inspectIso: async isoPath => ({
    path: isoPath, size: 9876543210987, sha256: HASH,
    isIso9660: true, hasBootSignature: true, engine: 'rust-sha256-' + LONG,
  }),
  hashFile: async () => ({ sha256: HASH, size: 9876543210987,
    engine: 'rust-sha256-' + LONG, ms: 123456789 }),
  onProgress: () => () => {},
});
