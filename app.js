'use strict';
const api = window.usbForge;
const $ = sel => document.querySelector(sel);
const esc = v => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

const VIEWS = [
  ['devices', 'Devices', 'Removable drives and safety status'],
  ['format', 'Format', 'Erase and format a removable drive'],
  ['bootable', 'Bootable USB', 'Write an ISO image and verify it'],
  ['checksum', 'Checksum', 'SHA-256 for any file'],
  ['guide', 'Guide', 'Safety rules and instructions'],
  ['support', 'Support and Pro', 'Project support information'],
];
const state = {
  view: 'devices', devices: [], tools: {}, simulate: false,
  selectedDevice: '', isoInfo: null, plan: null, busy: false,
};

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}
function loading(label) {
  return `<div class="loading"><div class="spinner"></div><span>${esc(label)}</span></div>`;
}
function errorBox(message) {
  return `<div class="error-box" role="alert"><strong>Stopped.</strong> ${esc(message)}</div>`;
}

function buildNav() {
  $('#nav').innerHTML = VIEWS.map(([id, label]) =>
    `<button class="nav-item${state.view === id ? ' active' : ''}" data-view="${id}">
       <span class="dot"></span>${esc(label)}</button>`).join('');
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => { showView(btn.dataset.view); closeDrawer(); });
  });
}
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#scrim').hidden = true;
}
function showView(view) {
  state.view = view;
  state.plan = null;
  const meta = VIEWS.find(v => v[0] === view);
  $('#viewTitle').textContent = meta[1];
  $('#viewSub').textContent = meta[2];
  buildNav();
  render();
}
async function refreshDevices() {
  const data = await api.listDevices();
  state.devices = data.devices;
  state.tools = data.tools;
  state.simulate = data.simulate;
  $('#simulateBanner').hidden = !data.simulate;
  if (!state.devices.some(d => d.path === state.selectedDevice && d.eligible)) {
    const first = state.devices.find(d => d.eligible);
    state.selectedDevice = first ? first.path : '';
  }
  return data;
}
function eligibleDevices() { return state.devices.filter(d => d.eligible); }
function deviceOptions(selected) {
  const list = eligibleDevices();
  if (!list.length) return '<option value="">No eligible removable device</option>';
  return list.map(d =>
    `<option value="${esc(d.path)}"${d.path === selected ? ' selected' : ''}>` +
    `${esc(d.model || 'Removable drive')} — ${esc(d.path)} — ${formatBytes(d.sizeBytes)}</option>`).join('');
}
function backButton() {
  return `<div class="toolbar"><button class="btn ghost small" id="backBtn">← Back to devices</button></div>`;
}
function wireBack() {
  const btn = $('#backBtn');
  if (btn) btn.addEventListener('click', () => showView('devices'));
}

