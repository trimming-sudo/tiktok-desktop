#!/usr/bin/env bash
# Локальная установка без root: собирает AppImage и кладёт ярлык в меню.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Не найден Node.js. Установите nodejs и npm." >&2
  exit 1
fi

echo "→ Устанавливаю зависимости…"
npm install

echo "→ Собираю приложение…"
if [ "${SKIP_BUILD:-0}" != "1" ]; then
  npm run dist
fi

APPIMAGE="$(ls -1t dist/*.AppImage | head -n 1)"
BIN_DIR="${HOME}/.local/bin"
DESKTOP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/512x512/apps"

mkdir -p "$BIN_DIR" "$DESKTOP_DIR" "$ICON_DIR"

install -m 755 "$APPIMAGE" "$BIN_DIR/tiktok-desktop"
install -m 644 build/icons/512x512.png "$ICON_DIR/tiktok-desktop.png"

cat > "$DESKTOP_DIR/tiktok-desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=TikTok
Comment=Неофициальный клиент TikTok
Exec=${BIN_DIR}/tiktok-desktop %U
Icon=tiktok-desktop
Terminal=false
Categories=AudioVideo;Video;
StartupWMClass=TikTok
StartupNotify=true
EOF

chmod 644 "$DESKTOP_DIR/tiktok-desktop.desktop"
update-desktop-database "$DESKTOP_DIR" 2>/dev/null || true
gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" 2>/dev/null || true

echo
echo "Готово. Запуск: tiktok-desktop"
echo "Ярлык «TikTok» появился в меню приложений."
echo "Если AppImage не стартует из-за FUSE: $BIN_DIR/tiktok-desktop --appimage-extract-and-run"
