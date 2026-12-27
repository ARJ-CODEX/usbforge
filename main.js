'use strict';
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '16';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { installBackLaw, killChildrenAndWait, waitUntil, killProcessGroup, runProcess } = require('./back-law');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const core = require('./core');

/* Simulation mode: fixture device lists and/or explicit simulate flag.
   In simulation mode destructive steps are NEVER executed; they are played
   back as timed progress. A fixture list always forces simulation, so a
   fake device can never be confused with a real device node. */
const FIXTURE = process.env.USBFORGE_FIXTURE || '';
const SIMULATE = !!FIXTURE || process.env.USBFORGE_SIMULATE === '1';
const PLAN_TTL_MS = SIMULATE && process.env.USBFORGE_PLAN_TTL_MS
  ? Math.max(500, Number(process.env.USBFORGE_PLAN_TTL_MS) || 120000)
  : 120000;

const children = new Set();
const plans = new Map();
const inspectedIsos = new Map();
let win = null;
let activeJob = null; // { id, child, cancelled }

const sleep = ms => new Promise(r => setTimeout(r, ms));
function sendProgress(data) {
  if (win && !win.isDestroyed()) win.webContents.send('uf:progress', data);
}

/* ---------- tool discovery (fail closed when missing) ---------- */
const toolCache = new Map();
/* Tools are resolved ONLY in fixed system directories, never through the
   inherited PATH: a user-writable PATH entry could otherwise substitute a
   fake pkexec (password phishing) or dd. The directory and the resolved
   file must be root-owned and not group/world-writable. */
const TRUSTED_TOOL_DIRS = ['/usr/sbin', '/sbin', '/usr/bin', '/bin',
  '/usr/local/sbin', '/usr/local/bin'];
function isTrustedSystemPath(p) {
  try {
    const real = fs.realpathSync(p);
    const st = fs.statSync(real);
    const dirSt = fs.statSync(path.dirname(real));
    return st.isFile() && st.uid === 0 && dirSt.uid === 0 &&
      (st.mode & 0o022) === 0 && (dirSt.mode & 0o022) === 0;
  } catch { return false; }
}
function findTool(name) {
  if (toolCache.has(name)) return toolCache.get(name);
  let found = null;
  for (const dir of TRUSTED_TOOL_DIRS) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (isTrustedSystemPath(candidate)) { found = candidate; break; }
    } catch {}
  }
  // Cache only hits: a tool installed while the app runs must be found
  // on the next check without restarting.
  if (found) toolCache.set(name, found);
  return found;
}
/* Privileged helpers are passed to pkexec by absolute trusted path, so
   pkexec never resolves a bare name through any PATH. */
function resolveStepArgv(argv) {
  if (argv[0] === 'pkexec' && argv[1] && !path.isAbsolute(argv[1])) {
    const helper = findTool(argv[1]);
    if (helper) return ['pkexec', helper, ...argv.slice(2)];
  }
  return argv;
}
function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(LD_|DYLD_|ELECTRON_RUN_AS_NODE$)/.test(k)) continue;
    env[k] = v;
  }
  env.PATH = TRUSTED_TOOL_DIRS.join(':');
  // Tool output is parsed (dd progress, lsblk): pin a UTF-8 C locale so
  // localized dd wording cannot silently break progress parsing, while
  // labels/models/mount points stay UTF-8.
  env.LC_ALL = 'C.UTF-8';
  env.LANG = 'C.UTF-8';
  return env;
}
function toolsStatus() {
  const names = ['lsblk', 'udisksctl', 'pkexec', 'wipefs', 'parted', 'dd',
    'mkfs.vfat', 'mkfs.exfat', 'mkfs.ext4'];
  const out = {};
  for (const n of names) out[n] = !!findTool(n);
  return out;
}
function missingTools(action, filesystem) {
  return core.requiredTools(action, filesystem).filter(t => !findTool(t));
}

/* ---------- process running ---------- */
function run(argv, { timeoutMs = 30000, onStderr = null, hashStdoutLimit = 0, trackJob = false } = {}) {
  const exe = findTool(argv[0]) || (path.isAbsolute(argv[0]) ? argv[0] : null);
  if (!exe) return Promise.resolve({ code: -1, out: '', err: argv[0] + ' was not found.',
    stdoutHash: null, hashedBytes: 0 });
  const hasher = hashStdoutLimit > 0 ? crypto.createHash('sha256') : null;
  let hashed = 0;
  /* runProcess settles on exit (not only close), group-kills pipe-holding
     grandchildren, and escalates timeouts to the whole process group, so
     pkexec/dd children can neither hang the job nor be orphaned. A
     timeoutMs of 0 is reserved for user-cancellable long writes/hashes;
     cancellation and exit still group-kill them. */
  return runProcess(exe, argv.slice(1), {
    timeoutMs, onStderr, env: childEnv(),
    /* Only a run owned by the claimed job may record itself as the job's
       child. A concurrent read-only listing (lsblk) must never overwrite
       that record, or Cancel would kill the listing and orphan the write. */
    onSpawn: child => { children.add(child);
      if (trackJob && activeJob) activeJob.child = child; },
    onSettle: child => { children.delete(child);
      if (activeJob && activeJob.child === child) activeJob.child = null; },
    onStdout: hasher ? d => {
      if (hashed < hashStdoutLimit) {
        const take = Math.min(d.length, hashStdoutLimit - hashed);
        hasher.update(d.subarray(0, take));
        hashed += take;
        sendProgress({ phase: 'verify', bytesDone: hashed, bytesTotal: hashStdoutLimit,
          percent: Math.round(1000 * hashed / hashStdoutLimit) / 10,
          message: 'Verifying written image…' });
      }
    } : null,
  }).then(r => ({ code: r.code, out: r.out, err: r.err,
    timedOut: !!r.timedOut, maxBufferExceeded: !!r.maxBufferExceeded,
    stdoutHash: hasher ? hasher.digest('hex') : null, hashedBytes: hashed }));
}

