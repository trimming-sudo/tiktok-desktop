'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Минимальный мост для локальной страницы ошибки. Сама лента TikTok
// работает в обычном браузерном окружении без доступа к Node.js.
contextBridge.exposeInMainWorld('tiktokDesktop', Object.freeze({
  retry: () => ipcRenderer.send('retry-load'),
  openExternal: (url) => ipcRenderer.send('open-external', String(url)),
}));
