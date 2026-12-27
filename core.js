'use strict';
/* USBForge core: pure parsing, classification, and plan-building logic.
   No I/O, no shell. The main process re-validates everything here at
   execution time before any privileged command runs. */

const DEVICE_RE = /^\/dev\/(sd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;
const PARTITION_RE = /^\/dev\/(sd[a-z]+\d+|nvme\d+n\d+p\d+|mmcblk\d+p\d+)$/;
const SYSTEM_MOUNTS = ['/', '/home', '/boot', '/boot/efi', '/usr', '/var', '/etc', '/opt', '/root'];
const FILESYSTEMS = ['fat32', 'exfat', 'ext4'];
const MIN_DEVICE_BYTES = 64 * 1024 * 1024;
const MAX_DEVICES = 128;
const MAX_PARTITIONS = 128;

function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}
function formatDateEnUS(ts) {
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  }).format(new Date(ts));
}
function sanitizeText(value, maxLen = 120) {
  if (value == null) return '';
  // Strip control characters (including escape sequences) from device-supplied
  // strings such as model, serial, and label before they reach the UI or logs.
  return [...String(value).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim()].slice(0, maxLen).join('');
}
function escHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function isDevicePath(p) { return typeof p === 'string' && DEVICE_RE.test(p); }
function isPartitionPath(p) { return typeof p === 'string' && PARTITION_RE.test(p); }
function deviceName(p) { return isDevicePath(p) ? p.slice(5) : ''; }
function partitionPath(diskPath, index = 1) {
  if (!isDevicePath(diskPath) || !Number.isInteger(index) || index < 1 || index > 128) return null;
  return /^(nvme|mmcblk)/.test(diskPath.slice(5)) ? `${diskPath}p${index}` : `${diskPath}${index}`;
}
function parentDiskPath(p) {
  if (typeof p !== 'string') return null;
  let m = p.match(/^(\/dev\/nvme\d+n\d+)p\d+$/); if (m) return m[1];
  m = p.match(/^(\/dev\/mmcblk\d+)p\d+$/); if (m) return m[1];
  m = p.match(/^(\/dev\/sd[a-z]+)\d+$/); if (m) return m[1];
  return isDevicePath(p) ? p : null;
}

function normalizePartition(raw) {
  const mountpoints = Array.isArray(raw.mountpoints)
    ? raw.mountpoints.filter(m => typeof m === 'string' && m.length).map(m => sanitizeText(m, 300))
    : (typeof raw.mountpoint === 'string' && raw.mountpoint ? [sanitizeText(raw.mountpoint, 300)] : []);
  const partPath = typeof raw.path === 'string' ? raw.path : `/dev/${sanitizeText(raw.name, 64)}`;
  return {
    // Name is derived from the validated path, never trusted from lsblk:
    // a spoofed name would make the typed confirmation name unmatchable.
    name: isPartitionPath(partPath) ? partPath.slice(5) : sanitizeText(raw.name, 64),
    path: partPath,
    sizeBytes: Number(raw.size) || 0,
    type: sanitizeText(raw.type, 32),
    fstype: sanitizeText(raw.fstype, 32),
    label: sanitizeText(raw.label, 64),
    mountpoints,
    readOnly: raw.ro === true,
  };
}
function collectMountpoints(raw, out, depth = 0, budget = { nodes: 512 }) {
  // Hostile/deep lsblk trees must not overflow the stack or hang listing.
  if (!raw || typeof raw !== 'object' || depth > 16 || budget.nodes-- <= 0) return out;
  const mps = Array.isArray(raw.mountpoints) ? raw.mountpoints
    : (typeof raw.mountpoint === 'string' && raw.mountpoint ? [raw.mountpoint] : []);
  for (const m of mps) if (typeof m === 'string' && m.length) out.push(sanitizeText(m, 300));
  for (const c of (Array.isArray(raw.children) ? raw.children : [])) {
    if (c && typeof c === 'object') collectMountpoints(c, out, depth + 1, budget);
  }
  return out;
}
const MAPPER_RE = /^\/dev\/mapper\/[A-Za-z0-9_.\-]+$/;
function isMapperPath(p) { return typeof p === 'string' && MAPPER_RE.test(p); }
/* Nested holder volumes (LUKS crypt, LVM, RAID) under a partition: their
   mounts block formatting, so retain enough to unmount/lock them first. */