/* Resolve a renderer-supplied file path safely: absolute, realpath()
   resolved (symlinks and '..' collapsed), never inside /proc, /sys or
   /dev, and a regular file. Returns the resolved path. */
async function resolveUserFile(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('Choose a file first.');
  let real;
  try { real = await fsp.realpath(p); }
  catch { throw new Error('That file could not be read.'); }
  if (core.isForbiddenSystemPath(real)) {
    throw new Error('Files under /proc, /sys and /dev cannot be used here.');
  }
  const st = await fsp.stat(real).catch(() => null);
  if (!st || !st.isFile()) throw new Error('That path is not a regular file.');
  return { path: real, stat: st };
}

/* Claim the single job slot synchronously, before any await, so two
   concurrent operations can never overwrite each other's job record
   (the loser would become uncancellable). */
function claimJob(id) {
  if (activeJob) throw new Error('Another operation is already running.');
  activeJob = { id, child: null, cancelled: false };
  return activeJob;
}
function releaseJob(job) { if (activeJob === job) activeJob = null; }

/* ---------- device listing ---------- */
async function listDevices() {
  let text;
  if (FIXTURE) {
    text = await fsp.readFile(FIXTURE, 'utf8');
  } else {
    if (!findTool('lsblk')) {
      throw new Error('lsblk was not found. USBForge cannot list devices safely without it.');
    }
    const r = await run(['lsblk', '-J', '-b', '-o',
      'NAME,PATH,SIZE,TYPE,RM,RO,TRAN,MODEL,SERIAL,VENDOR,PTTYPE,FSTYPE,LABEL,MOUNTPOINTS'], { timeoutMs: 20000 });
    if (r.code !== 0) throw new Error(r.timedOut
      ? 'lsblk timed out. No devices can be shown safely.'
      : r.maxBufferExceeded
        ? 'lsblk output was too large to parse safely. No devices can be shown.'
        : 'lsblk failed. No devices can be shown safely.');
    text = r.out;
  }
  let mounts = [];
  if (process.env.USBFORGE_FIXTURE_MOUNTS) {
    mounts = core.parseProcMounts(await fsp.readFile(process.env.USBFORGE_FIXTURE_MOUNTS, 'utf8'));
  } else if (!FIXTURE) {
    mounts = core.parseProcMounts(await fsp.readFile('/proc/mounts', 'utf8').catch(() => ''));
    // Swap is not in /proc/mounts; without /proc/swaps a swap disk
    // would not be system-blocked.
    mounts.push(...core.parseProcSwaps(
      await fsp.readFile('/proc/swaps', 'utf8').catch(() => '')));
  }
  const parsed = core.parseLsblkResult(text);
  if (!parsed.ok) {
    throw new Error('lsblk output could not be parsed. No devices can be shown safely.');
  }
  const devices = core.classifyDevices(parsed.devices, mounts);
  // Filesystem usage for mounted partitions (read-only information).
  // Bounded and parallel: a stale/hung mount must never hang listing.
  const usageJobs = [];
  for (const dev of devices) {
    for (const part of dev.partitions) {
      part.usage = null;
      const mount = (part.mountpoints || [])[0];
      // Usage statfs only for eligible removable automounts: a hung
      // network/FUSE mount elsewhere must not starve the threadpool.
      if (mount && mount !== '[SWAP]' && !SIMULATE && dev.eligible &&
          /^(\/media\/|\/run\/media\/|\/mnt\/)/.test(mount)) {
        usageJobs.push(Promise.race([
          fsp.statfs(mount),
          new Promise((_, reject) => setTimeout(() => reject(new Error('statfs timeout')), 2000)),
        ]).then(st => {
          const total = st.blocks * st.bsize;
          const free = st.bavail * st.bsize;
          if (total > 0) part.usage = { total, used: total - free };
        }).catch(() => {}));
      }
    }
    dev.health = core.healthNotes(dev);
  }
  await Promise.all(usageJobs);
  return { devices, devicesTruncated: parsed.truncated, simulate: SIMULATE, tools: toolsStatus() };
}
async function requireEligibleDevice(devicePath) {
  if (!core.isDevicePath(devicePath)) throw new Error('Invalid device path.');
  const { devices } = await listDevices();
  const dev = devices.find(d => d.path === devicePath);
  if (!dev) throw new Error('That device is no longer present. Refresh the device list.');
  if (!dev.eligible) {
    throw new Error(`Blocked for safety: ${dev.blockReasons.join(' ')}`);
  }
  return dev;
}

async function requireEjectableDevice(devicePath) {
  if (!core.isDevicePath(devicePath)) throw new Error('Invalid device path.');
  const { devices } = await listDevices();
  const dev = devices.find(d => d.path === devicePath);
  if (!dev) throw new Error('That device is no longer present. Refresh the device list.');
  if (!dev.ejectable) {
    throw new Error('Blocked for safety: this disk holds part of the running system and cannot be unmounted or ejected here.');
  }
  return dev;
}

