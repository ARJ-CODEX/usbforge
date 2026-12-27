'use strict';
/* Back law (A.R.J, 2026-12-17) for Linux/desktop apps.
   Closing the window from the root screen always asks Stay / Exit first.
   The wording is stronger when the renderer reports unsaved changes or a
   running operation, or when the main process knows work is running.
   After a confirmed Exit, cleanup runs and is awaited (bounded) so no
   zombie or orphaned child processes are left behind.
   Smoke/simulation runs bypass the prompt so automated tests can quit. */

/* Process runner (GameBoostForge similar-bug audit, 2026-12-17).
   A wrapper that settles only on 'close' hangs forever when a grandchild
   inherits the stdout/stderr pipes, and killing only the direct child
   orphans that grandchild. This runner spawns the child in its own
   process group, settles on 'exit' after a short pipe-drain grace (or on
   'close', whichever comes first), group-kills any pipe-holding
   grandchild, and on timeout escalates SIGTERM -> SIGKILL to the whole
   group and always settles. */
function killProcessGroup(child, signal) {
  if (!child) return false;
  if (child.pid != null) {
    try { process.kill(-child.pid, signal); return true; } catch {}
  }
  try { return child.kill(signal); } catch { return false; }
}
function runProcess(cmd, args, opts = {}) {
  const { spawn } = require('child_process');
  const { StringDecoder } = require('string_decoder');
  const timeoutMs = opts.timeoutMs == null ? 30000 : opts.timeoutMs;
  const maxBuffer = opts.maxBuffer || 4_000_000;
  return new Promise(resolve => {
    let out = '', err = '', done = false, timedOut = false;
    /* Pipe chunks can split a multi-byte UTF-8 character anywhere;
       decoding each chunk alone (String(d) / out += d) corrupts labels,
       model names and mount points into U+FFFD. Decode through
       StringDecoder and flush the remainder when settling. */
    const outDec = new StringDecoder('utf8');
    const errDec = new StringDecoder('utf8');
    let outBytes = 0;
    let exitCode = null, exitSignal = null, spawnError = null;
    let child = null;
    const timers = [];
    const later = (ms, fn) => { const t = setTimeout(fn, ms); timers.push(t); return t; };
    function settle() {
      if (done) return; done = true;
      if (!opts.onStdout) out += outDec.end();
      err += errDec.end();
      for (const t of timers) clearTimeout(t);
      if (child) {
        try { if (child.stdout) child.stdout.destroy(); } catch {}
        try { if (child.stderr) child.stderr.destroy(); } catch {}
      }
      if (opts.onSettle && child) { try { opts.onSettle(child); } catch {} }
      resolve({ code: spawnError ? -1 : (exitCode == null ? -1 : exitCode),
        signal: exitSignal, out, err: spawnError || err, timedOut,
        maxBufferExceeded: !!settle.maxBufferExceeded });
    }
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'],
        shell: false, detached: true, env: opts.env || process.env,
        windowsHide: true });
    } catch (e) { spawnError = String(e && e.message || e); return settle(); }
    // Last-resort settle for a child that cannot be killed (root-owned
    // pkexec helper in D-state): cancellation escalates SIGTERM ->
    // SIGKILL -> force-settle so the job slot is never locked forever.
    child.__forceSettle = () => { if (exitCode == null) exitCode = -1; settle(); };
    if (opts.onSpawn) { try { opts.onSpawn(child); } catch {} }
    if (child.stdout) child.stdout.on('data', d => {
      if (opts.onStdout) { try { opts.onStdout(d); } catch {} }
      else { outBytes += d.length; if (outBytes <= maxBuffer) out += outDec.write(d); }
      if (!opts.onStdout && outBytes > maxBuffer && !settle.maxBufferExceeded) {
        settle.maxBufferExceeded = true;
        killProcessGroup(child, 'SIGTERM');
        later(500, () => killProcessGroup(child, 'SIGKILL'));
        later(1200, settle);
      }
    });
    if (child.stderr) child.stderr.on('data', d => {
      const text = errDec.write(d);
      if (err.length < 400_000) {
        err += text.slice(0, 400_000 - err.length);
        if (/[\uD800-\uDBFF]$/.test(err)) err = err.slice(0, -1);
      }
      if (opts.onStderr && text) { try { opts.onStderr(text); } catch {} }
    });
    child.on('error', e => { spawnError = String(e && e.message || e); settle(); });
    child.on('exit', (code, signal) => {
      exitCode = code; exitSignal = signal;
      /* 'close' normally follows at once (pipes drained). If it does not,
         a grandchild is holding the pipes: kill the whole group so it is
         not orphaned, then settle without waiting for 'close'. */
      later(200, () => {
        killProcessGroup(child, 'SIGTERM');
        later(300, () => { killProcessGroup(child, 'SIGKILL'); settle(); });
      });
    });
    child.on('close', (code, signal) => {
      if (exitCode == null) exitCode = code;
      if (!exitSignal) exitSignal = signal;
      settle();
    });
    if (timeoutMs > 0) {
      later(timeoutMs, () => {
        timedOut = true;
        killProcessGroup(child, 'SIGTERM');
        later(700, () => killProcessGroup(child, 'SIGKILL'));
        later(1600, settle); // never hang, even if exit never arrives
      });
    }
  });
}
/* Bounded group kill for quit paths: SIGTERM every group, wait briefly,
   SIGKILL survivors, wait briefly again. Always resolves. */