function collectHolders(raw, parentPath, out = [], depth = 0, budget = { nodes: 512 }) {
  if (!raw || typeof raw !== 'object' || depth > 16 || budget.nodes-- <= 0) return out;
  for (const c of (Array.isArray(raw.children) ? raw.children : [])) {
    if (!c || typeof c !== 'object') continue;
    const cPath = typeof c.path === 'string' ? c.path : '';
    const type = sanitizeText(c.type, 32);
    if (depth >= 1 && (isMapperPath(cPath) || ['crypt', 'lvm', 'raid0', 'raid1', 'raid5', 'raid6', 'raid10'].includes(type))) {
      out.push({ path: cPath, type, parentPath,
        mountpoints: Array.isArray(c.mountpoints)
          ? c.mountpoints.filter(m => typeof m === 'string' && m.length).map(m => sanitizeText(m, 300)) : [] });
    }
    collectHolders(c, isPartitionPath(cPath) ? cPath : parentPath, out, depth + 1, budget);
  }
  return out;
}
function normalizeDevice(raw) {
  const children = Array.isArray(raw.children) ? raw.children : [];
  const partChildren = children.filter(c => c && (c.type === 'part' || isPartitionPath(c.path || '')));
  /* Mount points of nested children (LUKS/LVM volumes under a partition)
     belong to this disk: a USB stick whose encrypted volume holds '/'
     must be blocked even though the partition itself shows no mount. */
  const descendantMounts = [...new Set(collectMountpoints(raw, []))];
  const devPath = typeof raw.path === 'string' ? raw.path : `/dev/${sanitizeText(raw.name, 64)}`;
  return {
    name: isDevicePath(devPath) ? devPath.slice(5) : sanitizeText(raw.name, 64),
    path: devPath,
    sizeBytes: Number(raw.size) || 0,
    type: sanitizeText(raw.type, 32),
    removable: raw.rm === true,
    readOnly: raw.ro === true,
    transport: sanitizeText(raw.tran, 32).toLowerCase(),
    model: sanitizeText(raw.model, 120),
    serial: sanitizeText(raw.serial, 120),
    vendor: sanitizeText(raw.vendor, 80),
    pttype: sanitizeText(raw.pttype, 32),
    fstype: sanitizeText(raw.fstype, 32),
    label: sanitizeText(raw.label, 64),
    mountpoints: Array.isArray(raw.mountpoints)
      ? raw.mountpoints.filter(m => typeof m === 'string' && m.length).map(m => sanitizeText(m, 300)) : [],
    descendantMountpoints: descendantMounts,
    partitions: partChildren.slice(0, MAX_PARTITIONS).map(normalizePartition),
    partitionsTruncated: partChildren.length > MAX_PARTITIONS,
    holders: collectHolders(raw, devPath),
  };
}
function parseLsblkResult(text) {
  let data;
  try { data = JSON.parse(String(text)); } catch { return { ok: false, devices: [], truncated: false }; }
  if (!data || !Array.isArray(data.blockdevices)) return { ok: false, devices: [], truncated: false };
  const rows = data.blockdevices.filter(r => r && typeof r === 'object');
  return { ok: true, truncated: rows.length > MAX_DEVICES,
    devices: rows.slice(0, MAX_DEVICES).map(normalizeDevice) };
}
function parseLsblk(text) { return parseLsblkResult(text).devices; }
function parseProcMounts(text) {
  const rows = [];
  for (const line of String(text).split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const unescape = s => s.replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\012/g, '\n').replace(/\\134/g, '\\');
    rows.push({ source: unescape(parts[0]), mount: unescape(parts[1]), fstype: parts[2] });
  }
  return rows;
}
/* Swap devices are NOT in /proc/mounts; they live in /proc/swaps. */
function parseProcSwaps(text) {
  const rows = [];
  for (const line of String(text).split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2 && parts[1] === 'partition') {
      rows.push({ source: parts[0], mount: '[SWAP]', fstype: 'swap' });
    }
  }
  return rows;
}
/* Disks that hold the running system: root, home, boot, other system mounts,
   and swap. These are hard-blocked even if some layer reports them removable. */
