# Changelog

## 1.0.2 - 2026-12-27

- Reviewer-round fixes: direct-I/O read-back verification with exact
  count, LUKS holder unmount/lock before formatting, automount recovery
  on every destructive step, eject/unmount for non-system disks,
  force-settle for unkillable privileged helpers, swap detection from
  /proc/swaps, tool-cache miss invalidation, mkfs package dependencies,
  honest cancel/erased-device messaging, and stale-artifact removal.

- Self bug-hunt hardening: UTF-8-safe tool-output decoding, nested
  LUKS/LVM system-mount detection, partition-path parent validation,
  transport fail-closed, correct exFAT/ext4 label limits, trusted
  system-tool resolution with absolute pkexec helpers, device identity
  and mount re-checks before every destructive step, ISO change
  re-check before writing, verified eject, and renderer stale-view,
  double-submit, clipboard, and modal-focus fixes.

- Scrollability fix (2026-12-18 audit): the fixed-height navigation
  drawer now scrolls internally (`overflow-y:auto`), so navigation
  items below the window height are reachable at short window heights
  and larger font sizes instead of being clipped with no scroller.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.

## 1.0.1

- Similar-bug audit hardening: process-group runner with exit-settle and group kill, job slot claimed before any await, realpath path guard refusing /proc, /sys and /dev, all-partition format verification, CSP inline style replaced with a stylesheet class, and read-only device listing can no longer overwrite the running job's child record.

- Back law: closing the USBForge window now asks Stay / Exit first, with
  stronger wording when unsaved changes or a running operation would be
  lost. Internal Back/navigation stays immediate unless unsaved data or a
  running operation is at stake, then it asks with clear options.
- Confirmed exit runs cleanup and waits for helper processes to end, so
  no zombie or orphaned processes remain. Saved data/config preserved.
- Unsigned Linux x86_64 AppImage and .deb; verify the SHA-256 checksums.


## 1.0.0

- Initial release. Owner and author: A.R.J.
- Device listing with model, serial, size, transport, partitions,
  filesystems, mount points, usage, and health notes.
- Hard safety blocklist: only removable USB/SD devices are write targets;
  internal, read-only, and system disks are blocked with reasons shown.
- Safe unmount and eject via udisksctl.
- Format FAT32/exFAT/ext4 with label, exact command preview,
  type-the-device-name confirmation, expiring single-use plans, pkexec-only
  privileged steps, and post-format verification.
- Bootable USB from ISO with SHA-256 inspection, optional publisher checksum
  enforcement, write progress, cancellation, and read-back verification.
- SHA-256 checksum tool with a bundled Rust helper and Node fallback.
- Complete in-app guide and GUIDE.md, reduced-motion support, hamburger
  menu, simulation mode for safe testing.
