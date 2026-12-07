'use strict';

const {
  app,
  BrowserWindow,
  WebContentsView,
  Menu,
  Tray,
  nativeImage,
  Notification,
  net,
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
const HOME_URL = 'https://www.tiktok.com/explore';
const PARTITION = 'persist:tiktok';
const ICON_PATH = path.join(__dirname, '..', 'assets', 'icon.png');
const SPLASH_PATH = path.join(__dirname, '..', 'splash.html');
const STARTED_AT = Date.now();
const TIMING = process.env.TIKTOK_TIMING === '1';

function timing(label) {
  if (TIMING) console.log(`[timing] ${label}: +${Date.now() - STARTED_AT} ms`);
}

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
]);

app.setName(APP_NAME);
if (process.platform === 'linux') {
  app.setDesktopName('tiktok-desktop.desktop');
  app.commandLine.appendSwitch('class', APP_NAME);
}

// Чуть больший дисковый кеш ускоряет повторные запуски ленты.
app.commandLine.appendSwitch('disk-cache-size', String(256 * 1024 * 1024));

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
let splashView = null;
let splashResizeHandler = null;
let splashFallback = null;
let splashRemovalTimer = null;
let splashRemoved = false;
let splashReady = false;
let splashRemoveRequested = false;

let prefs = {
  alwaysOnTop: false,
  muted: false,
  playbackRate: 1,
  closeToTray: false,
  trayHintShown: false,
};
let hiddenToTray = false;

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

function normalizeRate(value) {
  const allowed = [0.75, 1, 1.25, 1.5, 2];
  const rate = Number(value);
  return allowed.includes(rate) ? rate : 1;
}

function loadPrefs() {
  const state = readState();
  prefs = {
    alwaysOnTop: Boolean(state.alwaysOnTop),
    muted: Boolean(state.muted),
    playbackRate: normalizeRate(state.playbackRate),
    closeToTray: Boolean(state.closeToTray),
    trayHintShown: Boolean(state.trayHintShown),
  };
}

function savePrefs(patch) {
  prefs = { ...prefs, ...patch };
  writeState(patch);
}

function notify(title, body) {
  if (!Notification.isSupported()) return;
  new Notification({ title, body, icon: ICON_PATH, silent: true }).show();
}

function compareVersions(a, b) {
  const left = String(a).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = String(b).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] || 0) - (right[index] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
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

// mailto: и tel: отдаём системе, остальные нестандартные схемы игнорируем.
function openMessagingProtocol(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'mailto:' && url.protocol !== 'tel:') return false;
    shell.openExternal(url.href);
    return true;
  } catch {
    return false;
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
  if (prefs.alwaysOnTop) mainWindow.setAlwaysOnTop(true);
  mainWindow.webContents.setAudioMuted(prefs.muted);

  mainWindow.on('resize', scheduleStateSave);
  mainWindow.on('move', scheduleStateSave);
  mainWindow.on('maximize', scheduleStateSave);
  mainWindow.on('unmaximize', scheduleStateSave);
  mainWindow.on('hide', saveWindowState);

  mainWindow.on('close', (event) => {
    saveWindowState();
    if (isQuitting || !prefs.closeToTray) return;
    event.preventDefault();
    hiddenToTray = true;
    mainWindow.hide();
    if (!prefs.trayHintShown) {
      savePrefs({ trayHintShown: true });
      notify('TikTok свёрнут в трей', 'Приложение продолжает работать. Выход — в меню иконки в трее.');
    }
  });

  mainWindow.webContents.on('page-title-updated', (event) => {
    event.preventDefault();
    mainWindow.setTitle(APP_NAME);
  });

  mainWindow.webContents.on('dom-ready', () => {
    const url = mainWindow.webContents.getURL();
    if (!/^(https?|file):/i.test(url)) return;
    requestSplashRemoval(350);
    applyPlaybackRate();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow.webContents.getURL().startsWith('http')) {
      offlineShown = false;
      timing('site loaded');
      applyPlaybackRate();
    }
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

  const initialUrl = findStartUrl(process.argv) || HOME_URL;
  startSplash();
  timing(`start load ${initialUrl}`);
  loadUrl(initialUrl);
}

function loadHome() {
  loadUrl(HOME_URL);
}

function loadUrl(url) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  offlineShown = false;
  mainWindow.loadURL(url);
}

