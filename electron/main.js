'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  screen,
  session,
  shell,
  clipboard,
  ipcMain,
  dialog,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const APP_NAME = 'TikTok';
const HOME_URL = 'https://www.tiktok.com/';
const PARTITION = 'persist:tiktok';
const ICON_PATH = path.join(__dirname, '..', 'assets', 'icon.png');

// Притворяемся обычным Chrome: сайт не любит UA со словом Electron.
const CHROME_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
  `(KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

// Домены, которые открываем внутри приложения.
const TRUSTED_SUFFIXES = [
  'tiktok.com',
  'tiktokv.com',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'ttwstatic.com',
  'ttlivecdn.com',
  'ibytedtos.com',
  'byteoversea.com',
  'byteicdn.com',
  'bytedance.com',
];

// Домены входа через сторонние сервисы: открываем во всплывающем окне.
const AUTH_SUFFIXES = [
  'google.com',
  'gstatic.com',
  'googleusercontent.com',
  'recaptcha.net',
  'hcaptcha.com',
  'cloudflare.com',
  'arkoselabs.com',
  'apple.com',
  'icloud.com',
  'facebook.com',
  'fbcdn.net',
  'twitter.com',
  'x.com',
  'twimg.com',
  'instagram.com',
];

const ALLOWED_PERMISSIONS = new Set([
  'media',
  'mediaKeySystem',
  'fullscreen',
  'notifications',
  'clipboard-sanitized-write',
  'display-capture',
  'pointerLock',
]);

app.setName(APP_NAME);
if (process.platform === 'linux') {
  app.setDesktopName('tiktok-desktop.desktop');
  app.commandLine.appendSwitch('class', APP_NAME);
}

// Опционально: аппаратное декодирование видео на Wayland/AMD/Intel.
// Включается только явно: TIKTOK_VAAPI=1 npm start
if (process.env.TIKTOK_VAAPI === '1') {
  app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,VaapiVideoEncoder');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let offlineShown = false;
let saveTimer = null;

/* ─────────────────────────────  состояние  ───────────────────────────── */

function stateFile() {
  return path.join(app.getPath('userData'), 'state.json');
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return {};
  }
}

function writeState(patch) {
  const next = { ...readState(), ...patch };
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify(next, null, 2));
  } catch (error) {
    console.error('Не удалось сохранить состояние окна:', error);
  }
}

function scheduleStateSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWindowState, 400);
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
  writeState({
    bounds: mainWindow.getNormalBounds(),
    maximized: mainWindow.isMaximized(),
  });
}

/* ───────────────────────────────  утилиты  ─────────────────────────────── */

function parseHttpUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url;
  } catch {
    return null;
  }
}

function hostMatches(hostname, suffixes) {
  return suffixes.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`));
}

function isTrustedHost(hostname) {
  return hostMatches(hostname, TRUSTED_SUFFIXES);
}

function isAuthHost(hostname) {
  return hostMatches(hostname, AUTH_SUFFIXES);
}

function isInternalUrl(value) {
  const url = parseHttpUrl(value);
  return Boolean(url) && (isTrustedHost(url.hostname) || isAuthHost(url.hostname));
}

function defaultBounds() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  return {
    width: Math.min(1440, Math.max(980, width - 120)),
    height: Math.min(900, Math.max(620, height - 120)),
  };
}

function sanitizeBounds(saved) {
  if (!saved || typeof saved.width !== 'number' || typeof saved.height !== 'number') {
    return defaultBounds();
  }
  const display = screen.getDisplayMatching(saved);
  const area = display.workArea;
  const width = Math.min(Math.max(saved.width, 980), area.width);
  const height = Math.min(Math.max(saved.height, 620), area.height);
  const x = Math.min(Math.max(saved.x ?? area.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(saved.y ?? area.y, area.y), area.y + area.height - height);
  return { x, y, width, height };
}

/* ────────────────────────────────  окно  ──────────────────────────────── */

function createWindow() {
  const state = readState();
  const bounds = sanitizeBounds(state.bounds);

  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 980,
    minHeight: 620,
    show: false,
    backgroundColor: '#000000',
    title: APP_NAME,
    icon: ICON_PATH,
    autoHideMenuBar: true,
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  if (state.maximized) mainWindow.maximize();
  if (Number.isFinite(state.zoomLevel)) {
    mainWindow.webContents.setZoomLevel(state.zoomLevel);
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('resize', scheduleStateSave);
  mainWindow.on('move', scheduleStateSave);
  mainWindow.on('maximize', scheduleStateSave);
  mainWindow.on('unmaximize', scheduleStateSave);
  mainWindow.on('close', saveWindowState);

  mainWindow.webContents.on('page-title-updated', (event) => {
    event.preventDefault();
    mainWindow.setTitle(APP_NAME);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow.webContents.getURL().startsWith('http')) offlineShown = false;
  });

  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      // -3 = ERR_ABORTED: обычная отмена навигации, это не ошибка.
      if (!isMainFrame || errorCode === -3) return;
      if (!/^https?:/i.test(validatedURL || '')) return;
      showOfflinePage(errorCode, errorDescription);
    },
  );

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (isQuitting) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'error',
      title: APP_NAME,
      message: 'Страница TikTok аварийно завершилась',
      detail: `Причина: ${details.reason}. Перезагрузить?`,
      buttons: ['Перезагрузить', 'Закрыть'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) loadHome();
    else app.quit();
  });

  mainWindow.on('unresponsive', () => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      title: APP_NAME,
      message: 'Приложение не отвечает',
      detail: 'Подождать ещё или перезагрузить страницу?',
      buttons: ['Подождать', 'Перезагрузить'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 1) mainWindow.webContents.reload();
  });

  const initialUrl = findStartUrl(process.argv);
  if (initialUrl) loadUrl(initialUrl);
  else loadHome();
}