/* ---------- shared plan confirmation ---------- */
function planHtml(plan) {
  const d = plan.device;
  const expiry = new Intl.DateTimeFormat('en-US',
    { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(plan.expiresAt));
  return `
  <div class="danger-box" id="planPreview">
    <h3>Final confirmation — this erases the whole device</h3>
    <p><strong>${esc(d.model || 'Removable drive')}</strong><br>
    Device: <span class="mono">${esc(d.path)}</span> ·
    Serial: <span class="mono">${esc(d.serial || 'not reported')}</span> ·
    Size: ${formatBytes(d.sizeBytes)} · Transport: ${esc(d.transport || 'unknown')}</p>
    ${plan.warnings.map(w => `<p>${esc(w)}</p>`).join('')}
    <p>Exact commands, in order. Privileged steps ask for administrator approval:</p>
    <pre class="commands">${plan.steps.map(s => esc(s.preview)).join('\n')}</pre>
    <p>This plan expires at ${esc(expiry)} and can be used only once. The device identity is
    re-checked immediately before writing.</p>
    <div class="field">
      <label for="confirmName">Type the device name <span class="mono">${esc(d.name)}</span> to confirm</label>
      <input type="text" id="confirmName" autocomplete="off" spellcheck="false"
        placeholder="${esc(d.name)}">
    </div>
    <label class="ack-row">
      <input type="checkbox" id="confirmAck">
      <span>I understand that <strong>all data on ${esc(d.path)}</strong> will be permanently erased,
      and I have checked the model, serial, and size against the physical drive.</span>
    </label>
    <div class="toolbar">
      <button class="btn danger" id="executeBtn" disabled>
        ${plan.action === 'format' ? 'Erase and format' : 'Erase and write ISO'}</button>
      <button class="btn ghost" id="planCancelBtn">Cancel</button>
    </div>
    <div class="progress-wrap" id="progressWrap" hidden>
      <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
      <div class="progress-label" id="progressLabel"></div>
      <div class="toolbar"><button class="btn ghost small" id="jobCancelBtn">Cancel operation</button></div>
    </div>
    <div id="resultSlot"></div>
  </div>`;
}
function wirePlan(plan, onDone) {
  const nameInput = $('#confirmName');
  const ack = $('#confirmAck');
  const executeBtn = $('#executeBtn');
  const update = () => {
    executeBtn.disabled = !(nameInput.value.trim() === plan.device.name && ack.checked) || state.busy;
  };
  nameInput.addEventListener('input', update);
  ack.addEventListener('change', update);
  $('#planCancelBtn').addEventListener('click', () => { state.plan = null; render(); });
  $('#jobCancelBtn').addEventListener('click', async () => {
    await api.cancel().catch(() => {});
    toast('Cancellation requested.');
  });
  executeBtn.addEventListener('click', async () => {
    state.busy = true;
    update();
    $('#progressWrap').hidden = false;
    $('#resultSlot').innerHTML = '';
    try {
      const result = await api.executePlan({
        planId: plan.planId, typedName: nameInput.value.trim(), acknowledged: ack.checked,
      });
      $('#resultSlot').innerHTML =
        `<div class="result-box" id="resultBox">${esc(result.message)}</div>`;
      state.plan = null;
      await refreshDevices().catch(() => {});
      if (onDone) onDone(result);
    } catch (e) {
      $('#resultSlot').innerHTML = errorBox(e.message || String(e));
      state.plan = null;
    } finally {
      state.busy = false;
      update();
    }
  });
}
api.onProgress(data => {
  const fill = $('#progressFill');
  const label = $('#progressLabel');
  if (fill && typeof data.percent === 'number') fill.style.width = `${data.percent}%`;
  if (label) {
    const bytes = data.bytesTotal
      ? ` (${formatBytes(data.bytesDone || 0)} of ${formatBytes(data.bytesTotal)})` : '';
    label.textContent = `${data.message || ''}${bytes}` +
      (typeof data.percent === 'number' ? ` — ${data.percent}%` : '');
  }
  const hashFill = $('#hashFill');
  const hashLabel = $('#hashLabel');
  if (hashFill && typeof data.percent === 'number') hashFill.style.width = `${data.percent}%`;
  if (hashLabel) hashLabel.textContent = `${data.message || ''} ${data.percent ?? ''}%`;
});

/* ---------- views ---------- */
function deviceCard(dev) {
  const parts = dev.partitions.length ? `
    <table class="part-table"><thead><tr>
      <th>Partition</th><th>Size</th><th>Filesystem</th><th>Label</th><th>Mount point</th><th>Used</th>
    </tr></thead><tbody>
    ${dev.partitions.map(p => `<tr>
      <td><span class="mono">${esc(p.path)}</span></td>
      <td>${formatBytes(p.sizeBytes)}</td>
      <td>${esc(p.fstype || '—')}</td>
      <td>${esc(p.label || '—')}</td>
      <td>${esc((p.mountpoints || []).join(', ') || '—')}</td>
      <td>${p.usage ? `${formatBytes(p.usage.used)} of ${formatBytes(p.usage.total)}` : '—'}</td>
    </tr>`).join('')}
    </tbody></table>` : '<p class="meta">No partitions detected.</p>';
  const status = dev.eligible
    ? '<span class="pill ok">Eligible target</span>'
    : '<span class="pill bad">Blocked</span>';
  return `
  <article class="card device-card" data-path="${esc(dev.path)}">
    <div class="device-head">
      <div>
        <h3>${esc(dev.model || 'Unknown drive')} ${status}</h3>
        <div class="meta"><span class="mono">${esc(dev.path)}</span> ·
          Serial <span class="mono">${esc(dev.serial || 'not reported')}</span> ·
          ${esc(dev.transport || 'unknown transport')} ·
          ${dev.removable ? 'removable' : 'fixed'}${dev.readOnly ? ' · read-only' : ''} ·
          ${esc(dev.pttype ? dev.pttype.toUpperCase() + ' partition table' : 'no partition table')}</div>
      </div>
      <div class="size">${formatBytes(dev.sizeBytes)}</div>
    </div>
    ${dev.eligible ? '' : `<ul class="block-reasons">${dev.blockReasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`}
    ${parts}
    <details class="health"><summary>Details and health</summary>
      <ul>${(dev.health || []).map(n => `<li>${esc(n)}</li>`).join('')}</ul>
    </details>
    <div class="toolbar" style="margin-top:14px">
      <button class="btn small" data-action="format" data-device="${esc(dev.path)}"
        ${dev.eligible ? '' : 'disabled'}>Format…</button>
      <button class="btn small ghost" data-action="bootable" data-device="${esc(dev.path)}"
        ${dev.eligible ? '' : 'disabled'}>Bootable USB…</button>
      <button class="btn small ghost" data-action="unmount" data-device="${esc(dev.path)}"
        ${dev.eligible ? '' : 'disabled'}>Unmount</button>
      <button class="btn small ghost" data-action="eject" data-device="${esc(dev.path)}"
        ${dev.eligible ? '' : 'disabled'}>Eject</button>
    </div>
  </article>`;
}
async function renderDevices(el) {
  el.innerHTML = loading('Reading devices…');
  try {
    await refreshDevices();
  } catch (e) {
    el.innerHTML = errorBox(e.message || String(e));
    return;
  }
  const missing = Object.entries(state.tools).filter(([, ok]) => !ok).map(([n]) => n);
  el.innerHTML = `
    ${missing.length ? `<div class="error-box">Missing system tools: ${esc(missing.join(', '))}.
      Actions that need them are refused. See the Guide for package names.</div>` : ''}
    <div id="deviceList">
    ${state.devices.length ? state.devices.map(deviceCard).join('')
      : '<div class="card empty">No disks found. Connect a USB drive and refresh.</div>'}
    </div>`;
  el.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const devicePath = btn.dataset.device;
      const action = btn.dataset.action;
      if (action === 'format' || action === 'bootable') {
        state.selectedDevice = devicePath;
        showView(action);
        return;
      }
      btn.disabled = true;
      try {
        const result = action === 'eject' ? await api.eject(devicePath) : await api.unmount(devicePath);
        toast(result.message);
        await refreshDevices();
        render();
      } catch (e) {
        toast(e.message || String(e));
        btn.disabled = false;
      }
    });
  });
}

