const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  search: (params) => ipcRenderer.invoke('search', params),
  detail: (hcno) => ipcRenderer.invoke('detail', hcno),
  searchPlatform: (params) => ipcRenderer.invoke('search-platform', params),
  searchTb: (params) => ipcRenderer.invoke('search-tb', params),
  detailTb: (id) => ipcRenderer.invoke('detail-tb', id),
  searchQb: (params) => ipcRenderer.invoke('search-qb', params),
  detailQb: (id) => ipcRenderer.invoke('detail-qb', id),
  detailPlatform: (params) => ipcRenderer.invoke('detail-platform', params),
  previewStandard: (params) => ipcRenderer.invoke('preview-standard', params),
  downloadStandard: (params) => ipcRenderer.invoke('download-standard', params),
  batchDownload: (params) => ipcRenderer.invoke('batch-download', params),
  batchCancel: () => ipcRenderer.invoke('batch-cancel'),
  getDownloadDir: () => ipcRenderer.invoke('get-download-dir'),
  chooseDownloadDir: () => ipcRenderer.invoke('choose-download-dir'),
  openDownloadDir: () => ipcRenderer.invoke('open-download-dir'),
  gbOpen: (params) => ipcRenderer.invoke('gb-open', params),
  gbProbeText: (params) => ipcRenderer.invoke('gb-probe-text', params),
  probeSearch: (params) => ipcRenderer.invoke('probe-search', params),
  qbAccount: () => ipcRenderer.invoke('qb-account'),
  qbStatus: () => ipcRenderer.invoke('qb-status'),
  qbLogin: (params) => ipcRenderer.invoke('qb-login', params),
  qbRegister: () => ipcRenderer.invoke('qb-register'),
  qbDownloadPdf: (params) => ipcRenderer.invoke('qb-download-pdf', params),
  onFileSaved: (cb) => {
    const handler = (event, p) => cb(p);
    ipcRenderer.on('file-saved', handler);
    return () => ipcRenderer.removeListener('file-saved', handler);
  },
  onBatchProgress: (cb) => {
    const handler = (event, data) => cb(data);
    ipcRenderer.on('batch-progress', handler);
    return () => ipcRenderer.removeListener('batch-progress', handler);
  },
  onUpdateStatus: (cb) => {
    const handler = (event, data) => cb(data);
    ipcRenderer.on('update-status', handler);
    return () => ipcRenderer.removeListener('update-status', handler);
  },
  openWindow: (payload) => ipcRenderer.invoke('open-window', payload),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
});
