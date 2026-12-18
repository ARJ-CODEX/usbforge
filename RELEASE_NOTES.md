# USBForge 1.0.2

Release date: 2026-12-18. Owner and author: A.R.J.

Scrollability fix release. Native Linux desktop application: AppImage and
.deb (x86_64), **unsigned**; verify downloads against SHA256SUMS before
installing or running.

- Navigation drawer scroll fix: the fixed-height drawer now scrolls
  internally (`overflow-y:auto`), so navigation items below the window
  height are reachable at short window heights and larger font sizes
  instead of being clipped with no scroller.
- Assets: `USBForge-1.0.2-linux-x86_64.AppImage`, `USBForge-1.0.2-linux-amd64.deb`, and `SHA256SUMS`.
- Existing settings and user data are preserved.

## Honest testing status

- Automated test suite: 44 tests, 44 pass, 0 fail (run 2026-12-18 before building).
- Scroll fix verified in the built app.asar of the packaged build.
- Real Ubuntu desktop hardware was **not** tested for this build;
  verification used the automated suite and packaged-file inspection
  in the build environment. The packages are unsigned (no code-signing
  certificate).

---

# USBForge 1.0.1

Back-law release by A.R.J. Native Linux desktop application: AppImage and
.deb (x64), unsigned; verify downloads against SHA256SUMS.

- Closing the window now asks Stay / Exit first, with stronger wording when
  unsaved changes or a running operation would be lost.
- Internal Back/navigation is immediate unless unsaved data or a running
  operation is at stake, then it asks with clear Keep/Discard options.
- A confirmed exit runs cleanup and waits for helper processes to end, so
  no zombie or orphaned processes remain. Saved data and settings are
  preserved.
- Similar-bug audit hardening: helper processes run in their own process group and are group-killed on cancel/timeout/exit (no pipe-holding grandchild can hang or outlive a job), the single job slot is claimed before any await so concurrent operations cannot overwrite each other, ISO/checksum paths are realpath-resolved and refused under /proc, /sys and /dev, post-format verification checks every partition and requires the label, and a CSP-blocked inline style was replaced with a stylesheet class.

---

# USBForge 1.0.0

USB drive toolkit for Ubuntu and Linux by A.R.J.
Official GitHub: https://github.com/ARJ-CODEX
Project: https://github.com/ARJ-CODEX/usbforge

## Highlights

- Device listing with model, serial, size, transport, partitions,
  filesystems, labels, mount points, usage, and health notes.
- Hard safety blocklist: only removable USB or SD/MMC devices can be write
  targets. Internal disks, read-only devices, and disks containing the
  running system are blocked with reasons shown.
- Safe unmount and eject.
- Format FAT32, exFAT, or ext4 with a label, exact command preview,
  type-the-device-name confirmation, expiring single-use plan, pkexec-only
  privileged steps, and post-format verification.
- Bootable USB from ISO with SHA-256 inspection, optional publisher checksum
  enforcement, write progress, cancellation, and read-back verification.
- SHA-256 checksum tool with a bundled Rust helper and Node fallback.

## Downloads

- `USBForge-1.0.0-linux-x86_64.AppImage`
- `USBForge-1.0.0-linux-amd64.deb`

Verify before running:

```sh
sha256sum -c SHA256SUMS
```

Builds are unsigned. The .deb declares system dependencies (including
util-linux, udisks2, policykit-1, and parted). Formatting also needs
mkfs.vfat (dosfstools), mkfs.exfat (exfatprogs), or mkfs.ext4 (e2fsprogs);
missing tools cause the affected action to be refused with the tool named.

## Honest limits

This release was heavy-tested with simulated device lists, mocked eject,
generated ISO images, plan expiry/replay/cancel tests, and file-level
write/verify tests. No real device was formatted or written during testing.
The real-device format and bootable-write paths still need one careful test
on a spare USB drive before being trusted with important media. Raw ISO
writing requires a hybrid ISO image to boot. SMART data is not read because
most USB bridges do not expose it reliably.

Proprietary A.R.J license. By A.R.J.
