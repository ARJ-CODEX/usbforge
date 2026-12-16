# Changelog

## 1.0.0

- Initial release by A.R.J.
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