/* ---------- hashing (Rust helper with Node fallback) ---------- */
function hashHelperPath() {
  const packaged = process.resourcesPath && path.join(process.resourcesPath, 'usbforge-hash');
  if (packaged && fs.existsSync(packaged)) return packaged;
  const local = path.join(__dirname, 'bin', 'usbforge-hash');
  return fs.existsSync(local) ? local : null;
}
async function hashFile(filePath, phase = 'checksum') {
  const resolved = await resolveUserFile(filePath);
  filePath = resolved.path;
  const st = resolved.stat;
  const started = Date.now();
  const bin = hashHelperPath();
  if (bin) {
    let lastSent = 0;
    const r = await run([bin, 'sha256', filePath], {
      timeoutMs: 0, trackJob: true,
      onStderr: text => {
        const m = text.match(/PROGRESS (\d+) (\d+)/g);
        if (!m) return;
        const last = m[m.length - 1].match(/PROGRESS (\d+) (\d+)/);
        const doneBytes = Number(last[1]), total = Number(last[2]) || st.size;
        if (Date.now() - lastSent > 120 || doneBytes >= total) {
          lastSent = Date.now();
          sendProgress({ phase, bytesDone: doneBytes, bytesTotal: total,
            percent: total ? Math.round(1000 * doneBytes / total) / 10 : 100,
            message: 'Computing SHA-256…' });
        }
      },
    });
    if (activeJob && activeJob.cancelled) throw new Error('Cancelled.');
    const m = r.out.trim().match(/^([0-9a-f]{64})\s+(\d+)$/);
    if (r.code === 0 && m && Number(m[2]) === st.size) {
      // Same honesty check as the Node fallback: a same-size mutation
      // during hashing must not return a hash of mixed content.
      const after = await fsp.stat(filePath).catch(() => null);
      if (!after || after.size !== st.size || after.mtimeMs !== st.mtimeMs ||
          after.ino !== st.ino || after.dev !== st.dev) {
        throw new Error('The file changed while it was being hashed. Try again.');
      }
      return { sha256: m[1], size: st.size, engine: 'Rust helper', ms: Date.now() - started };
    }
    // Fall through to Node implementation if the helper failed.
  }
  const hash = crypto.createHash('sha256');
  let doneBytes = 0, lastSent = 0;
  const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  if (activeJob) activeJob.stream = stream;
  for await (const chunk of stream) {
    if (activeJob && activeJob.cancelled) { stream.destroy(); throw new Error('Cancelled.'); }
    hash.update(chunk);
    doneBytes += chunk.length;
    if (Date.now() - lastSent > 120 || doneBytes >= st.size) {
      lastSent = Date.now();
      sendProgress({ phase, bytesDone: doneBytes, bytesTotal: st.size,
        percent: st.size ? Math.round(1000 * doneBytes / st.size) / 10 : 100,
        message: 'Computing SHA-256…' });
    }
  }
  const after = await fsp.stat(filePath).catch(() => null);
  if (doneBytes !== st.size || !after || after.size !== st.size ||
      after.mtimeMs !== st.mtimeMs || after.ino !== st.ino || after.dev !== st.dev) {
    throw new Error('The file changed while it was being hashed. Try again.');
  }
  return { sha256: hash.digest('hex'), size: st.size, engine: 'Node fallback', ms: Date.now() - started };
}