/* ──────────────────────────────  заставка  ────────────────────────────── */
// Локальная заставка рисуется сразу, а сайт грузится под ней параллельно.

function startSplash() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  splashRemoved = false;
  splashReady = false;
  splashRemoveRequested = false;

  try {
    splashView = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    try {
      splashView.setBackgroundColor('#000000');
    } catch {
      /* старые версии Electron */
    }
    mainWindow.contentView.addChildView(splashView);

    splashResizeHandler = () => {
      if (!splashView || !mainWindow || mainWindow.isDestroyed()) return;
      const [width, height] = mainWindow.getContentSize();
      splashView.setBounds({ x: 0, y: 0, width, height });
    };
    splashResizeHandler();
    mainWindow.on('resize', splashResizeHandler);

    splashView.webContents.once('did-finish-load', () => {
      splashReady = true;
      timing('splash painted');
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible() && !hiddenToTray) {
        mainWindow.show();
      }
      if (splashRemoveRequested) scheduleSplashRemoval(250);
    });

    splashView.webContents.loadFile(SPLASH_PATH).catch(() => removeSplash());
  } catch (error) {
    console.error('Не удалось показать заставку:', error);
    removeSplash();
  }

  if (!splashRemoved) {
    splashFallback = setTimeout(removeSplash, 30000);
  }
}

function requestSplashRemoval(delay = 350) {
  if (splashRemoved) return;
  splashRemoveRequested = true;
  if (!splashView) {
    removeSplash();
    return;
  }
  if (splashReady) scheduleSplashRemoval(delay);
}

function scheduleSplashRemoval(delay) {
  clearTimeout(splashRemovalTimer);
  splashRemovalTimer = setTimeout(removeSplash, delay);
}

function removeSplash() {
  clearTimeout(splashFallback);
  clearTimeout(splashRemovalTimer);
  splashFallback = null;
  splashRemovalTimer = null;

  if (splashRemoved) return;
  splashRemoved = true;
  splashRemoveRequested = false;

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (splashResizeHandler) {
      mainWindow.off('resize', splashResizeHandler);
      splashResizeHandler = null;
    }
    if (splashView) {
      try {
        mainWindow.contentView.removeChildView(splashView);
      } catch {
        /* окно уже закрыто */
      }
      try {
        splashView.webContents.close();
      } catch {
        /* веб-контент уже уничтожен */
      }
      splashView = null;
    }
    if (!mainWindow.isVisible()) {
      if (!hiddenToTray) {
        mainWindow.show();
        mainWindow.focus();
      }
    } else {
      mainWindow.focus();
    }
  }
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

/* ─────────────────────────  полезные функции  ───────────────────────── */

function rateScript(rate) {
  return `(() => {
    window.__tiktokDesktopRate = ${JSON.stringify(rate)};
    const apply = (video) => {
      const target = window.__tiktokDesktopRate || 1;
      if (Math.abs(video.playbackRate - target) > 0.01) video.playbackRate = target;
      if (!video.__tiktokDesktopHooked) {
        video.__tiktokDesktopHooked = true;
        video.addEventListener('ratechange', () => {
          const wanted = window.__tiktokDesktopRate || 1;
          if (Math.abs(video.playbackRate - wanted) > 0.01) video.playbackRate = wanted;
        });
        video.addEventListener('loadedmetadata', () => apply(video));
      }
    };
    let scheduled = false;
    const scan = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        document.querySelectorAll('video').forEach(apply);
      });
    };
    document.querySelectorAll('video').forEach(apply);
    if (!window.__tiktokDesktopObserver) {
      window.__tiktokDesktopObserver = new MutationObserver(scan);
      window.__tiktokDesktopObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
    return window.__tiktokDesktopRate;
  })();`;
}

function applyPlaybackRate() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.executeJavaScript(rateScript(prefs.playbackRate)).catch(() => {});
}

function setPlaybackRate(rate) {
  const value = normalizeRate(rate);
  savePrefs({ playbackRate: value });
  applyPlaybackRate();
}

