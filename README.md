<p align="center">
  <img src="assets/icon.png" alt="TikTok Desktop" width="112">
</p>

<h1 align="center">TikTok Desktop for Linux</h1>

<p align="center">
  Неофициальный настольный клиент TikTok: отдельное окно вместо вкладки браузера,<br>
  сохранённый вход, свои горячие клавиши и установка одним файлом.
</p>

<p align="center">
  <a href="https://github.com/trimming-sudo/tiktok-desktop/releases/latest">
    <img src="https://img.shields.io/github/v/release/trimming-sudo/tiktok-desktop?style=for-the-badge&logo=github&label=release" alt="Release">
  </a>
  <a href="https://github.com/trimming-sudo/tiktok-desktop/actions/workflows/ci.yml">
    <img src="https://github.com/trimming-sudo/tiktok-desktop/actions/workflows/ci.yml/badge.svg" alt="CI">
  </a>
  <img src="https://img.shields.io/badge/platform-Linux-1793d1?style=for-the-badge&logo=linux&logoColor=white" alt="Linux">
  <img src="https://img.shields.io/badge/Electron-45-47848f?style=for-the-badge&logo=electron&logoColor=white" alt="Electron">
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/trimming-sudo/tiktok-desktop?style=for-the-badge" alt="MIT">
  </a>
</p>

![TikTok Desktop в Linux](docs/screenshot.png)

<details>
  <summary>Как выглядит заставка при запуске</summary>
  <img src="docs/splash.png" alt="Заставка TikTok Desktop" width="720">
</details>

Внутри — Chromium из Electron и официальный сайт `tiktok.com`, поэтому видео,
прямые эфиры, комментарии, подписки и сообщения работают как в браузере.
Приложение не переписывает TikTok, а даёт ему нормальное нативное окно.

Окно с заставкой появляется за доли секунды, а лента грузится под ней — не нужно
ждать белую страницу или вкладку браузера.

## Возможности

- **Быстрый запуск**: мгновенная заставка, лента открывается прямо на `/explore`,
  кеш увеличен для повторных запусков.
- **Отдельное окно** с иконкой в доке/на панели задач, без адресной строки и вкладок.
- **Вход сохраняется** между запусками: cookies живут в профиле приложения.
- **Вход через Google, Apple, Facebook и Twitter** открывается внутри приложения,
  остальные внешние ссылки уходят в системный браузер.
- **Скорость видео** 0,75×–2× и **картинка в картинке** — в меню «Вид».
- **Меню на русском** и горячие клавиши: назад/вперёд, перезагрузка, масштаб,
  полный экран, звук, «поверх всех окон», «на главную».
- **Контекстное меню как в браузере**: копировать ссылку, сохранить изображение,
  открыть в браузере.
- **Копирование ссылки** на текущую страницу одним сочетанием.
- **Сворачивание в трей** (по желанию), пауза и звук из меню иконки.
- **Проверка обновлений** прямо из приложения.
- **Страница «нет соединения»** с автоматической перезагрузкой, когда сеть вернётся.
- **Трей, память размера окна, масштаба, скорости и звука**.
- **AppImage и `.deb`**, тёмная иконка и ярлык в меню приложений.

## Скачать