/* ---------- plans ---------- */
function prunePlans() {
  const now = Date.now();
  for (const [id, plan] of plans) if (plan.expires < now) plans.delete(id);
}
async function createPlan(payload) {
  prunePlans();
  const action = String(payload.action || '');
  if (!['format', 'bootable'].includes(action)) throw new Error('Invalid action.');
  const dev = await requireEligibleDevice(String(payload.devicePath || ''));
  let steps, params = {}, warnings = [];
  if (action === 'format') {
    const filesystem = String(payload.filesystem || '');
    const labelCheck = core.validateLabel(filesystem, String(payload.label || ''));
    if (!labelCheck.ok) throw new Error(labelCheck.error);
    params = { filesystem, label: labelCheck.label };
    steps = core.buildFormatSteps(dev, filesystem, labelCheck.label);
  } else {
    const rawIso = String(payload.isoPath || '');
    const isoPath = await fsp.realpath(rawIso).catch(() => rawIso);
    if (core.isForbiddenSystemPath(isoPath)) {
      throw new Error('Files under /proc, /sys and /dev cannot be used here.');
    }
    const inspected = inspectedIsos.get(isoPath);
    if (!inspected) throw new Error('Inspect the ISO image first so its SHA-256 is known.');
    if (core.isoOnDeviceMount(dev, isoPath)) {
      throw new Error('The ISO image is stored on the target device itself. Copy it to another drive first; writing would destroy the source image.');
    }
    const st = await fsp.stat(isoPath).catch(() => null);
    if (!st || !st.isFile() || st.size !== inspected.size || st.mtimeMs !== inspected.mtimeMs ||
        st.ino !== inspected.ino || st.dev !== inspected.devId ||
        st.ctimeMs !== inspected.ctimeMs) {
      inspectedIsos.delete(isoPath);
      throw new Error('The ISO file changed since inspection. Inspect it again.');
    }
    if (inspected.size > dev.sizeBytes) {
      throw new Error(`The ISO (${core.formatBytes(inspected.size)}) is larger than the device (${core.formatBytes(dev.sizeBytes)}).`);
    }
    const expected = String(payload.expectedSha256 || '').trim();
    if (expected) {
      if (!core.isSha256Hex(expected)) throw new Error('The expected SHA-256 is not a valid 64-character hex value.');
      if (!core.checksumsEqual(expected, inspected.sha256)) {
        throw new Error('The ISO SHA-256 does not match the expected value. Refusing to write an unverified image.');
      }
    } else {
      warnings.push('No expected SHA-256 was provided. The image hash is shown for manual comparison with the publisher value.');
    }
    if (!inspected.isIso9660) warnings.push('This file does not contain an ISO 9660 signature. It may not be a bootable ISO image.');
    if (!inspected.hasBootSignature) warnings.push('No MBR boot signature was found. The written drive may not boot on legacy BIOS systems.');
    params = { isoPath, isoSize: inspected.size, isoSha256: inspected.sha256,
      isoMtimeMs: inspected.mtimeMs, isoIno: inspected.ino,
      isoDev: inspected.devId, isoCtimeMs: inspected.ctimeMs };
    steps = core.buildBootableSteps(dev, isoPath, inspected.size);
  }
  const missing = missingTools(action, params.filesystem);
  if (missing.length && !SIMULATE) {
    throw new Error(`Required tools are missing: ${missing.join(', ')}. Install them and try again. USBForge will not improvise.`);
  }
  if (missing.length) warnings.push(`Simulation only: required tools missing on this system (${missing.join(', ')}).`);
  steps = steps.map(step => ({ ...step, argv: resolveStepArgv(step.argv) }));
  const id = crypto.randomBytes(24).toString('hex');
  const plan = {
    id, action, params, steps,
    device: { path: dev.path, name: core.deviceName(dev.path), model: dev.model, serial: dev.serial,
      sizeBytes: dev.sizeBytes, transport: dev.transport },
    expires: Date.now() + PLAN_TTL_MS,
  };
  plans.set(id, plan);
  while (plans.size > 20) plans.delete(plans.keys().next().value);
  return {
    planId: id, action, simulated: SIMULATE, expiresAt: plan.expires,
    device: plan.device, params,
    steps: steps.map(s => ({ kind: s.kind, description: s.description,
      preview: core.previewCommand(s.argv) })),
    warnings,
  };
}

async function simulateSteps(plan) {
  for (const step of plan.steps) {
    if (activeJob.cancelled) throw new Error('Cancelled.');
    sendProgress({ phase: step.kind, percent: 0, message: `[Simulation] ${step.description}` });
    const ticks = step.kind === 'write' ? 24 : step.kind === 'verify' ? 10 : 4;
    for (let i = 1; i <= ticks; i++) {
      await sleep(100);
      if (activeJob.cancelled) throw new Error('Cancelled.');
      sendProgress({ phase: step.kind, percent: Math.round(100 * i / ticks),
        message: `[Simulation] ${step.description}` });
    }
  }
  return { ok: true, simulated: true,
    message: plan.action === 'format'
      ? `[Simulation] ${plan.device.path} would now be ${plan.params.filesystem.toUpperCase()} labeled "${plan.params.label}". No device was touched.`
      : `[Simulation] ISO would now be written to ${plan.device.path} and verified. No device was touched.` };
}

/* Re-pin device identity and mount state immediately before each
   destructive step: the device could have been replugged (node reused by
   another disk) or remounted since the plan was confirmed, and writing to
   a mounted or swapped device must never proceed on stale data. */
async function repinDevice(plan, { allowAutomountUnmount = false } = {}) {
  let dev = await requireEligibleDevice(plan.device.path);
  if (!core.sameDeviceIdentity(plan.device, dev)) {
    throw new Error('The device identity changed during the operation (different serial, model, or size). Refusing to continue.');
  }
  const mounted = () => {
    const m = [...(dev.mountpoints || []), ...(dev.descendantMountpoints || [])];
    for (const part of dev.partitions) m.push(...(part.mountpoints || []));
    return m.filter(x => x && x !== '[SWAP]');
  };
  if (mounted().length && allowAutomountUnmount && findTool('udisksctl')) {
    for (const part of dev.partitions) {
      if ((part.mountpoints || []).length && core.isPartitionPath(part.path) &&
          core.parentDiskPath(part.path) === dev.path) {
        await run(['udisksctl', 'unmount', '-b', part.path],
          { timeoutMs: 60000, trackJob: true });
      }
    }
    dev = await requireEligibleDevice(plan.device.path);
    if (!core.sameDeviceIdentity(plan.device, dev)) {
      throw new Error('The device identity changed during the operation. Refusing to continue.');
    }
  }
  if (mounted().length) {
    throw new Error(`The device is mounted again (${mounted()[0]}). Refusing to write to a mounted device; unmount it and create a new plan.`);
  }
  return dev;
}

