# Security Policy

## 安全设计说明

WarpDrop 面向**同一受信任局域网（家庭/办公室 Wi-Fi）**设计，内置以下安全防护机制：

- **默认需确认接收**：除非用户在设置中主动开启「自动接收」或对特定设备点击「信任并接收」，任何传入文件都需要手动同意后才会写入磁盘。
- **严格防路径穿越（Path Traversal Protection）**：所有传入的相对路径均经 `sanitizeRelativePath` 与 `safeJoinUnder` 校验，拒绝 `..`、绝对路径及跨目录逃逸。
- **跨平台文件名清洗**：自动转义 Windows 非法字符（`<>:"|?*` 与控制字符）、去除尾部空格/点号并隔离 Windows 保留设备名（`CON`、`NUL`、`COM1` 等）。
- **防覆盖保护**：同名文件与文件夹默认自动递增重命名（如 `file (1).zip`），不会静默覆盖现有数据。
- **Electron 进程隔离**：渲染进程强制启用 `contextIsolation: true`、`nodeIntegration: false` 及严格的 Content Security Policy (CSP)。
- **逐块完整性校验**：每个数据块均附带 CRC32 校验和，防止局域网传输损坏。

> **公共 Wi-Fi 使用建议**：WarpDrop 的默认协议优先追求局域网极致吞吐（未启用 TLS 握手加密）。在不信任的公共 Wi-Fi 环境下，请关闭「自动接收」并避免传输高度敏感机密文件。

## 漏洞反馈

如发现安全漏洞，请勿直接在公开 Issue 中披露利用细节，请通过 GitHub Security Advisories（Private vulnerability reporting）私密提交，我们将在收到后尽快响应并修复。