/* A mount below a system directory (e.g. /var/lib/docker, /home/user)
   is still part of the running system, not only the exact directory. */
function isSystemMount(mount) {
  if (typeof mount !== 'string' || !mount) return false;
  if (mount === '[SWAP]') return true;
  return SYSTEM_MOUNTS.some(s => mount === s || (s !== '/' && mount.startsWith(s + '/')));
}
function systemDiskPaths(mounts) {
  const disks = new Set();
  for (const m of mounts || []) {
    const isSystem = isSystemMount(m.mount) || m.fstype === 'swap';
    if (!isSystem) continue;
    const parent = parentDiskPath(m.source);
    if (parent) disks.add(parent);
  }
  return disks;
}
function deviceMountpoints(dev) {
  const mounts = [...(dev.mountpoints || []), ...(dev.descendantMountpoints || [])];
  for (const p of dev.partitions || []) mounts.push(...(p.mountpoints || []));
  return mounts;
}
function classifyDevice(dev, systemDisks) {
  const reasons = [];
  if (!dev || dev.type !== 'disk') reasons.push('Not a whole disk device.');
  if (!isDevicePath(dev && dev.path)) {
    reasons.push('Device type is not supported as a write target.');
  }
  if (!dev || dev.removable !== true) {
    reasons.push('Not removable. Internal disks are never write targets in USBForge.');
  }
  const tran = (dev && dev.transport) || '';
  if (tran !== 'usb' && tran !== 'mmc') {
    reasons.push(tran
      ? `Transport "${tran}" is not USB or SD/MMC. Blocked for safety.`
      : 'Transport is not reported as USB or SD/MMC. Blocked for safety.');
  }
  if (dev && dev.readOnly) reasons.push('Device is read-only.');
  if (!dev || !(dev.sizeBytes >= MIN_DEVICE_BYTES)) {
    reasons.push('Device is smaller than 64 MB or reports no size.');
  }
  if (dev && systemDisks && systemDisks.has(dev.path)) {
    reasons.push('Contains the running system (root, home, boot, or swap). Permanently blocked.');
  }
  const mounts = dev ? deviceMountpoints(dev) : [];
  if (mounts.some(m => isSystemMount(m))) {
    reasons.push('A partition is mounted as part of the running system. Permanently blocked.');
  }
  const systemBlocked = mounts.some(m => isSystemMount(m)) ||
    !!(dev && systemDisks && systemDisks.has(dev.path));
  // Unmount/eject is safe for any whole disk that holds no part of the
  // running system, even when it is not an eligible write target
  // (e.g. a SATA dock): udisks still refuses busy mounts.
  const ejectable = !!dev && dev.type === 'disk' && isDevicePath(dev.path) && !systemBlocked;
  return { ...dev, eligible: reasons.length === 0, blockReasons: reasons, ejectable };
}
function classifyDevices(devices, mounts) {
  const sys = systemDiskPaths(mounts || []);
  return (devices || [])
    .filter(d => d.type === 'disk')
    .map(d => classifyDevice(d, sys))
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.path.localeCompare(b.path));
}
/* Identity check between the device shown at plan time and the device found
   at execution time. Guards against device-node reuse after replug. */
function sameDeviceIdentity(a, b) {
  if (!a || !b || a.path !== b.path || a.sizeBytes !== b.sizeBytes) return false;
  if (a.serial && b.serial) return a.serial === b.serial;
  if (a.serial || b.serial) return false;
  return (a.model || '') === (b.model || '');
}