async function executeRealSteps(plan) {
  let destructiveStarted = false;
  for (const step of plan.steps) {
    if (activeJob.cancelled) {
      throw new Error(destructiveStarted
        ? 'Cancelled. The device may be partially written and should be reformatted before use.'
        : 'Cancelled.');
    }
    if (['wipe', 'partition', 'mkfs', 'write'].includes(step.kind)) {
      // Desktop automount can grab the device after wipe/partition/
      // mkfs or as the ISO signature appears: unmount-and-recheck is
      // the in-app recovery for every destructive step, not an abort.
      await repinDevice(plan, { allowAutomountUnmount: true });
      if (step.kind === 'write') {
        const st = await fsp.stat(plan.params.isoPath).catch(() => null);
        if (!st || st.size !== plan.params.isoSize ||
            st.mtimeMs !== plan.params.isoMtimeMs ||
            st.ino !== plan.params.isoIno || st.dev !== plan.params.isoDev ||
            st.ctimeMs !== plan.params.isoCtimeMs) {
          throw new Error('The ISO file changed since the plan was created. Inspect it again and create a new plan.');
        }
      }
      destructiveStarted = true;
    }
    sendProgress({ phase: step.kind, percent: 0, message: step.description });
    if (step.kind === 'verify' && plan.action === 'bootable') {
      const r = await run(step.argv, { timeoutMs: 0, trackJob: true, hashStdoutLimit: plan.params.isoSize });
      if (activeJob.cancelled) throw new Error('Cancelled.');
      if (r.code !== 0) throw new Error('Verification read-back failed. The drive contents are not trusted.');
      if (r.hashedBytes !== plan.params.isoSize || !core.checksumsEqual(r.stdoutHash, plan.params.isoSha256)) {
        throw new Error('Verification failed: the data read back does not match the ISO SHA-256. Do not use this drive.');
      }
      sendProgress({ phase: 'verify', percent: 100, message: 'Verification passed: read-back SHA-256 matches the ISO.' });
      continue;
    }
    if (step.kind === 'verify' && plan.action === 'format') {
      let verified = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        await sleep(600);
        const { devices } = await listDevices();
        const dev = devices.find(d => d.path === plan.device.path);
        verified = core.verifyFormatResult(dev, plan.device.path,
          plan.params.filesystem, plan.params.label);
        if (verified.ok) break;
      }
      if (!verified.ok) throw new Error(verified.error);
      sendProgress({ phase: 'verify', percent: 100, message: 'Verification passed: filesystem and label are correct.' });
      continue;
    }
    const isWrite = step.kind === 'write';
    const r = await run(step.argv, {
      timeoutMs: isWrite ? 0 : 180000, trackJob: true,
      onStderr: isWrite ? text => {
        const p = core.parseDdProgress(text);
        if (p && plan.params.isoSize) {
          sendProgress({ phase: 'write', bytesDone: p.bytes, bytesTotal: plan.params.isoSize,
            percent: Math.min(100, Math.round(1000 * p.bytes / plan.params.isoSize) / 10),
            message: 'Writing ISO image…' });
        }
      } : null,
    });
    if (activeJob.cancelled) throw new Error(destructiveStarted
      ? 'Cancelled. The device may be partially written and should be reformatted before use.'
      : 'Cancelled.');
    if (r.code !== 0) {
      const detail = (r.err || '').trim().split('\n').filter(Boolean).slice(-2).join(' ');
      const erasedNote = destructiveStarted && !['unmount', 'lock'].includes(step.kind)
        ? ' The device was already erased or partially written; its old data must not be relied on. Run the operation again to finish it.'
        : '';
      if (step.argv[0] === 'pkexec' && (r.code === 126 || r.code === 127)) {
        throw new Error(`Administrator approval was cancelled or denied.${erasedNote || ' Nothing further was done.'}`);
      }
      if (step.kind === 'unmount' || step.kind === 'lock') {
        throw new Error(`Could not ${step.kind === 'lock' ? 'lock the encrypted volume' : 'unmount'} (${detail || 'device busy'}). Close files using the drive and try again.`);
      }
      throw new Error(`${step.description} failed${r.timedOut ? ' (timed out)' : ''}${detail ? `: ${detail}` : ''}.${erasedNote}`);
    }
    if (step.kind === 'partition') {
      const part = core.partitionPath(plan.device.path, 1);
      let appeared = false;
      for (let i = 0; i < 25 && !appeared; i++) {
        await sleep(200);
        appeared = fs.existsSync(part);
      }
      if (!appeared) throw new Error(`Partition ${part} did not appear after partitioning. Replug the drive and check it before retrying.`);
    }
    sendProgress({ phase: step.kind, percent: 100, message: `${step.description} — done` });
  }
  return { ok: true, simulated: false,
    message: plan.action === 'format'
      ? `${plan.device.path} is now ${plan.params.filesystem.toUpperCase()} labeled "${plan.params.label}".`
      : `Bootable USB created on ${plan.device.path} and verified against the ISO SHA-256.` };
}

async function executePlan(payload) {
  const planId = String(payload.planId || '');
  const job = claimJob(planId || 'execute'); // claimed before any await
  try {
  const plan = plans.get(planId);
    plans.delete(planId); // single-use: consumed even if validation fails below
    if (!plan) throw new Error('This plan is no longer valid. Create a new plan.');
    if (plan.expires < Date.now()) throw new Error('This plan expired. Review the device again and create a new plan.');
    if (payload.acknowledged !== true) {
      throw new Error('Confirm that you understand all data on the device will be erased.');
    }
    if (String(payload.typedName || '').trim() !== core.deviceName(plan.device.path)) {
      throw new Error(`Type the device name "${core.deviceName(plan.device.path)}" exactly to confirm.`);
    }
    // Re-validate against a fresh device list at execution time.
    const dev = await requireEligibleDevice(plan.device.path);
    if (!core.sameDeviceIdentity(plan.device, dev)) {
      throw new Error('The device identity changed since the plan was created (different serial, model, or size). Refusing to continue.');
    }
    if (!SIMULATE) {
      const missing = missingTools(plan.action, plan.params.filesystem);
      if (missing.length) throw new Error(`Required tools are missing: ${missing.join(', ')}.`);
    }
    return SIMULATE ? await simulateSteps(plan) : await executeRealSteps(plan);
  } finally { releaseJob(job); }
}

