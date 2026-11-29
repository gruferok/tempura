const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('tempuraDesktop', {
  isDesktop: true,
  platform: process.platform,
});