async function openPictureInPicture(contents = mainWindow?.webContents) {
  if (!contents || contents.isDestroyed()) return;
  try {
    const result = await contents.executeJavaScript(
      `(async () => {
        const videos = Array.from(document.querySelectorAll('video'));
        const video =
          videos.find((item) => !item.paused && item.readyState > 0) ||
          videos.find((item) => item.readyState > 0);
        if (!video) return 'no-video';
        if (document.pictureInPictureElement) {
          try {
            await document.exitPictureInPicture();
            return 'closed';
          } catch {
            return 'error';
          }
        }
        if (!document.pictureInPictureEnabled || typeof video.requestPictureInPicture !== 'function') {
          return 'unsupported';
        }
        try {
          await video.requestPictureInPicture();
          return 'ok';
        } catch {
          return 'error';
        }
      })()`,
      true,
    );

    if (result === 'no-video') {
      notify('Картинка в картинке', 'Видео ещё не загрузилось — попробуйте через секунду.');
    } else if (result === 'unsupported') {
      notify('Картинка в картинке', 'Система не поддерживает этот режим.');
    } else if (result === 'error') {
      notify('Картинка в картинке', 'Не удалось открыть окно. Попробуйте ещё раз.');
    }
  } catch {
    /* страница уже ушла */
  }
}

function copyCurrentLink() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const current = mainWindow.webContents.getURL();
  const url = /^https?:/i.test(current) ? current : HOME_URL;
  clipboard.writeText(url);
  notify('Ссылка скопирована', url);
}

function setMuted(value) {
  savePrefs({ muted: Boolean(value) });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.setAudioMuted(prefs.muted);
  }
}

function setAlwaysOnTop(value) {
  savePrefs({ alwaysOnTop: Boolean(value) });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(prefs.alwaysOnTop);
  }
}

async function togglePlayback() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    await mainWindow.webContents.executeJavaScript(`(() => {
      const video = Array.from(document.querySelectorAll('video')).find((item) => item.readyState > 0);
      if (!video) return null;
      if (video.paused) {
        video.play().catch(() => {});
        return 'playing';
      }
      video.pause();
      return 'paused';
    })()`, true);
  } catch {
    /* ignore */
  }
}

async function checkForUpdates() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const response = await net.fetch(
      'https://api.github.com/repos/trimming-sudo/tiktok-desktop/releases/latest',
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `TikTokDesktop/${app.getVersion()}`,
        },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const release = await response.json();
    const latest = String(release.tag_name || '').replace(/^v/, '');
    if (compareVersions(latest, app.getVersion()) > 0) {
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: 'info',
        title: 'Обновление',
        message: `Доступна версия ${latest}`,
        detail: `У вас TikTok Desktop ${app.getVersion()}.\n\nОткрыть страницу релиза?`,
        buttons: ['Открыть релиз', 'Позже'],
        defaultId: 0,
        cancelId: 1,
      });
      if (choice === 0 && release.html_url) shell.openExternal(release.html_url);
    } else {
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Обновления',
        message: 'У вас последняя версия',
        detail: `TikTok Desktop ${app.getVersion()}`,
        buttons: ['ОК'],
      });
    }
  } catch (error) {
    dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Обновления',
      message: 'Не удалось проверить обновления',
      detail: String(error?.message || error),
      buttons: ['ОК'],
    });
  }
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