/* ---------- eject / unmount ---------- */
async function ejectDevice(payload, powerOff) {
  const job = claimJob(powerOff ? 'eject' : 'unmount'); // before any await
  try {
  const dev = await requireEjectableDevice(String(payload.devicePath || ''));
  if (SIMULATE) {
    releaseJob(job);
    return { ok: true, simulated: true,
      message: `[Simulation] ${dev.path} would be ${powerOff ? 'ejected' : 'unmounted'}. No device was touched.` };
  }
  if (!findTool('udisksctl')) throw new Error('udisksctl was not found. Eject is unavailable.');
  try {
    if ((dev.mountpoints || []).length) {
      const r = await run(['udisksctl', 'unmount', '-b', dev.path], { timeoutMs: 60000, trackJob: true });
      if (r.code !== 0) {
        throw new Error(`Could not unmount ${dev.path}. Close files using the drive and try again.`);
      }
    }
    for (const h of dev.holders || []) {
      if ((h.mountpoints || []).filter(m => m !== '[SWAP]').length && core.isMapperPath(h.path)) {
        const r = await run(['udisksctl', 'unmount', '-b', h.path], { timeoutMs: 60000, trackJob: true });
        if (r.code !== 0) throw new Error(`Could not unmount ${h.path}. Close files using the drive and try again.`);
      }
    }
    for (const h of dev.holders || []) {
      if (h.type === 'crypt' && core.isPartitionPath(h.parentPath)) {
        await run(['udisksctl', 'lock', '-b', h.parentPath], { timeoutMs: 60000, trackJob: true });
      }
    }
    for (const part of dev.partitions) {
      if ((part.mountpoints || []).length && core.isPartitionPath(part.path) &&
          core.parentDiskPath(part.path) === dev.path) {
        const r = await run(['udisksctl', 'unmount', '-b', part.path], { timeoutMs: 60000, trackJob: true });
        if (r.code !== 0) {
          throw new Error(`Could not unmount ${part.path}. Close files using the drive and try again.`);
        }
      }
    }
    // Verify against a fresh listing before claiming it is safe to remove.
    const fresh = (await listDevices()).devices.find(d => d.path === dev.path);
    const stillMounted = fresh && [...(fresh.mountpoints || []),
      ...(fresh.descendantMountpoints || []),
      ...fresh.partitions.flatMap(part => part.mountpoints || [])]
      .filter(m => m && m !== '[SWAP]');
    if (stillMounted && stillMounted.length) {
      throw new Error(`${dev.path} is still mounted at ${stillMounted[0]}. It is not safe to remove yet.`);
    }
    if (powerOff) {
      const r = await run(['udisksctl', 'power-off', '-b', dev.path], { timeoutMs: 60000, trackJob: true });
      if (r.code !== 0) {
        return { ok: true, simulated: false,
          message: `${dev.path} is unmounted, but power-off is not supported for this device. It is safe to remove.` };
      }
      return { ok: true, simulated: false, message: `${dev.path} ejected. It is safe to remove.` };
    }
    return { ok: true, simulated: false, message: `${dev.path} unmounted.` };
  } finally {
    releaseJob(job);
  }
  } catch (e) { releaseJob(job); throw e; }
}

