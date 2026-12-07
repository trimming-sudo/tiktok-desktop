#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

command -v rsvg-convert >/dev/null 2>&1 || {
  echo "Нужен rsvg-convert (пакет librsvg)." >&2
  exit 1
}

mkdir -p build/icons
for size in 16 24 32 48 64 128 256 512 1024; do
  rsvg-convert -w "$size" -h "$size" assets/icon.svg -o "build/icons/${size}x${size}.png"
done

cp build/icons/512x512.png assets/icon.png
echo "Иконки готовы: build/icons/, assets/icon.png"
