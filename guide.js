'use strict';
window.UF_GUIDE = [
  ['Safety first — read this',
   'Formatting a drive and creating a bootable USB both erase everything on the target device. ' +
   'There is no undo and no recovery inside USBForge. Before you continue: back up anything you need, ' +
   'unplug every removable drive except the target, and check the model, serial number, and size shown ' +
   'on the confirmation screen against the physical drive in your hand. If anything does not match, stop.'],
  ['What USBForge will never do',
   'USBForge never offers internal disks as write targets. A device must report itself as removable ' +
   'USB or SD/MMC media, must not be read-only, and must not contain the running system (root, home, ' +
   'boot, or swap). Blocked devices are listed with the reason so you can see the protection working. ' +
   'Some USB enclosures report themselves as fixed disks; those are blocked too, deliberately. ' +
   'Privileged steps run only through the system administrator prompt (pkexec). USBForge never uses ' +
   'silent sudo and never runs shell commands from the interface.'],
  ['Devices',
   'Lists every disk with model, serial, size, transport, partition table, partitions, filesystems, ' +
   'labels, mount points, and usage. Expand "Details and health" for notes. Eject unmounts all ' +
   'partitions and powers the device off when the hardware supports it; wait for the confirmation ' +
   'message before removing the drive. Unmount only releases the filesystems.'],
  ['Format',
   'Choose an eligible device, a filesystem, and a label. FAT32 works almost everywhere but limits ' +
   'single files to 4 GB. exFAT suits large files and cross-platform use. ext4 is the native Linux ' +
   'choice and preserves Linux permissions. Labels are limited to 11 characters ' +
   'for FAT32 and exFAT and 16 bytes for ext4. Review the exact command preview, type the device name, ' +
   'and confirm. The plan expires after two minutes and can be used only once. USBForge unmounts the ' +
   'drive, erases old signatures, creates one GPT partition, creates the filesystem, and verifies the ' +
   'result. Formatting destroys all data on the device.'],
  ['Bootable USB',
   'Choose an ISO image. USBForge computes its SHA-256 and shows whether it looks like an ISO 9660 ' +
   'image with a boot signature. Paste the publisher SHA-256 to verify the download; a mismatch blocks ' +
   'the write. The image is written raw, byte for byte, then read back and compared with the ISO hash. ' +
   'Raw writing works for hybrid ISO images, which most current Linux installers are. A non-hybrid ' +
   'image may write and verify correctly yet still not boot; that is a property of the image, not the ' +
   'write. The whole device is replaced by the image, including its partition table, and its usable ' +
   'capacity will appear to shrink until you reformat it.'],
  ['Checksum',
   'Compute the SHA-256 of any file and compare it with an expected value. Hashing uses a bundled Rust ' +
   'helper with an automatic fallback. Large files show progress and can be cancelled.'],
  ['Cancelling',
   'Cancel stops the current step. Cancelling during a write leaves the drive partially written: ' +
   'reformat it before trusting it with data. During a privileged write, cancellation asks the ' +
   'administrator process to stop; on some systems the underlying write may take a few seconds to end. ' +
   'Never unplug a drive while USBForge reports writing or verifying.'],
  ['Missing tools',
   'USBForge needs lsblk and udisksctl to list and eject, pkexec for administrator approval, and ' +
   'wipefs, parted, dd, and the mkfs tool for your chosen filesystem. If a required tool is missing, ' +
   'the affected action is refused with the tool named. On Ubuntu these come from the util-linux, ' +
   'udisks2, policykit-1, parted, dosfstools, exfatprogs, and e2fsprogs packages.'],
  ['Data safety and privacy',
   'USBForge works entirely offline, sends nothing anywhere, and stores no device history. Device ' +
   'names and labels come from the hardware and are treated as untrusted text. The only files read are ' +
   'the images and files you choose.'],
  ['Troubleshooting',
   'Drive not listed: replug it, then Refresh. Drive blocked as not removable: the enclosure reports ' +
   'itself as a fixed disk and USBForge will not override that. Unmount fails: close file manager ' +
   'windows and programs using the drive. Administrator prompt denied: nothing was changed; retry when ' +
   'ready. Verification failed: do not use the drive; try another port or another drive. Capacity looks ' +
   'wrong after a bootable write: reformat the drive to restore a normal partition.'],
  ['Platform notes',
   'USBForge is a native Linux desktop application for Ubuntu and compatible distributions, delivered ' +
   'as AppImage and .deb. Builds are unsigned; verify downloads with the published SHA256SUMS file. ' +
   'Version 1.0.2. Official GitHub: https://github.com/ARJ-CODEX'],
  ['Closing the app and unsaved changes', 'Closing the USBForge window always asks Stay or Exit first, so the app never closes by accident from its main screen. The question is stronger when there are unsaved changes or work is running, and choosing Stay leaves everything untouched. Leaving a form or prepared plan asks whether to discard it or keep editing. While a USB operation is running, navigation asks whether to stay with the progress and Cancel button or cancel the operation and leave; cancelling mid-write can leave the device partially written. After you confirm Exit, USBForge stops its own helper processes and waits for cleanup, so no zombie or orphaned processes are left behind. Your saved data and settings are preserved.'],
];