Готовые пакеты лежат на странице
**[последнего релиза](https://github.com/trimming-sudo/tiktok-desktop/releases/latest)**.

| Формат | Файл | Кому |
| --- | --- | --- |
| AppImage | `TikTok-1.1.0.AppImage` | Любой Linux, без root и установки |
| Debian-пакет | `tiktok-desktop_1.1.0_amd64.deb` | Debian, Ubuntu, Mint, Pop!_OS |
| Контрольные суммы | `SHA256SUMS.txt` | Проверка целостности |

### AppImage

```bash
chmod +x TikTok-1.1.0.AppImage
./TikTok-1.1.0.AppImage
```

Если в системе нет FUSE:

```bash
./TikTok-1.1.0.AppImage --appimage-extract-and-run
```

### Debian / Ubuntu / Mint

```bash
sudo apt install ./tiktok-desktop_1.1.0_amd64.deb
```

После установки приложение появится в меню как **TikTok**, запуск из терминала —
`tiktok-desktop`.

### Локальная установка из репозитория

Без root, в `~/.local/bin` и меню приложений:

```bash
npm install
./install.sh
```

### Открыть конкретное видео

```bash
tiktok-desktop "https://www.tiktok.com/@user/video/123456789"
```

## Горячие клавиши

| Клавиши | Действие |
| --- | --- |
| `Alt+←` / `Alt+→` | назад / вперёд |
| `Ctrl+R` | перезагрузить |
| `Ctrl+Shift+R` | перезагрузить без кеша |
| `Ctrl+Shift+O` | открыть текущую страницу в браузере |
| `Ctrl+Shift+L` | копировать ссылку |
| `Ctrl+Shift+P` | картинка в картинке |
| `Ctrl+Shift+H` | на главную |
| `Ctrl+M` | выключить/включить звук |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | масштаб |
| `F11` | полный экран |
| `Ctrl+Shift+I` | инструменты разработчика |
| `Ctrl+Q` | выход |

Меню скрыто, но открывается по `Alt`.

## Разработка

Нужны Node.js 22+ и Linux с графической сессией.

```bash
npm install
npm start
```

Сборка пакетов:

```bash
npm run dist    # dist/TikTok-1.1.0.AppImage и dist/tiktok-desktop_1.1.0_amd64.deb
```

Иконки пересобираются автоматически, для этого нужен `rsvg-convert`
(пакет `librsvg`). Скрипт отдельно:

```bash
npm run icons
```

### Структура

| Путь | Что там |
| --- | --- |
| `electron/main.js` | окно, меню, сессия, навигация, права, трей |
| `electron/preload.js` | мост для страницы «нет соединения» |
| `error.html` | офлайн-экран |
| `assets/icon.svg` | исходник иконки |
| `scripts/make-icons.sh` | генерация PNG всех размеров |
| `install.sh` | локальная установка без root |
| `.github/workflows/` | CI и автосборка релизов |

## Автоматические релизы

При пуше тега вида `v*` GitHub Actions собирает AppImage и `.deb`, считает
`SHA256SUMS.txt` и публикует релиз:

```bash
git tag v1.1.0
git push origin v1.1.0
```

Заметки к релизу можно положить в `.github/release-notes/v1.1.0.md` — workflow
подхватит файл автоматически и дополнит его списком изменений.

## Где хранятся данные

| Что | Где |
| --- | --- |
| Логин и cookies | `~/.config/TikTok/Partitions/tiktok` |
| Размер окна и масштаб | `~/.config/TikTok/state.json` |

Полностью удалить данные: закрыть приложение и удалить `~/.config/TikTok`.

## Удаление

```bash
rm -f ~/.local/bin/tiktok-desktop \
      ~/.local/share/applications/tiktok-desktop.desktop \
      ~/.local/share/icons/hicolor/512x512/apps/tiktok-desktop.png
rm -rf ~/.config/TikTok
```

## Если что-то не работает

- **Видео чёрное или дёргается.** Попробуйте аппаратное декодирование:
  `TIKTOK_VAAPI=1 tiktok-desktop`. На некоторых драйверах лучше наоборот —
  запустить без этой переменной.
- **Не открывается вход через Google.** Google не любит встроенные браузеры.
  Войдите по номеру телефона или почте либо через Apple/Facebook.
- **Кривой масштаб на Wayland/HiDPI.** Запустите с
  `ELECTRON_OZONE_PLATFORM_HINT=auto tiktok-desktop`.
- **Нет звука.** Проверьте вывод в системе (PipeWire/PulseAudio); приложение
  использует системный микшер.
- **«Нет соединения».** Приложение ждёт сеть и перезагрузится само; можно
  нажать «Повторить».
- **Закрыл окно, а музыка продолжает играть.** Включено «Сворачивать в трей при
  закрытии» — откройте иконку в трее и выберите «Выход».
- **Хочется прежнюю версию.** Все релизы лежат на странице
  [Releases](https://github.com/trimming-sudo/tiktok-desktop/releases).

## Дисклеймер

Проект не связан с TikTok и ByteDance. Приложение открывает официальный сайт,
но не является его заменой и может перестать работать при изменениях на стороне
TikTok. Используйте в рамках правил сервиса. Все права на контент и товарные
знаки принадлежат их владельцам.

## Лицензия

[MIT](LICENSE) © 2026 trimming-sudo