function loadHome() {
  loadUrl(HOME_URL);
}

function loadUrl(url) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  offlineShown = false;
  mainWindow.loadURL(url);
}

// Ссылка из командной строки или ярлыка: tiktok-desktop <url>
function findStartUrl(argv) {
  for (const arg of argv) {
    const parsed = parseHttpUrl(arg);
    if (parsed && isTrustedHost(parsed.hostname)) return parsed.href;
  }
  return null;
}

function showOfflinePage(code, description) {
  if (!mainWindow || mainWindow.isDestroyed() || offlineShown) return;
  offlineShown = true;
  mainWindow.loadFile(path.join(__dirname, '..', 'error.html'), {
    query: { code: String(code), desc: description || '' },
  });
}

/* ─────────────────────────────  навигация  ───────────────────────────── */

function navigate(direction) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const history = mainWindow.webContents.navigationHistory;
  if (!history) return;
  if (direction === 'back' && history.canGoBack()) history.goBack();
  if (direction === 'forward' && history.canGoForward()) history.goForward();
}

function openCurrentInBrowser() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const current = mainWindow.webContents.getURL();
  const url = /^https?:/i.test(current) ? current : HOME_URL;
  shell.openExternal(url);
}

function changeZoom(delta) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  const next = Math.min(5, Math.max(-3, contents.getZoomLevel() + delta));
  contents.setZoomLevel(next);
  writeState({ zoomLevel: next });
}

function resetZoom() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.setZoomLevel(0);
  writeState({ zoomLevel: 0 });
}

/* ────────────────────────────  права и сессия  ──────────────────────────── */

function configureSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(CHROME_UA);

  const allow = (permission) => ALLOWED_PERMISSIONS.has(permission);
  ses.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(allow(permission));
  });
  ses.setPermissionCheckHandler((_contents, permission) => allow(permission));

  ses.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({ title: 'Сохранить файл' });
  });
}

/* ─────────────────────────────  окна сайта  ───────────────────────────── */

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'devtools') return;

  contents.setWindowOpenHandler(({ url }) => {
    const parsed = parseHttpUrl(url);
    if (!parsed) return { action: 'deny' };

    if (isTrustedHost(parsed.hostname) || isAuthHost(parsed.hostname)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 760,
          minWidth: 420,
          minHeight: 560,
          backgroundColor: '#111111',
          autoHideMenuBar: true,
          icon: ICON_PATH,
          webPreferences: {
            partition: PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }

    shell.openExternal(parsed.href);
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    const parsed = parseHttpUrl(url);
    if (!parsed) {
      event.preventDefault();
      return;
    }
    if (isInternalUrl(parsed.href)) return;

    event.preventDefault();
    shell.openExternal(parsed.href);
  });

  // Контекстное меню как в браузере: копирование, ссылки, сохранение медиа.
  contents.on('context-menu', (_contextEvent, params) => {
    const template = [];
    const link = parseHttpUrl(params.linkURL);

    if (link) {
      template.push(
        { label: 'Открыть ссылку в браузере', click: () => shell.openExternal(link.href) },
        { label: 'Копировать ссылку', click: () => clipboard.writeText(link.href) },
        { type: 'separator' },
      );
    }

    if (params.isEditable) {
      template.push(
        { role: 'undo', label: 'Отменить', enabled: params.editFlags.canUndo },
        { role: 'redo', label: 'Повторить', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать', enabled: params.editFlags.canCut },
        { role: 'copy', label: 'Копировать', enabled: params.editFlags.canCopy },
        { role: 'paste', label: 'Вставить', enabled: params.editFlags.canPaste },
        { role: 'selectAll', label: 'Выделить всё', enabled: params.editFlags.canSelectAll },
      );
    } else if ((params.selectionText || '').trim()) {
      template.push({ role: 'copy', label: 'Копировать', enabled: params.editFlags.canCopy });
    }

    if (params.mediaType && params.srcURL) {
      const media = parseHttpUrl(params.srcURL);
      if (media) {
        const label =
          params.mediaType === 'video'
            ? 'Сохранить видео'
            : params.mediaType === 'audio'
              ? 'Сохранить аудио'
              : 'Сохранить изображение';
        template.push(
          { label, click: () => contents.downloadURL(media.href) },
          { label: 'Открыть медиа в браузере', click: () => shell.openExternal(media.href) },
        );
      }
    }

    template.push(
      { type: 'separator' },
      {
        label: 'Назад',
        enabled: Boolean(contents.navigationHistory?.canGoBack()),
        click: () => contents.navigationHistory?.goBack(),
      },
      { label: 'Перезагрузить', click: () => contents.reload() },
      { type: 'separator' },
      { role: 'toggleDevTools', label: 'Инструменты разработчика' },
    );

    const target = BrowserWindow.fromWebContents(contents) || mainWindow;
    Menu.buildFromTemplate(template).popup({ window: target });
  });
});