async function killGroupsAndWait(children, { termMs = 700, killMs = 500 } = {}) {
  const list = [...children].filter(c => c && c.exitCode == null && !c.__arjExited);
  if (!list.length) return;
  const exited = list.map(c => new Promise(res => {
    if (c.exitCode != null) return res();
    const done = () => { c.__arjExited = true; res(); };
    c.once('exit', done); c.once('error', done);
  }));
  for (const c of list) killProcessGroup(c, 'SIGTERM');
  await Promise.race([Promise.all(exited), new Promise(r => setTimeout(r, termMs))]);
  const survivors = list.filter(c => !c.__arjExited && c.exitCode == null);
  for (const c of survivors) killProcessGroup(c, 'SIGKILL');
  if (survivors.length) {
    await Promise.race([Promise.all(exited), new Promise(r => setTimeout(r, killMs))]);
  }
}

function isSmokeRun(env = process.env, argv = process.argv) {
  if (argv.includes('--smoke') || argv.includes('--selftest')) return true;
  return Object.keys(env).some(k =>
    /(SMOKE|SIMULATE|SELFTEST)/.test(k) && env[k] && env[k] !== '0');
}

function exitDialogOptions({ appName, dirty = false, running = false, detail = '' }) {
  const name = String(appName || 'This app');
  let message = `Exit ${name}?`;
  let text = 'Choose Stay to keep using the app, or Exit to close it.';
  if (running && dirty) {
    message = `Exit ${name} while work is running and changes are unsaved?`;
    text = 'Exiting now will stop the running operation and discard the ' +
      'unsaved changes. This cannot be undone.';
  } else if (running) {
    message = `Exit ${name} while work is running?`;
    text = 'Exiting now will stop the running operation. ' +
      'Stay to let it finish safely.';
  } else if (dirty) {
    message = `Exit ${name} with unsaved changes?`;
    text = 'Exiting now will discard the unsaved changes. ' +
      'Stay to review or save them first.';
  }
  if (detail) text = `${String(detail).slice(0, 300)}\n\n${text}`;
  return {
    type: running || dirty ? 'warning' : 'question',
    title: `Exit ${name}`,
    message,
    detail: text,
    buttons: ['Stay', 'Exit'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

function waitUntil(predicate, timeoutMs = 10000, intervalMs = 100) {
  return new Promise(resolve => {
    const start = Date.now();
    const tick = () => {
      let ok = false;
      try { ok = !!predicate(); } catch { ok = false; }
      if (ok || Date.now() - start >= timeoutMs) return resolve(ok);
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

/* SIGTERM every tracked child, wait (bounded), then SIGKILL survivors and
   wait again, so a confirmed exit leaves no zombie/orphaned processes. */
async function killChildrenAndWait(children, { termMs = 1500, killMs = 700 } = {}) {
  const list = [...children].filter(c => c && c.exitCode == null && !c.__backLawExited);
  if (!list.length) { children.clear(); return; }
  const exited = list.map(c => new Promise(resolve => {
    if (c.exitCode != null) return resolve();
    const done = () => { c.__backLawExited = true; resolve(); };
    c.once('exit', done);
    c.once('close', done);
    c.once('error', done);
  }));
  for (const c of list) killProcessGroup(c, 'SIGTERM');
  await Promise.race([
    Promise.all(exited),
    new Promise(r => setTimeout(r, termMs)),
  ]);
  const survivors = list.filter(c => !c.__backLawExited && c.exitCode == null);
  for (const c of survivors) killProcessGroup(c, 'SIGKILL');
  if (survivors.length) {
    await Promise.race([
      Promise.all(exited),
      new Promise(r => setTimeout(r, killMs)),
    ]);
  }
  children.clear();
}

function installBackLaw({ app, dialog, ipcMain, appName, getRunning, runningDetail, cleanup, ipcGuard }) {
  let rendererState = { dirty: false, running: false, detail: '' };
  let confirmed = false;
  let asking = false;
  if (ipcMain && typeof ipcMain.handle === 'function') {
    ipcMain.handle('back-law:state', (event, state) => {
      if (ipcGuard) ipcGuard(event);
      rendererState = {
        dirty: !!(state && state.dirty),
        running: !!(state && state.running),
        detail: String((state && state.detail) || '').slice(0, 300),
      };
      return { ok: true };
    });
  }
  function guard(win) {
    if (!win || win.__backLawGuarded) return win;
    win.__backLawGuarded = true;
    win.on('close', async event => {
      if (confirmed || isSmokeRun()) return;
      event.preventDefault();
      if (asking) return;
      asking = true;
      try {
        let mainRunning = false;
        try { mainRunning = !!(getRunning && getRunning()); } catch { mainRunning = false; }
        const running = mainRunning || rendererState.running;
        const detail = rendererState.detail ||
          (running ? String(runningDetail || '') : '');
        const { response } = await dialog.showMessageBox(win, exitDialogOptions({
          appName, dirty: rendererState.dirty, running, detail,
        }));
        if (response === 1) {
          if (cleanup) {
            // Cleanup is bounded inside each app; the outer race only
            // guarantees the user is never trapped in a hung exit.
            await Promise.race([
              Promise.resolve().then(cleanup).catch(() => {}),
              new Promise(r => setTimeout(r, 30000)),
            ]);
          }
          confirmed = true;
          if (win && !win.isDestroyed()) win.close();
          else if (app && typeof app.quit === 'function') app.quit();
        }
      } catch { /* dialog failure: stay open rather than exit silently */ }
      finally { asking = false; }
    });
    return win;
  }
  return { guard, isConfirmed: () => confirmed };
}

module.exports = { isSmokeRun, exitDialogOptions, waitUntil, killChildrenAndWait, installBackLaw, killProcessGroup, runProcess, killGroupsAndWait };
