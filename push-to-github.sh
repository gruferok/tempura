#!/usr/bin/env bash
set -euo pipefail

# Скрипт подготовки патча и отправки изменений Tempura Rhythm Lab на GitHub.
# Использование:
#   bash push-to-github.sh                              # проверка, коммит и пуш в feat/web-studio-overhaul
#   bash push-to-github.sh main                         # проверка, коммит и пуш в указанную ветку
#   bash push-to-github.sh --patch [output.patch]       # сформировать локальный .patch файл без пуша
#   REPO_URL=git@github.com:user/repo.git bash push-to-github.sh

REPO_URL="${REPO_URL:-https://github.com/gruferok/tempura.git}"
MODE="push"
TARGET_BRANCH="feat/web-studio-overhaul"
PATCH_FILE="tempura-web-overhaul.patch"

if [[ "${1:-}" == "--patch" ]]; then
  MODE="patch"
  PATCH_FILE="${2:-tempura-web-overhaul.patch}"
elif [[ -n "${1:-}" ]]; then
  TARGET_BRANCH="$1"
fi

COMMIT_MSG="${COMMIT_MSG:-feat: multi-format audio (FLAC/OGG/Opus/M4A/AAC/AIFF/WebM), 3D sprint & Leap of Faith, 1080p 2D notes, osu! navigator, consensus, Neural Lab & FPS/latency HUD}"

echo "[1/4] Проверка юнит-тестов, TypeScript и сборки..."
npx --yes tsx --test src/game/rules.test.ts
npm run lint
npm run build

echo "[2/4] Подготовка Git-репозитория..."
if [ ! -d ".git" ]; then
  git init -b "$TARGET_BRANCH"
else
  git checkout -B "$TARGET_BRANCH"
fi

if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "$REPO_URL"
else
  git remote add origin "$REPO_URL"
fi

echo "[3/4] Индексация файлов и коммит..."
git add -A -- . ':!*.patch' ':!tempura-patch.txt' ':!tempura-overhaul-patch.txt' ':!docs/tempura-overhaul-patch.md'
if git diff --cached --quiet; then
  echo "Нет новых изменений для коммита."
else
  git commit -m "$COMMIT_MSG"
fi

if [[ "$MODE" == "patch" ]]; then
  echo "[4/4] Экспорт патча в '$PATCH_FILE'..."
  if git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
    git format-patch -1 HEAD --stdout > "$PATCH_FILE"
  else
    git show --format=email --patch --stat HEAD > "$PATCH_FILE"
  fi
  echo "Готово! Файл патча сохранён: $PATCH_FILE"
else
  echo "[4/4] Отправка ветки '$TARGET_BRANCH' в '$REPO_URL'..."
  git push -u origin "$TARGET_BRANCH"
  echo "Готово! Ветка '$TARGET_BRANCH' отправлена. Откройте Pull Request на GitHub или переключитесь на main."
fi
