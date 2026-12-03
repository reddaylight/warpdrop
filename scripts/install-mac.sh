#!/usr/bin/env bash
set -euo pipefail

# WarpDrop macOS One-Line Beginner Installer
# 自动识别 Apple Silicon (M系列) / Intel 芯片，下载最新正式版并安装到 /Applications，
# 彻底避免浏览器下载触发的 macOS「无法验证开发者 / 已损坏」拦截弹窗。

REPO="reddaylight/warpdrop"
APP_NAME="WarpDrop.app"
INSTALL_DIR="/Applications"
TARGET_APP="${INSTALL_DIR}/${APP_NAME}"

echo ""
echo "=================================================="
echo "  WarpDrop macOS 一键安装工具（免拦截自动配置）"
echo "=================================================="
echo ""

ARCH="$(uname -m)"
if [[ "${ARCH}" == "arm64" ]]; then
  ARCH_LABEL="Apple Silicon (M1/M2/M3/M4)"
  ASSET_REGEX='WarpDrop-[0-9.]+-arm64-mac\.zip'
else
  ARCH_LABEL="Intel (x64)"
  ASSET_REGEX='WarpDrop-[0-9.]+-mac\.zip'
fi

echo "▶ 检测到本机架构: ${ARCH_LABEL}"
echo "▶ 正在查询 GitHub 最新正式版本..."

RELEASE_JSON="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest")"
TAG_NAME="$(printf '%s' "${RELEASE_JSON}" | grep -oE '"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"' | head -n 1 | sed -E 's/.*"([^"]+)"/\1/')"
DOWNLOAD_URL="$(printf '%s' "${RELEASE_JSON}" | grep -oE "https://github.com/${REPO}/releases/download/[^\"]+${ASSET_REGEX}" | head -n 1)"

if [[ -z "${DOWNLOAD_URL}" ]]; then
  echo "✗ 未找到匹配当前芯片 (${ARCH}) 的安装包，请前往 https://github.com/${REPO}/releases 手动下载。"
  exit 1
fi

echo "▶ 发现最新版本: ${TAG_NAME}"
echo "▶ 开始下载: ${DOWNLOAD_URL}"

TMP_DIR="$(mktemp -d /tmp/warpdrop-install.XXXXXX)"
trap 'rm -rf "${TMP_DIR}"' EXIT

ZIP_PATH="${TMP_DIR}/warpdrop.zip"
curl -fL --progress-bar "${DOWNLOAD_URL}" -o "${ZIP_PATH}"

echo "▶ 正在解压应用包..."
EXTRACT_DIR="${TMP_DIR}/extracted"
mkdir -p "${EXTRACT_DIR}"
ditto -xk "${ZIP_PATH}" "${EXTRACT_DIR}"

FOUND_APP="$(find "${EXTRACT_DIR}" -maxdepth 2 -name "${APP_NAME}" -type d | head -n 1)"
if [[ -z "${FOUND_APP}" ]]; then
  echo "✗ 解压失败：未在压缩包中找到 ${APP_NAME}"
  exit 1
fi

# Close existing WarpDrop instance cleanly if running
pkill -x "WarpDrop" >/dev/null 2>&1 || true
sleep 0.5

echo "▶ 正在安装到 ${TARGET_APP} ..."
if [[ -w "${INSTALL_DIR}" ]]; then
  rm -rf "${TARGET_APP}"
  mv "${FOUND_APP}" "${TARGET_APP}"
  xattr -cr "${TARGET_APP}" 2>/dev/null || true
else
  echo "  (需要管理员密码以写入 /Applications)"
  sudo rm -rf "${TARGET_APP}"
  sudo mv "${FOUND_APP}" "${TARGET_APP}"
  sudo xattr -cr "${TARGET_APP}" 2>/dev/null || true
fi

echo ""
echo "✓ WarpDrop ${TAG_NAME} 安装完成！"
echo "  提示：首次打开若弹出「查找本地网络上的设备」，请务必点击【允许】。"
echo ""
open "${TARGET_APP}"