function renderFormat(el) {
  el.innerHTML = `
    ${backButton()}
    <div class="card">
      <h3>Format a removable drive</h3>
      <p>Formatting erases the entire device and creates one new partition.
      Internal and system disks can never be selected here.</p>
      <div class="field">
        <label for="fmtDevice">Target device</label>
        <select id="fmtDevice">${deviceOptions(state.selectedDevice)}</select>
      </div>
      <div class="field">
        <label for="fmtFs">Filesystem</label>
        <select id="fmtFs">
          <option value="fat32">FAT32 — maximum compatibility, 4 GB file limit</option>
          <option value="exfat">exFAT — large files, cross-platform</option>
          <option value="ext4">ext4 — native Linux, preserves permissions</option>
        </select>
      </div>
      <div class="field">
        <label for="fmtLabel">Volume label</label>
        <input type="text" id="fmtLabel" maxlength="16" value="USB" autocomplete="off">
        <div class="hint" id="fmtLabelHint">FAT32: up to 11 characters, stored in uppercase.</div>
      </div>
      <div class="toolbar">
        <button class="btn" id="fmtPlanBtn" ${eligibleDevices().length ? '' : 'disabled'}>
          Review exact plan…</button>
      </div>
      <div id="planSlot">${state.plan && state.plan.action === 'format' ? planHtml(state.plan) : ''}</div>
    </div>`;
  wireBack();
  const hints = {
    fat32: 'FAT32: up to 11 characters, stored in uppercase.',
    exfat: 'exFAT: up to 15 characters.',
    ext4: 'ext4: up to 16 characters.',
  };
  $('#fmtFs').addEventListener('change', e => { $('#fmtLabelHint').textContent = hints[e.target.value]; });
  $('#fmtDevice').addEventListener('change', e => { state.selectedDevice = e.target.value; });
  if (state.plan && state.plan.action === 'format') wirePlan(state.plan);
  $('#fmtPlanBtn').addEventListener('click', async () => {
    try {
      state.plan = await api.createPlan({
        action: 'format',
        devicePath: $('#fmtDevice').value,
        filesystem: $('#fmtFs').value,
        label: $('#fmtLabel').value,
      });
      $('#planSlot').innerHTML = planHtml(state.plan);
      wirePlan(state.plan);
      $('#confirmName').focus();
    } catch (e) {
      $('#planSlot').innerHTML = errorBox(e.message || String(e));
    }
  });
}

