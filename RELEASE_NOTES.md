# USBForge 1.0.2

Release date: December 27, 2026. Owner and author: A.R.J.

Native Linux desktop application: AppImage and .deb (x86_64), unsigned; verify downloads against SHA256SUMS before installing or running.

- Inspect removable USB and SD/MMC drives, eject safely, format FAT32, exFAT, or ext4 with exact command preview and type-the-device-name confirmation, create bootable USB drives from ISO images with SHA-256 inspection and read-back verification, and compute file checksums.
- Hardening: direct-I/O read-back verification with exact count, encrypted-volume holder unmount and lock before formatting, automount recovery on destructive steps, eject and unmount for non-system disks, force-settle for unkillable privileged helpers, swap detection, honest cancel and erased-device messaging, and stale-artifact removal.
- Further hardening: UTF-8-safe tool-output decoding, nested encrypted-volume and volume-group system-mount detection, partition-path validation, fail-closed transport checks, correct filesystem label limits, trusted system-tool resolution, and device identity and mount re-checks before every destructive step.
- The three circular A.R.J link icons (GitHub, A.R.J apps home, and coffee donate) appear in the menu footer above © A.R.J.
- Existing settings and user data are preserved. You can support A.R.J voluntarily through the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. No feature is locked behind a donation.

## Assets

- `USBForge-1.0.2-linux-x86_64.AppImage`
- `USBForge-1.0.2-linux-amd64.deb`
- `RELEASE_NOTES.md`
- `SHA256SUMS` — verify downloads with `sha256sum -c SHA256SUMS`

## License

Proprietary A.R.J License.

---

# USBForge 1.0.1

Back-law release. Owner and author: A.R.J. Native Linux desktop application: AppImage and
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

USB drive toolkit for Ubuntu and Linux. Owner and author: A.R.J.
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


Proprietary A.R.J license.