function validateLabel(filesystem, label) {
  if (!FILESYSTEMS.includes(filesystem)) return { ok: false, error: 'Choose FAT32, exFAT, or ext4.' };
  const value = typeof label === 'string' ? label.trim() : '';
  if (!value) return { ok: false, error: 'Enter a volume label.' };
  if (value.startsWith('-')) {
    return { ok: false, error: 'Label must not start with a hyphen.' };
  }
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069/\\:*?"<>|]/.test(value)) {
    return { ok: false, error: 'Label contains characters that filesystems do not allow.' };
  }
  if (filesystem === 'fat32') {
    if (value.length > 11) return { ok: false, error: 'FAT32 labels are at most 11 characters.' };
    if (!/^[A-Za-z0-9 _-]+$/.test(value)) return { ok: false, error: 'FAT32 labels may use letters, digits, spaces, hyphens, and underscores.' };
    return { ok: true, label: value.toUpperCase() };
  }
  if (filesystem === 'exfat') {
    // The exFAT volume label field holds at most 11 UTF-16 code units;
    // counting code points would let astral characters overflow it and
    // mkfs truncation would fail verification after the disk is erased.
    if (value.length > 11) return { ok: false, error: 'exFAT labels are at most 11 characters.' };
    return { ok: true, label: value };
  }
  // ext4 labels are at most 16 bytes, not 16 characters.
  if (new TextEncoder().encode(value).length > 16) {
    return { ok: false, error: 'ext4 labels are at most 16 bytes.' };
  }
  return { ok: true, label: value };
}
function quoteArg(arg) {
  const s = String(arg);
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
function previewCommand(argv) { return argv.map(quoteArg).join(' '); }

function unmountSteps(dev) {
  const steps = [];
  // Holder volumes first: unmount mounted mapper volumes, then lock LUKS
  // containers, otherwise their mounts survive and formatting can never
  // pass the mounted-device re-check.
  for (const h of dev.holders || []) {
    if ((h.mountpoints || []).filter(m => m !== '[SWAP]').length && isMapperPath(h.path)) {
      steps.push({ kind: 'unmount', argv: ['udisksctl', 'unmount', '-b', h.path],
        description: `Unmount ${h.path}` });
    }
  }
  for (const h of dev.holders || []) {
    if (h.type === 'crypt' && isPartitionPath(h.parentPath) &&
        parentDiskPath(h.parentPath) === dev.path) {
      steps.push({ kind: 'lock', argv: ['udisksctl', 'lock', '-b', h.parentPath],
        description: `Lock encrypted volume on ${h.parentPath}` });
    }
  }
  for (const p of dev.partitions || []) {
    if ((p.mountpoints || []).length && isPartitionPath(p.path) &&
        parentDiskPath(p.path) === dev.path) {
      steps.push({ kind: 'unmount', argv: ['udisksctl', 'unmount', '-b', p.path],
        description: `Unmount ${p.path}` });
    }
  }
  if ((dev.mountpoints || []).length && isDevicePath(dev.path)) {
    steps.push({ kind: 'unmount', argv: ['udisksctl', 'unmount', '-b', dev.path],
      description: `Unmount ${dev.path}` });
  }
  return steps;
}
function mkfsArgv(filesystem, label, partPath) {
  if (filesystem === 'fat32') return ['pkexec', 'mkfs.vfat', '-F', '32', '-n', label, partPath];
  if (filesystem === 'exfat') return ['pkexec', 'mkfs.exfat', '-n', label, partPath];
  return ['pkexec', 'mkfs.ext4', '-F', '-L', label, partPath];
}
function expectedFstype(filesystem) {
  return { fat32: 'vfat', exfat: 'exfat', ext4: 'ext4' }[filesystem] || '';
}
function buildFormatSteps(dev, filesystem, label) {
  const part = partitionPath(dev.path, 1);
  const partedArgs = ['pkexec', 'parted', '--script', dev.path, 'mklabel', 'gpt',
    'mkpart', 'primary'];
  // parted partition-type hint: supported for fat32/ext4; omitted for exfat
  // because older parted builds reject it. mkfs sets the real filesystem.
  if (filesystem === 'fat32' || filesystem === 'ext4') partedArgs.push(filesystem);
  partedArgs.push('1MiB', '100%');
  return [
    ...unmountSteps(dev),
    { kind: 'wipe', argv: ['pkexec', 'wipefs', '--all', dev.path],
      description: 'Erase existing filesystem signatures' },
    { kind: 'partition', argv: partedArgs,
      description: 'Create a new GPT partition table with one partition' },
    { kind: 'mkfs', argv: mkfsArgv(filesystem, label, part),
      description: `Create ${filesystem.toUpperCase()} filesystem labeled "${label}" on ${part}` },
    { kind: 'verify', argv: ['lsblk', '-J', '-b', '-o', 'NAME,PATH,SIZE,TYPE,FSTYPE,LABEL', dev.path],
      description: 'Verify the new filesystem and label' },
  ];
}
function buildBootableSteps(dev, isoPath, isoSize = 0) {
  const blocks = isoSize > 0 ? Math.ceil(isoSize / (4 * 1024 * 1024)) : 0;
  return [
    ...unmountSteps(dev),
    { kind: 'write', argv: ['pkexec', 'dd', `if=${isoPath}`, `of=${dev.path}`,
        'bs=4M', 'status=progress', 'conv=fsync'],
      description: 'Write the ISO image to the device (raw, byte for byte)' },
    // iflag=direct: read-back must come from the media, not the page
    // cache that still holds the just-written image.
    { kind: 'verify', argv: ['pkexec', 'dd', `if=${dev.path}`, 'bs=4M', 'status=none',
        'iflag=direct', ...(blocks ? [`count=${blocks}`] : [])],
      description: 'Read the image back from the media and compare its SHA-256 with the ISO' },
  ];
}
function requiredTools(action, filesystem) {
  const base = ['lsblk', 'udisksctl', 'pkexec'];
  if (action === 'format') {
    const mkfs = { fat32: 'mkfs.vfat', exfat: 'mkfs.exfat', ext4: 'mkfs.ext4' }[filesystem];
    return [...base, 'wipefs', 'parted', mkfs].filter(Boolean);
  }
  if (action === 'bootable') return [...base, 'dd'];
  if (action === 'eject') return ['udisksctl'];
  return ['lsblk'];
}

function isSha256Hex(s) { return typeof s === 'string' && /^[0-9a-fA-F]{64}$/.test(s.trim()); }
function checksumsEqual(a, b) {
  return isSha256Hex(a) && isSha256Hex(b) && a.trim().toLowerCase() === b.trim().toLowerCase();
}
function parseDdProgress(text) {
  const matches = [...String(text).matchAll(/(\d+)\s+bytes\s+\([^)]*\)\s+copied/g)];
  if (!matches.length) return null;
  return { bytes: Number(matches[matches.length - 1][1]) };
}
function isoHeaderInfo(header) {
  // header: Buffer/Uint8Array covering at least the first 34816 bytes when possible.
  const buf = header || new Uint8Array(0);
  const hasBootSignature = buf.length >= 512 && buf[510] === 0x55 && buf[511] === 0xaa;
  let isIso9660 = false;
  if (buf.length >= 32774) {
    isIso9660 = String.fromCharCode(buf[32769], buf[32770], buf[32771], buf[32772], buf[32773]) === 'CD001';
  }
  return { hasBootSignature, isIso9660 };
}
/* Renderer-supplied file paths (ISO inspect / checksum) must never reach
   kernel or device filesystems, even through '..' or a symlink: callers
   realpath() first, then check the resolved path here. */
