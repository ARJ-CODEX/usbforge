# Lessons — USBForge

Date: 2026-12-16. Owner: A.R.J.

## Safety design

- A fixture device list must force simulation mode. If fake devices could be
  shown while real execution stayed enabled, a fixture `/dev/sdb` could be
  confused with a real, different `/dev/sdb`. In USBForge, setting a fixture
  always disables real writes, and the banner says so.
- Removable reporting is inconsistent: some USB enclosures report
  `rm=false`. Treating them as eligible would weaken the internal-disk
  blocklist, so USBForge fails closed and explains the block. A blocked
  legitimate drive is an inconvenience; a formatted system disk is not.
- The swap partition's parent disk must be blocked too. Parsing
  `/proc/mounts` for system mounts plus swap catches disks that `lsblk`
  mountpoints alone might miss.
- Device identity must be re-checked at execution time, not just plan time:
  device nodes are reused after replug. Path + size + serial/model must all
  match the reviewed plan, and the plan token is consumed even when
  validation fails, so a failed attempt cannot be retried silently.
- Device-supplied strings (model, serial, label) are hostile input. They are
  stripped of control characters in the main process and HTML-escaped in the
  renderer; the simulation fixture carries script/img payloads to prove it.

## Testing

- Destructive paths were never exercised on a real device. Coverage came
  from mocked `lsblk` fixtures (system-disk traps, rm=false enclosure,
  read-only, root-on-USB, hostile names), simulated execution with progress
  and cancellation, plan expiry/replay/wrong-name/no-acknowledgement
  rejection, generated ISO hashing against `sha256sum`, and a file-level
  `dd` write/read-back hash test using the exact command shape.
- A smoke probe initially reported the simulation banner as visible in real
  mode because it checked element existence instead of the `hidden`
  attribute. Probes must assert rendered state, not DOM presence.
- Leftover Electron/Xvfb processes from a failed run held the
  single-instance lock and made later runs exit silently. Check for zombie
  processes before debugging "app does nothing" failures.

## Honest limits carried into release

- Real-device format and bootable write still need one careful test on a
  spare USB drive (pkexec prompt, partition-node appearance timing,
  read-back verification on hardware).
- Cancelling a privileged `dd` sends SIGTERM to `pkexec`; whether the root
  `dd` stops immediately depends on the system. The guide states this.