/* ---------- IPC ---------- */
const INDEX_URL = require('url').pathToFileURL(path.join(__dirname, 'index.html')).href;
function guard(event) {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || frame.url !== INDEX_URL) {
    throw new Error('Blocked sender');
  }
}
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, payload) => { guard(event); return fn(payload || {}); });
}
handle('uf:meta', () => ({ version: app.getVersion(), simulate: SIMULATE, tools: toolsStatus() }));
handle('uf:list-devices', () => listDevices());
handle('uf:create-plan', p => createPlan(p));
handle('uf:execute-plan', p => executePlan(p));
handle('uf:eject', p => ejectDevice(p, true));
handle('uf:unmount', p => ejectDevice(p, false));
handle('uf:cancel', () => {
  if (!activeJob) return { ok: true, message: 'Nothing is running.' };
  activeJob.cancelled = true;
  if (activeJob.child) {
    const child = activeJob.child;
    killProcessGroup(child, 'SIGTERM'); // whole group: pkexec's dd too
    setTimeout(() => killProcessGroup(child, 'SIGKILL'), 3000);
    // A root-owned helper in D-state may survive both: force-settle so
    // the job slot unlocks instead of trapping the app forever.
    setTimeout(() => { if (child.__forceSettle) child.__forceSettle(); }, 8000);
  }
  if (activeJob.stream) { try { activeJob.stream.destroy(); } catch {} }
  return { ok: true, message: 'Cancellation requested.' };
});
handle('uf:pick-file', async ({ kind }) => {
  const filters = kind === 'iso'
    ? [{ name: 'ISO images', extensions: ['iso'] }]
    : [{ name: 'All files', extensions: ['*'] }];
  const result = await dialog.showOpenDialog(win, {
    title: kind === 'iso' ? 'Choose an ISO image' : 'Choose a file',
    properties: ['openFile'], filters,
  });
  if (result.canceled || !result.filePaths.length) return { path: null };
  return { path: result.filePaths[0] };
});
handle('uf:inspect-iso', async ({ isoPath }) => {
  const job = claimJob('inspect'); // claimed before any await
  try {
    const raw = String(isoPath || '');
    if (!path.isAbsolute(raw) || !/\.iso$/i.test(raw)) throw new Error('Choose an .iso image file.');
    const { path: p, stat: st } = await resolveUserFile(raw);
    if (st.size === 0) throw new Error('That ISO file is missing or empty.');
    const fh = await fsp.open(p, 'r');
    let headerInfo;
    try {
      const buf = Buffer.alloc(Math.min(40000, st.size));
      await fh.read(buf, 0, buf.length, 0);
      headerInfo = core.isoHeaderInfo(buf);
    } finally { await fh.close(); }
    const hashed = await hashFile(p, 'iso-hash');
    const after = await fsp.stat(p).catch(() => null);
    if (!after || hashed.size !== st.size || after.size !== st.size ||
        after.mtimeMs !== st.mtimeMs || after.ino !== st.ino || after.dev !== st.dev) {
      throw new Error('The ISO file changed while it was being inspected. Inspect it again.');
    }
    // ctime/ino/dev pin the exact file: a same-size swap with a restored
    // mtime still changes inode or ctime and is refused at plan/write.
    const info = { path: p, size: st.size, mtimeMs: st.mtimeMs,
      ino: after.ino, devId: after.dev, ctimeMs: after.ctimeMs,
      sha256: hashed.sha256, engine: hashed.engine, ...headerInfo };
    inspectedIsos.set(p, info);
    while (inspectedIsos.size > 20) {
      inspectedIsos.delete(inspectedIsos.keys().next().value);
    }
    return info;
  } finally { releaseJob(job); }
});
handle('uf:hash-file', async ({ filePath }) => {
  const job = claimJob('hash'); // claimed before any await
  try {
    const { path: p } = await resolveUserFile(String(filePath || ''));
    const hashed = await hashFile(p, 'checksum');
    return { path: p, ...hashed };
  } finally { releaseJob(job); }
});

/* ---------- window / smoke ---------- */
/* Back law (2026-12-17): closing the window asks Stay / Exit first,
   with stronger wording while work is running; a confirmed exit runs
   cleanup and waits for it, leaving no zombie processes. */