/* ────────────────────────────────  меню  ──────────────────────────────── */

function showShortcuts() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Горячие клавиши',
    message: 'Управление приложением',
    detail: [
      'Alt+← / Alt+→ — назад / вперёд',
      'Ctrl+R — перезагрузить, Ctrl+Shift+R — без кеша',
      'Ctrl+Shift+O — открыть текущую страницу в браузере',
      'Ctrl+ + / Ctrl+ − / Ctrl+0 — масштаб',
      'F11 — полный экран',
      'Ctrl+Shift+I — инструменты разработчика',
      'Ctrl+Q — выход',
    ].join('\n'),
    buttons: ['ОК'],
  });
}

function showAbout() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'О приложении',
    message: `TikTok Desktop ${app.getVersion()}`,
    detail: [
      'Неофициальный клиент TikTok для Linux.',
      `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}.`,
      '',
      'Приложение не связано с TikTok и использует официальный сайт.',
      'Логин и cookies хранятся локально в профиле приложения.',
    ].join('\n'),
    buttons: ['ОК'],
  });
}

function buildMenu() {
  const template = [
    {
      label: 'Файл',
      submenu: [
        {
          label: 'Открыть в браузере',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: openCurrentInBrowser,
        },
        { type: 'separator' },
        {
          label: 'На главную',
          accelerator: 'CmdOrCtrl+Shift+H',
          click: loadHome,
        },
        { type: 'separator' },
        {
          label: 'Перезагрузить',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow?.webContents.reload(),
        },
        {
          label: 'Перезагрузить без кеша',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => mainWindow?.webContents.reloadIgnoringCache(),
        },
        { type: 'separator' },
        {
          label: 'Выход',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: 'Правка',
      submenu: [
        { role: 'undo', label: 'Отменить' },
        { role: 'redo', label: 'Повторить' },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать' },
        { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' },
        { role: 'selectAll', label: 'Выделить всё' },
      ],
    },
    {
      label: 'Вид',
      submenu: [
        {
          label: 'Назад',
          accelerator: 'Alt+Left',
          click: () => navigate('back'),
        },
        {
          label: 'Вперёд',
          accelerator: 'Alt+Right',
          click: () => navigate('forward'),
        },
        { type: 'separator' },
        {
          label: 'Увеличить',
          accelerator: 'CmdOrCtrl+Plus',
          click: () => changeZoom(0.5),
        },
        {
          label: 'Уменьшить',
          accelerator: 'CmdOrCtrl+-',
          click: () => changeZoom(-0.5),
        },
        {
          label: 'Обычный масштаб',
          accelerator: 'CmdOrCtrl+0',
          click: resetZoom,
        },
        { type: 'separator' },
        {
          label: 'Поверх всех окон',
          type: 'checkbox',
          click: (item) => mainWindow?.setAlwaysOnTop(item.checked),
        },
        {
          label: 'Выключить звук',
          type: 'checkbox',
          accelerator: 'CmdOrCtrl+M',
          click: (item) => mainWindow?.webContents.setAudioMuted(item.checked),
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Полный экран' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: 'Инструменты разработчика' },
      ],
    },
    {
      label: 'Справка',
      submenu: [
        { label: 'Горячие клавиши', click: showShortcuts },
        { label: 'О приложении', click: showAbout },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ────────────────────────────────  трей  ──────────────────────────────── */

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  let image;
  try {
    image = nativeImage.createFromPath(ICON_PATH);
  } catch {
    return;
  }
  if (image.isEmpty()) return;

  tray = new Tray(image.resize({ width: 22, height: 22 }));
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Открыть TikTok', click: showWindow },
      { type: 'separator' },
      {
        label: 'Выход',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on('click', showWindow);
}

/* ───────────────────────────────  IPC  ──────────────────────────────── */

ipcMain.on('retry-load', () => {
  offlineShown = false;
  loadHome();
});

ipcMain.on('open-external', (_event, value) => {
  const parsed = parseHttpUrl(value);
  if (parsed) shell.openExternal(parsed.href);
});

/* ────────────────────────────────  старт  ──────────────────────────────── */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const url = findStartUrl(argv);
    showWindow();
    if (url) loadUrl(url);
  });

  app.whenReady().then(() => {
    configureSession();
    buildMenu();
    createWindow();
    createTray();
  });

  app.on('activate', showWindow);

  app.on('before-quit', () => {
    isQuitting = true;
    saveWindowState();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
