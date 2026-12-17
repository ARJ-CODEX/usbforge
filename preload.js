'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('usbForge', {
  reportExitState: state => { ipcRenderer.invoke('back-law:state', state).catch(() => {}); },
  meta: () => ipcRenderer.invoke('uf:meta'),
  listDevices: () => ipcRenderer.invoke('uf:list-devices'),
  createPlan: payload => ipcRenderer.invoke('uf:create-plan', payload),
  executePlan: payload => ipcRenderer.invoke('uf:execute-plan', payload),
  eject: devicePath => ipcRenderer.invoke('uf:eject', { devicePath }),
  unmount: devicePath => ipcRenderer.invoke('uf:unmount', { devicePath }),
  cancel: () => ipcRenderer.invoke('uf:cancel'),
  pickFile: kind => ipcRenderer.invoke('uf:pick-file', { kind }),
  inspectIso: isoPath => ipcRenderer.invoke('uf:inspect-iso', { isoPath }),
  hashFile: filePath => ipcRenderer.invoke('uf:hash-file', { filePath }),
  onProgress: callback => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('uf:progress', listener);
    return () => ipcRenderer.removeListener('uf:progress', listener);
  },
});
