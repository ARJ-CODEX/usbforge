# Rust Assessment — USBForge

Date: 2026-12-16. Owner: A.R.J.

## Candidate

SHA-256 hashing of ISO images and arbitrary files. This is the one
CPU-bound workload in USBForge: a multi-gigabyte ISO hash decides whether
inspection feels instant or stuck. Device listing, classification, plan
building, and UI work are all far below frame budget in JavaScript.

## Measurement

Same 256 MiB random file, three runs each, identical SHA-256 from both
implementations and from the system `sha256sum`:

| Implementation | Run 1 | Run 2 | Run 3 |
| --- | ---: | ---: | ---: |
| Node crypto stream (fallback) | 1,296 ms | 899 ms | 1,315 ms |
| Rust helper (`usbforge-hash`, sha2 crate) | 518 ms | 447 ms | 885 ms |

Page-cache variance is visible in both, but the Rust helper was faster in
every paired comparison (roughly 1.5–2.5x). It reads in 1 MiB blocks,
reports progress on stderr every 64 MiB, and prints `hex bytes` on stdout;
the main process validates both before trusting the result.

## Decision

Ship the Rust helper as a bundled native binary (`extraResources`), with the
Node crypto stream retained as an automatic fallback if the binary is
missing, fails, or reports a byte count that does not match the file size.
The helper only reads the file it is given; it has no device access and no
privileges. The destructive write path itself uses the system `dd` under
`pkexec`, not custom code, so the privileged surface stays small and
auditable.

Everything else stays in JavaScript, consistent with the standing
measure-first rule.