function popupOptions() {
  return {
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
  };
}

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'devtools') return;

  contents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank') {
      return { action: 'allow', overrideBrowserWindowOptions: popupOptions() };
    }

    const parsed = parseHttpUrl(url);
    if (!parsed) {
      openMessagingProtocol(url);
      return { action: 'deny' };
    }

    if (isTrustedHost(parsed.hostname) || isAuthHost(parsed.hostname)) {
      return { action: 'allow', overrideBrowserWindowOptions: popupOptions() };
    }

    shell.openExternal(parsed.href);
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (url === 'about:blank') {
      if (contents === mainWindow?.webContents) event.preventDefault();
      return;
    }

    const parsed = parseHttpUrl(url);
    if (!parsed) {
      event.preventDefault();
      openMessagingProtocol(url);
      return;
    }
    if (isInternalUrl(parsed.href)) return;

    event.preventDefault();
    shell.openExternal(parsed.href);
  });

  // Контекстное меню как в браузере: копирование, ссылки, сохранение медиа.
  contents.on('context-menu', (_contextEvent, params) => {
    const template = [];
    const flags = params.editFlags || {};
    const link = parseHttpUrl(params.linkURL);
    const page = parseHttpUrl(params.pageURL || contents.getURL());
    const media = parseHttpUrl(params.srcURL);
    const addSeparator = () => {
      if (template.length && template[template.length - 1].type !== 'separator') {
        template.push({ type: 'separator' });
      }
    };

    if (link) {
      template.push(
        { label: 'Открыть ссылку в браузере', click: () => shell.openExternal(link.href) },
        { label: 'Копировать ссылку', click: () => clipboard.writeText(link.href) },
      );
    }

    if (params.isEditable) {
      addSeparator();
      template.push(
        { role: 'undo', label: 'Отменить', enabled: flags.canUndo !== false },
        { role: 'redo', label: 'Повторить', enabled: flags.canRedo !== false },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать', enabled: flags.canCut !== false },
        { role: 'copy', label: 'Копировать', enabled: flags.canCopy !== false },
        { role: 'paste', label: 'Вставить', enabled: flags.canPaste !== false },
        { role: 'selectAll', label: 'Выделить всё', enabled: flags.canSelectAll !== false },
      );
    } else if ((params.selectionText || '').trim()) {
      addSeparator();
      template.push({ role: 'copy', label: 'Копировать', enabled: flags.canCopy !== false });
    }

    if (media && params.mediaType) {
      addSeparator();
      const label =
        params.mediaType === 'video'
          ? 'Сохранить видео'
          : params.mediaType === 'audio'
            ? 'Сохранить аудио'
            : 'Сохранить изображение';
      template.push({ label, click: () => contents.downloadURL(media.href) });
      if (params.mediaType === 'image') {
        template.push({
          label: 'Открыть изображение в браузере',
          click: () => shell.openExternal(media.href),
        });
      }
    }

    if (page) {
      addSeparator();
      template.push({
        label: 'Копировать ссылку на страницу',
        click: () => {
          clipboard.writeText(page.href);
          notify('Ссылка скопирована', page.href);
        },
      });
    }

    addSeparator();
    template.push(
      {
        label: 'Назад',
        enabled: Boolean(contents.navigationHistory?.canGoBack()),
        click: () => contents.navigationHistory?.goBack(),
      },
      {
        label: 'Вперёд',
        enabled: Boolean(contents.navigationHistory?.canGoForward()),
        click: () => contents.navigationHistory?.goForward(),
      },
      { label: 'Перезагрузить', click: () => contents.reload() },
      { type: 'separator' },
      { label: 'Картинка в картинке', click: () => openPictureInPicture(contents) },
      { role: 'toggleDevTools', label: 'Инструменты разработчика' },
    );

    const target = BrowserWindow.fromWebContents(contents) || mainWindow;
    if (target) Menu.buildFromTemplate(template).popup({ window: target });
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
      'Ctrl+Shift+L — копировать ссылку',
      'Ctrl+Shift+P — картинка в картинке',
      'Ctrl+M — выключить/включить звук',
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
        {
          label: 'Копировать ссылку',
          accelerator: 'CmdOrCtrl+Shift+L',
          click: copyCurrentLink,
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
          label: 'Скорость видео',
          submenu: [0.75, 1, 1.25, 1.5, 2].map((rate) => ({
            label: rate === 1 ? 'Обычная (1×)' : `${String(rate).replace('.', ',')}×`,
            type: 'radio',
            checked: prefs.playbackRate === rate,
            click: () => setPlaybackRate(rate),
          })),
        },
        {
          label: 'Картинка в картинке',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => openPictureInPicture(),
        },
        { type: 'separator' },
        {
          label: 'Поверх всех окон',
          type: 'checkbox',
          checked: prefs.alwaysOnTop,
          click: (item) => setAlwaysOnTop(item.checked),
        },
        {
          label: 'Выключить звук',
          type: 'checkbox',
          checked: prefs.muted,
          accelerator: 'CmdOrCtrl+M',
          click: (item) => setMuted(item.checked),
        },
        {
          label: 'Сворачивать в трей при закрытии',
          type: 'checkbox',
          checked: prefs.closeToTray,
          click: (item) => savePrefs({ closeToTray: item.checked }),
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
        { label: 'Проверить обновления', click: checkForUpdates },
        { type: 'separator' },
        { label: 'Горячие клавиши', click: showShortcuts },
        { label: 'О приложении', click: showAbout },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ────────────────────────────────  трей  ──────────────────────────────── */

function showWindow() {
  hiddenToTray = false;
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
      { label: 'Пауза / продолжить', click: togglePlayback },
      {
        label: 'Выключить звук',
        type: 'checkbox',
        checked: prefs.muted,
        click: (item) => setMuted(item.checked),
      },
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
    loadPrefs();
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