const FORBIDDEN_FILE_ROOTS = ['/proc', '/sys', '/dev'];
function isForbiddenSystemPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) return true;
  const norm = p.replace(/\/+$/, '') || '/';
  return FORBIDDEN_FILE_ROOTS.some(r => norm === r || norm.startsWith(r + '/'));
}
/* Post-format read-back: verify EVERY partition, not only the first.
   A format creates exactly one partition with the expected filesystem and
   label; extra partitions, a missing label, or a wrong partition node all
   fail verification. */
function verifyFormatResult(dev, devicePath, filesystem, label) {
  const expectedFs = expectedFstype(filesystem);
  if (dev && dev.partitionsTruncated) {
    return { ok: false, error: 'Format verification failed: the partition list was truncated.' };
  }
  const parts = (dev && dev.partitions) || [];
  if (parts.length !== 1) {
    return { ok: false, error: `Format verification failed: expected exactly 1 partition, found ${parts.length}.` };
  }
  const part = parts[0];
  const expectedPart = partitionPath(devicePath, 1);
  if (expectedPart && part.path !== expectedPart) {
    return { ok: false, error: `Format verification failed: partition is ${part.path}, expected ${expectedPart}.` };
  }
  if (part.fstype !== expectedFs) {
    return { ok: false, error: `Format verification failed: expected a ${expectedFs} filesystem on the first partition.` };
  }
  if (dev && dev.sizeBytes > 0 &&
      (!(part.sizeBytes >= dev.sizeBytes - 4 * 1024 * 1024) || part.sizeBytes > dev.sizeBytes)) {
    return { ok: false, error: 'Format verification failed: the new partition does not span the device.' };
  }
  // FAT32 labels are stored uppercase; exFAT/ext4 preserve case exactly.
  const labelOk = part.label && (filesystem === 'fat32'
    ? part.label.toLowerCase() === String(label).toLowerCase()
    : part.label === String(label));
  if (!labelOk) {
    return { ok: false, error: `Format verification failed: label is "${part.label || ''}", expected "${label}".` };
  }
  return { ok: true };
}
/* The ISO must not live on the target device: unmounting then writing
   over the source image destroys it mid-read and can never verify. */
