# USBForge

USB drive toolkit for Ubuntu and Linux by A.R.J. A native desktop application
(AppImage and .deb) to inspect removable drives, eject safely, format
FAT32/exFAT/ext4, create bootable USB drives from ISO images with SHA-256
verification, and compute file checksums.

Official GitHub: https://github.com/ARJ-CODEX
Project: https://github.com/ARJ-CODEX/usbforge

## Highlights

- **Devices** — model, serial, size, transport, partition table, partitions,
  filesystems, labels, mount points, usage, and health notes for every disk.
- **Hard safety blocklist** — only removable USB or SD/MMC devices can ever be
  write targets. Internal disks, read-only devices, and any disk containing
  the running system (root, home, boot, swap) are blocked with the reason
  shown. Enclosures that report themselves as fixed disks are blocked too.
- **Format** — FAT32, exFAT, or ext4 with a volume label, exact command
  preview, type-the-device-name confirmation, expiring single-use plan, and
  post-format verification.
- **Bootable USB** — ISO inspection with SHA-256, optional publisher checksum
  enforcement, raw write with progress, and a read-back verification pass
  that must match the ISO hash.
- **Checksum** — SHA-256 for any file with progress, cancellation, and
  expected-value comparison, powered by a bundled Rust helper with a Node
  fallback.
- **Safe eject** — unmount all partitions and power off when supported.

## Safety model

Formatting and bootable writing erase the whole target device. USBForge
re-validates the device against a fresh listing immediately before writing,
checks the device identity (path, size, serial/model) against the reviewed
plan, re-checks identity and mount state immediately before every
destructive step, and consumes each plan after one use or two minutes.
System tools are resolved only in fixed root-owned system directories
(never through the inherited PATH), and privileged helpers are passed to
`pkexec` by absolute path. Privileged steps
run only through the system administrator prompt (`pkexec`); there is no
silent sudo and no shell. The renderer is sandboxed with context isolation
and no Node integration, IPC payloads are validated in the main process, and
device-supplied strings are treated as untrusted text.

If a required system tool is missing (`lsblk`, `udisksctl`, `pkexec`,
`wipefs`, `parted`, `dd`, or the relevant `mkfs` tool), the affected action
is refused with the tool named instead of improvising.

## Install

Download the AppImage or .deb from the release page and verify it against
`SHA256SUMS` before running:

```sh
sha256sum -c SHA256SUMS
```

Builds are unsigned. The .deb declares its system dependencies; the AppImage
expects `lsblk`, `udisksctl`, `pkexec`, `wipefs`, `parted`, and `dd` on the
host (standard on Ubuntu desktop installs), plus `mkfs.vfat` (dosfstools),
`mkfs.exfat` (exfatprogs), or `mkfs.ext4` (e2fsprogs) for formatting.

## License

Proprietary A.R.J license. See `LICENSE`.

## Closing and unsaved changes

Closing the USBForge window always asks **Stay** or **Exit** first, so the
app never closes by accident from its main screen. The question is
stronger when there are unsaved changes or work is running, and choosing
Stay leaves everything untouched. Internal Back/navigation is immediate
unless unsaved data or a running operation would be lost. Leaving a form or prepared plan asks whether to discard it or keep editing. While a USB operation is running, navigation asks whether to stay with the progress and Cancel button or cancel the operation and leave.
After you confirm Exit, USBForge stops its own helper processes and waits
for cleanup, so no zombie or orphaned processes are left behind. Saved
data and settings are preserved.

Download USBForge 1.0.2 (AppImage or .deb, Linux x86_64, unsigned) from
the official releases page:
https://github.com/ARJ-CODEX/usbforge/releases — verify your download
against the published `SHA256SUMS` before installing.