function renderBootable(el) {
  const iso = state.isoInfo;
  el.innerHTML = `
    ${backButton()}
    <div class="card">
      <h3>Create a bootable USB from an ISO image</h3>
      <p>The image replaces the entire device, then USBForge reads it back and
      verifies the SHA-256. All data on the target is erased.</p>
      <div class="field">
        <label>ISO image</label>
        <div class="toolbar">
          <button class="btn ghost" id="pickIsoBtn">Choose ISO…</button>
          <span class="mono" id="isoPath">${iso ? esc(iso.path) : 'No image chosen'}</span>
        </div>
        <div class="progress-wrap" id="hashWrap" hidden>
          <div class="progress-track"><div class="progress-fill" id="hashFill"></div></div>
          <div class="progress-label" id="hashLabel"></div>
        </div>
        ${iso ? `<div class="hint">Size ${formatBytes(iso.size)} ·
          SHA-256 <span class="mono">${esc(iso.sha256)}</span><br>
          ISO 9660 signature: ${iso.isIso9660 ? 'yes' : 'not found'} ·
          Boot signature: ${iso.hasBootSignature ? 'yes' : 'not found'} ·
          Hash engine: ${esc(iso.engine)}</div>` : ''}
      </div>
      <div class="field">
        <label for="expectedHash">Expected SHA-256 from the publisher (recommended)</label>
        <input type="text" id="expectedHash" class="mono" maxlength="64" autocomplete="off"
          spellcheck="false" placeholder="64 hex characters">
        <div class="hint">If provided and it does not match, USBForge refuses to write.</div>
      </div>
      <div class="field">
        <label for="bootDevice">Target device</label>
        <select id="bootDevice">${deviceOptions(state.selectedDevice)}</select>
      </div>
      <div class="toolbar">
        <button class="btn" id="bootPlanBtn" ${iso && eligibleDevices().length ? '' : 'disabled'}>
          Review exact plan…</button>
      </div>
      <div id="planSlot">${state.plan && state.plan.action === 'bootable' ? planHtml(state.plan) : ''}</div>
    </div>`;
  wireBack();
  $('#bootDevice').addEventListener('change', e => { state.selectedDevice = e.target.value; });
  if (state.plan && state.plan.action === 'bootable') wirePlan(state.plan);
  $('#pickIsoBtn').addEventListener('click', async () => {
    const picked = await api.pickFile('iso').catch(e => { toast(e.message); return { path: null }; });
    if (!picked.path) return;
    $('#hashWrap').hidden = false;
    try {
      state.isoInfo = await api.inspectIso(picked.path);
      state.plan = null;
      render();
    } catch (e) {
      toast(e.message || String(e));
      $('#hashWrap').hidden = true;
    }
  });
  $('#bootPlanBtn').addEventListener('click', async () => {
    try {
      state.plan = await api.createPlan({
        action: 'bootable',
        devicePath: $('#bootDevice').value,
        isoPath: state.isoInfo.path,
        expectedSha256: $('#expectedHash').value.trim(),
      });
      $('#planSlot').innerHTML = planHtml(state.plan);
      wirePlan(state.plan);
      $('#confirmName').focus();
    } catch (e) {
      $('#planSlot').innerHTML = errorBox(e.message || String(e));
    }
  });
}