let backLawBusy = 0;
function backLawTrack(fn) {
  backLawBusy++;
  return Promise.resolve().then(fn).finally(() => { backLawBusy--; });
}
const backLaw = installBackLaw({
  app, dialog, ipcMain, appName: 'USBForge',
  runningDetail: 'A USB operation is running. Exiting mid-write will cancel it and the device may be partially written and should be reformatted before use.',
  getRunning: () => !!activeJob,
  ipcGuard: guard,
  cleanup: async () => {
    if (activeJob) {
          activeJob.cancelled = true;
          if (activeJob.stream) { try { activeJob.stream.destroy(); } catch {} }
          if (activeJob.child) killProcessGroup(activeJob.child, 'SIGTERM');
        }
        await waitUntil(() => !activeJob, 10000);
        await killChildrenAndWait(children);
  },
});
function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 800, minWidth: 860, minHeight: 560,
    backgroundColor: '#0a0a0c', title: 'USBForge',
    icon: path.join(__dirname, 'icon-512.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (['https://github.com/ARJ-CODEX', 'https://arj-apps.pages.dev', 'https://arj-donate.pages.dev'].includes(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('will-attach-webview', e => e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  backLaw.guard(win);
  win.loadFile(path.join(__dirname, 'index.html'));
  if (process.argv.includes('--smoke')) runSmoke();
}
async function runSmoke() {
  const js = code => win.webContents.executeJavaScript(code);
  const waitFor = async (expr, timeout = 30000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await js(`!!(${expr})`)) return true;
      await sleep(300);
    }
    return false;
  };
  win.webContents.once('did-finish-load', async () => {
    try {
      await waitFor(`document.querySelector('#deviceList')`);
      await sleep(900);
      const probe = await js(`({title:document.title,
        overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,
        views:document.querySelectorAll('.nav-item').length,
        scripts:document.querySelectorAll('script').length,
        simulateBanner:!document.querySelector('#simulateBanner').hidden})`);
      console.log('SMOKE ' + JSON.stringify(probe));
      const shot = await win.webContents.capturePage();
      await fsp.writeFile(path.join(app.isPackaged ? os.tmpdir() : path.join(__dirname, 'docs'),
        'screenshot.png'), shot.toPNG()).catch(() => {});
      if (SIMULATE) {
        const results = {};
        const clickView = async view => {
          await js(`document.querySelector('[data-view="${view}"]').click()`);
          await sleep(700);
        };
        results.deviceCards = await js(`document.querySelectorAll('.device-card').length`);
        results.eligibleButtons = await js(
          `document.querySelectorAll('[data-action="format"]:not([disabled])').length`);
        results.hostileEscaped = await js(
          `document.querySelectorAll('#content script, #content img[src="x"]').length === 0`);
        // Format flow through the real UI (simulated execution).
        await js(`document.querySelector('[data-device="/dev/sdb"][data-action="format"]').click()`);
        await sleep(600);
        await js(`{const i=document.querySelector('#fmtLabel'); i.value='TEST USB';
          i.dispatchEvent(new Event('input'));}`);
        await js(`document.querySelector('#fmtPlanBtn').click()`);
        results.planShown = await waitFor(`document.querySelector('#planPreview')`, 10000);
        results.previewHasPkexec = await js(
          `document.querySelector('#planPreview').textContent.includes('pkexec') && document.querySelector('#planPreview').textContent.includes('mkfs.vfat')`);
        await js(`{const i=document.querySelector('#confirmName'); i.value='sdb';
          i.dispatchEvent(new Event('input'));
          const c=document.querySelector('#confirmAck'); c.checked=true;
          c.dispatchEvent(new Event('change'));}`);
        await js(`document.querySelector('#executeBtn').click()`);
        results.formatSimulated = await waitFor(
          `document.querySelector('#resultBox') && document.querySelector('#resultBox').textContent.includes('[Simulation]')`, 20000);
        // Plan token rules via the API: wrong name consumes, replay rejected, expiry.
        results.tokenRules = await js(`(async () => {
          const out = {};
          const p1 = await window.usbForge.createPlan({action:'format',devicePath:'/dev/sdb',filesystem:'ext4',label:'data'});
          try { await window.usbForge.executePlan({planId:p1.planId,typedName:'sda',acknowledged:true}); out.wrongName='accepted'; }
          catch (e) { out.wrongName='rejected'; }
          try { await window.usbForge.executePlan({planId:p1.planId,typedName:'sdb',acknowledged:true}); out.replay='accepted'; }
          catch (e) { out.replay='rejected'; }
          const p2 = await window.usbForge.createPlan({action:'format',devicePath:'/dev/nvme0n1',filesystem:'ext4',label:'x'})
            .then(() => 'accepted').catch(() => 'rejected');
          out.systemDiskPlan = p2;
          return out;
        })()`);
        if (process.env.USBFORGE_PLAN_TTL_MS) {
          results.expiry = await js(`(async () => {
            const plan = await window.usbForge.createPlan({action:'format',
              devicePath:'/dev/sdb', filesystem:'fat32', label:'USB'});
            await new Promise(r => setTimeout(r, ${PLAN_TTL_MS + 400}));
            return window.usbForge.executePlan({planId:plan.planId, typedName:'sdb',
              acknowledged:true}).then(() => 'accepted').catch(() => 'rejected');
          })()`);
        }
        results.tokenRulesExtra = await js(`(async () => {
          const out = {};
          const plan = await window.usbForge.createPlan({action:'format',
            devicePath:'/dev/sdb', filesystem:'fat32', label:'USB'});
          try {
            await window.usbForge.executePlan({planId:plan.planId, typedName:'sdb',
              acknowledged:false});
            out.noAck = 'accepted';
          } catch (e) { out.noAck = 'rejected'; }
          return out;
        })()`);
        // Cancel a simulated bootable write.
        const isoPath = process.env.USBFORGE_SMOKE_ISO || '';
        if (isoPath) {
          results.iso = await js(`(async () => {
            const info = await window.usbForge.inspectIso(${JSON.stringify(isoPath)});
            const hashed = await window.usbForge.hashFile(${JSON.stringify(isoPath)});
            return { sha256: info.sha256, match: info.sha256 === hashed.sha256,
              isIso9660: info.isIso9660, engine: info.engine };
          })()`);
          results.cancel = await js(`(async () => {
            const plan = await window.usbForge.createPlan({action:'bootable',
              devicePath:'/dev/sdb', isoPath:${JSON.stringify(isoPath)}});
            const running = window.usbForge.executePlan({planId:plan.planId,
              typedName:'sdb', acknowledged:true})
              .then(() => 'completed').catch(e => String(e.message || e));
            await new Promise(r => setTimeout(r, 900));
            await window.usbForge.cancel();
            return running;
          })()`);
          results.eject = await js(
            `window.usbForge.eject('/dev/sdb').then(r => r.message)`);
          results.ejectSystem = await js(
            `window.usbForge.eject('/dev/nvme0n1').then(() => 'accepted').catch(() => 'rejected')`);
        }
        // Remaining views + reduced motion + overflow.
        for (const v of ['bootable', 'checksum', 'guide', 'support', 'devices']) await clickView(v);
        await js(`{const c=document.querySelector('#reduceMotion'); c.checked=true;
          c.dispatchEvent(new Event('change'));}`);
        results.reducedMotion = await js(`document.body.classList.contains('reduced-motion')`);
        results.overflow = await js(
          `document.documentElement.scrollWidth>document.documentElement.clientWidth`);
        const shot2 = await win.webContents.capturePage();
        await fsp.writeFile(path.join(app.isPackaged ? os.tmpdir() : path.join(__dirname, 'docs'),
          'screenshot-simulate.png'), shot2.toPNG()).catch(() => {});
        console.log('SIMULATE ' + JSON.stringify(results));
      }
    } catch (e) { console.error('SMOKE-FAIL ' + e.message); }
    app.quit();
  });
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    if (activeJob) activeJob.cancelled = true;
    for (const c of children) killProcessGroup(c, 'SIGTERM');
  });
}
