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
