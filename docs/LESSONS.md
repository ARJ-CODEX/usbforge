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

## Back law (2026-12-17)

- **Lesson:** USBForge closed its window with no Stay/Exit question, so a stray
  close could discard unsaved work or stop a running operation silently, and
  child-process cleanup on quit was fire-and-forget.
- **Fix:** the main process intercepts window `close` (`back-law.js`),
  asks Stay / Exit (stronger wording when the renderer reports unsaved
  changes or running work, or the main process knows work is running), and
  after a confirmed Exit runs cleanup and awaits it (SIGTERM, bounded wait,
  then SIGKILL for survivors) so no zombie/orphaned processes remain.
  Internal Back/navigation is immediate unless unsaved data or a running
  operation would be lost. Smoke/simulation runs bypass the prompt.
- **Reuse:** keep the renderer dirty/running report honest whenever a new
  editor or long operation is added, and cover the guard with
  `tests/back-law.test.mjs`.

## Similar-bug audit (2026-12-17, GameBoostForge patterns)

- **Spawn wrapper:** `run()` settled only on `close` and killed only the
  direct child, so a grandchild inheriting the pipes (e.g. `dd` under
  `pkexec`) could hang the job forever and be orphaned on cancel; the
  cancel SIGKILL escalation timer was `unref()`'d. Fix: shared
  `runProcess` in `back-law.js` — own process group, settle on `exit`
  after a pipe-drain grace, group SIGTERM→SIGKILL on timeout/cancel/exit.
- **Job record overwrite:** `executePlan`/`eject`/inspect/hash checked
  `activeJob` before an `await` and claimed it after, so concurrent calls
  overwrote each other's record and the loser became uncancellable. Fix:
  `claimJob()` synchronously before any await, release only by owner.
- **CSP:** one `style="margin-top:14px"` attribute was blocked by
  `style-src 'self'` (CSSOM `fill.style.width` is fine). Fix: stylesheet
  class; CSP unchanged.
- **Path guard:** renderer-supplied ISO/checksum paths were not
  realpath-checked, so `..`/symlinks could reach `/proc`, `/sys`, `/dev`.
  Fix: `resolveUserFile()` realpaths, refuses those roots, requires a
  regular file; tool lookup ignores relative PATH entries.
- **Read-back sampling:** format verification checked only
  `partitions[0]` and accepted a missing label. Fix:
  `core.verifyFormatResult` requires exactly one partition, the expected
  node, filesystem, and label. Bootable verification already hashed the
  full image.
- **Reuse:** regression tests in `tests/similar-bugs.test.mjs` (real
  grandchild-pipe spawn, traversal/symlink, CSP, all-partitions verify).

## Visual overflow audit (2026-12-17)

- Hostile-seed Electron audit (`tools/ui-overflow.js` +
  `tools/ui-overflow-stub-preload.js`): every view plus format/bootable
  plans and checksum result at 800x600, 1024x768, 1280x800, each also at
  22px root font, with long unbroken device models/serials/paths and huge
  sizes. Found: the target-device `<select>` sized itself to its longest
  option (model + by-id path + size, ~1484px) and widened the card/page;
  the main `#content` scroller hid it from a document-scroll check.
  Fix: selects cap at `max-width:100%` (field selects `width:100%`,
  max 520px), cards/tables/device head/danger box/ack row wrap anywhere,
  grid tracks use `minmax(min(230px,100%),1fr)`. Lesson: audit probes
  must not treat the main content scroller as an excusing scroll wrapper,
  and controls need explicit max-width, not just text wrapping.
  Re-audit: all 40 checks pass.
- **Residual (re-audit):** a concurrent read-only `lsblk` listing could
  overwrite `activeJob.child`, so Cancel would kill the listing and orphan
  the write. Fix: only job-owned runs (`trackJob`) record the job child.
