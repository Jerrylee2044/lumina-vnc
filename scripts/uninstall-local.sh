#!/usr/bin/env bash
set -euo pipefail
DEST="$HOME/.local/opt/lumina-vnc"
BIN="$HOME/.local/bin/lumina-vnc"
DESKTOP="$HOME/.local/share/applications/lumina-vnc.desktop"
ICON512="$HOME/.local/share/icons/hicolor/512x512/apps/lumina-vnc.png"
ICON256="$HOME/.local/share/icons/hicolor/256x256/apps/lumina-vnc.png"

if pgrep -f "$DEST/lumina-vnc" >/dev/null 2>&1; then
  echo "Lumina VNC 正在运行，请先退出。" >&2
  exit 1
fi
rm -rf "$DEST" "$BIN" "$DESKTOP" "$ICON512" "$ICON256"
echo "已卸载 Lumina VNC（用户配置仍保留在 ~/.config/lumina-vnc，可手动删除）。"