function renderChecksum(el) {
  el.innerHTML = `
    ${backButton()}
    <div class="card">
      <h3>SHA-256 checksum</h3>
      <p>Compute the SHA-256 of any file and compare it with an expected value.</p>
      <div class="toolbar">
        <button class="btn ghost" id="pickFileBtn">Choose file…</button>
        <span class="mono" id="checksumPath">No file chosen</span>
      </div>
      <div class="progress-wrap" id="hashWrap" hidden>
        <div class="progress-track"><div class="progress-fill" id="hashFill"></div></div>
        <div class="progress-label" id="hashLabel"></div>
        <div class="toolbar"><button class="btn ghost small" id="hashCancelBtn">Cancel</button></div>
      </div>
      <div id="checksumResult"></div>
      <div class="field">
        <label for="compareHash">Expected SHA-256 to compare</label>
        <input type="text" id="compareHash" class="mono" maxlength="64" autocomplete="off"
          spellcheck="false" placeholder="64 hex characters">
      </div>
      <div id="compareResult"></div>
    </div>`;
  wireBack();
  let currentHash = '';
  const compare = () => {
    const expected = $('#compareHash').value.trim();
    const slot = $('#compareResult');
    if (!currentHash || !expected) { slot.innerHTML = ''; return; }
    if (!/^[0-9a-fA-F]{64}$/.test(expected)) {
      slot.innerHTML = '<p><span class="pill warn">Not a valid SHA-256 value</span></p>';
      return;
    }
    slot.innerHTML = expected.toLowerCase() === currentHash
      ? '<p><span class="pill ok">Match</span> The file matches the expected SHA-256.</p>'
      : '<p><span class="pill bad">Mismatch</span> The file does not match the expected SHA-256.</p>';
  };
  $('#compareHash').addEventListener('input', compare);
  $('#hashCancelBtn').addEventListener('click', () => api.cancel().catch(() => {}));
  $('#pickFileBtn').addEventListener('click', async () => {
    const picked = await api.pickFile('file').catch(e => { toast(e.message); return { path: null }; });
    if (!picked.path) return;
    $('#checksumPath').textContent = picked.path;
    $('#hashWrap').hidden = false;
    $('#checksumResult').innerHTML = '';
    try {
      const result = await api.hashFile(picked.path);
      currentHash = result.sha256;
      $('#checksumResult').innerHTML = `
        <p>Size ${formatBytes(result.size)} · ${esc(result.engine)} · ${result.ms} ms</p>
        <p class="mono" id="checksumValue">${esc(result.sha256)}</p>
        <div class="toolbar"><button class="btn ghost small" id="copyHashBtn">Copy SHA-256</button></div>`;
      $('#copyHashBtn').addEventListener('click', async () => {
        await navigator.clipboard.writeText(currentHash).catch(() => {});
        toast('SHA-256 copied.');
      });
      compare();
    } catch (e) {
      $('#checksumResult').innerHTML = errorBox(e.message || String(e));
    } finally {
      $('#hashWrap').hidden = true;
    }
  });
}

function renderGuide(el) {
  el.innerHTML = `<div class="card guide">${window.UF_GUIDE.map(([title, body]) =>
    `<h3>${esc(title)}</h3><p>${esc(body)}</p>`).join('')}</div>`;
}
function renderSupport(el) {
  el.innerHTML = `
    <div class="card">
      <h3>Support and Pro</h3>
      <p>USBForge is free to use. A Pro tier and sponsor options are planned; no
      payment is taken in this version and no checkout is presented.</p>
      <p>Official GitHub: <span class="mono">https://github.com/ARJ-CODEX</span><br>
      Project: <span class="mono">https://github.com/ARJ-CODEX/usbforge</span></p>
      <p>Version 1.0.0 · By A.R.J · Proprietary A.R.J license.</p>
    </div>`;
}

function render() {
  const el = $('#content');
  if (state.view === 'devices') renderDevices(el);
  else if (state.view === 'format') renderFormat(el);
  else if (state.view === 'bootable') renderBootable(el);
  else if (state.view === 'checksum') renderChecksum(el);
  else if (state.view === 'guide') renderGuide(el);
  else if (state.view === 'support') renderSupport(el);
}

$('#menuBtn').addEventListener('click', () => {
  $('#drawer').classList.add('open');
  $('#scrim').hidden = false;
});
$('#scrim').addEventListener('click', closeDrawer);
$('#refreshBtn').addEventListener('click', async () => {
  if (state.view === 'devices') render();
  else { await refreshDevices().catch(e => toast(e.message)); render(); }
});
$('#reduceMotion').addEventListener('change', e => {
  document.body.classList.toggle('reduced-motion', e.target.checked);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeDrawer();
});
buildNav();
render();