function isoOnDeviceMount(dev, isoPath) {
  if (!dev || typeof isoPath !== 'string') return false;
  for (const mount of deviceMountpoints(dev)) {
    if (!mount || mount === '[SWAP]') continue;
    const root = mount.replace(/\/+$/, '') || '/';
    if (isoPath === root || isoPath.startsWith(root === '/' ? '/' : root + '/')) return true;
  }
  return false;
}
function healthNotes(dev) {
  const notes = [];
  if (dev.readOnly) notes.push('Read-only: the device or its write-protect switch blocks writing.');
  if (!dev.pttype && !(dev.partitions || []).length) {
    notes.push('No partition table detected. The drive may be blank or use a raw filesystem.');
  }
  if (dev.pttype) notes.push(`Partition table: ${dev.pttype.toUpperCase()}.`);
  const mounted = (dev.partitions || []).filter(p => (p.mountpoints || []).length);
  notes.push(mounted.length
    ? `${mounted.length} partition(s) currently mounted.`
    : 'No partitions currently mounted.');
  if (!dev.serial) notes.push('The device does not report a serial number.');
  if (dev.partitionsTruncated) notes.push(`Only the first ${MAX_PARTITIONS} partitions are shown.`);
  notes.push('USBForge does not read SMART data: most USB bridges do not expose it reliably.');
  return notes;
}

module.exports = {
  DEVICE_RE, PARTITION_RE, SYSTEM_MOUNTS, FILESYSTEMS, MIN_DEVICE_BYTES,
  formatBytes, formatDateEnUS, sanitizeText, escHtml,
  isDevicePath, isPartitionPath, deviceName, partitionPath, parentDiskPath,
  parseLsblk, parseLsblkResult, parseProcMounts, MAX_DEVICES, MAX_PARTITIONS, systemDiskPaths, classifyDevice, classifyDevices,
  sameDeviceIdentity, validateLabel, quoteArg, previewCommand,
  unmountSteps, mkfsArgv, expectedFstype, buildFormatSteps, buildBootableSteps,
  requiredTools, isSha256Hex, checksumsEqual, parseDdProgress, isoHeaderInfo,
  healthNotes, isForbiddenSystemPath, FORBIDDEN_FILE_ROOTS, verifyFormatResult,
  isSystemMount, isoOnDeviceMount, parseProcSwaps, isMapperPath, collectHolders,
};
