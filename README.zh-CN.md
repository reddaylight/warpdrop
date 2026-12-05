<div align="center">
  <a href="https://github.com/reddaylight/warpdrop/releases">
    <img src="docs/images/social-preview.png" alt="WarpDrop — macOS & Windows 跨平台极速局域网文件、文件夹与代码文本快传" width="100%" />
  </a>

  <br />
  <br />

  <h1>WarpDrop</h1>
  <p><strong>macOS &amp; Windows 跨平台极速局域网快传 + Telegram 级端到端加密无痕聊天工具 —— 8 通道飙速传大文件 · 防火墙穿透 · X25519 无痕私聊 &amp; 全员群聊 · 表情包 · Markdown/SQL/JSON 实时解析</strong></p>

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong>
  </p>

  <p>
    <a href="https://github.com/reddaylight/warpdrop/releases"><img src="https://img.shields.io/github/v/release/reddaylight/warpdrop?style=flat-square&color=0ea5e9&label=Release" alt="Release" /></a>
    <a href="https://github.com/reddaylight/warpdrop/releases"><img src="https://img.shields.io/github/downloads/reddaylight/warpdrop/total?style=flat-square&color=10b981&label=Downloads" alt="Downloads" /></a>
    <a href="https://github.com/reddaylight/warpdrop/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/reddaylight/warpdrop/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-0ea5e9?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/runtime%20deps-0-6366f1?style=flat-square" alt="Zero Runtime Dependencies" />
    <img src="https://img.shields.io/badge/license-MIT-34d399?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="#下载与安装小白零门槛"><strong>立即下载</strong></a> ·
    <a href="#为什么选择-warpdrop"><strong>核心差异</strong></a> ·
    <a href="#实机界面预览"><strong>界面预览</strong></a> ·
    <a href="#实测基准性能"><strong>实测性能</strong></a> ·
    <a href="#架构与协议概览"><strong>架构原理</strong></a>
  </p>
</div>

---

## 为什么选择 WarpDrop？

同时用 **Mac 和 Windows** 办公/开发的人，几乎都踩过这些坑：
- **Mac 给 Windows 传文件老是超时失败**：Windows 公用 Wi-Fi 防火墙默认全拦截入站端口，小白根本不知道怎么配规则。
- **单流局域网工具遇到 Wi-Fi 抖动就掉速**：传几个 GB 的视频或几千个小文件的项目目录慢如蜗牛。
- **只想把一段 SQL、JSON 或 Markdown 笔记传到另一台电脑**：还得先建个临时文件 → 传过去 → 打开复制 → 再删掉，麻烦得要命。

**WarpDrop** 从底层重构了多通道二进制引擎与防火墙穿透机制，**零外部运行时依赖、纯局域网 P2P 直连**：

| 对比维度 | WarpDrop | 常见单流局域网工具 | 微信 / 网盘中转 |
| :--- | :--- | :--- | :--- |
| **大文件 / 文件夹吞吐** | **8 通道并行 TCP**（最高 12 通道）+ 发送端双缓冲预读 + 接收端 4 路异步落盘 | 单条 TCP / HTTP 连接，易受 Wi-Fi 抖动拖累 | 限速、限大小、先上传再下载 |
| **Windows 公用防火墙拦截** | **开箱即用**：内置常驻出站 TCP `ROLE_SIGNAL` 1ms 反向穿透 + 安装版自动配置防火墙 | Mac → Win 经常超时，需手动放行端口 | 依赖公网与账号登录 |
| **多小文件嵌套目录** | 热连接零握手流水线（> 8,000 文件/秒），完整保留空目录、0B 文件与修改时间 | 逐文件握手慢，或需先手动压缩 | 经常不支持直接传文件夹 |
| **私密聊天、表情包与代码渲染** | **Telegram 级 X25519 + AES-256-GCM 端到端加密聊天**（1v1 + 局域网全员群聊）、**纯内存不落盘**、**任意消息双向删除**、**阅后即焚**、**Emoji/GIF 自定义表情包与快捷回应**，并内置 **Markdown / SQL / JSON** 高亮美化 | 仅纯文本或只能传文件，无加密聊天与表情包 | 聊天记录云端留存、易吞代码缩进 |
| **中途取消与清理** | 任意一端即时取消，**自动安全关闭句柄并删除未完成残余文件** | 常残留损坏半成品文件 | — |
| **隐私与轻量** | **100% 本地局域网直传**，逐块硬件 CRC32 校验，**0 运行时依赖** | 视具体实现而定 | 经过第三方服务器 |

---

## 实机界面预览

### 1. 清透器物浅色风（默认）— 多通道极速文件 & 文件夹直传
告别传统工具的虚线框与杂乱参数贴纸，采用瓷白漫射画布与 3D 珠光触感锚点。直接拖入 GB 级大文件或整个项目目录（也可拖到左侧任意设备卡片秒发），自动启用 **8 通道并行分片**与防火墙**反向穿透**。

<img src="docs/images/preview-files.png" alt="WarpDrop 清透浅色器物风文件与文件夹快传界面" width="100%" />

### 2. 无痕端到端加密私密会话、贴纸与 SQL / Markdown 语法高亮
支持 **1v1 加密私聊** 与左侧置顶 **局域网全员加密群聊**，支持顶栏一键 `剪贴板速发`（文本/截图均可）。消息采用 **X25519 + AES-256-GCM** 逐对端加密且**纯内存不落盘（退出即焚）**，支持**双向撤回删除任意消息**、**双向清空记录**、**定时阅后即焚**、**Emoji & GIF 贴纸收藏**以及同心圆卡片式的 **Markdown / SQL / JSON** 高亮与一键格式化。

<img src="docs/images/preview-text.png" alt="WarpDrop 端到端加密私密会话与 SQL 高亮界面" width="100%" />

### 3. 一键切换 Linear 曜石深色模式
顶栏内置太阳/月牙双主题开关，一键在**清透浅色器物风**与 **Linear 级克制曜石深色模式**间无闪烁切换，并自动记忆偏好。

<img src="docs/images/preview-dark.png" alt="WarpDrop Linear 曜石深色模式双屏预览" width="100%" />

### 4. 全屏 Markdown / 代码阅读器
点击任意消息或文本卡片的「全屏 / 展开」即可进入无干扰阅读视图，支持渲染表格、任务清单、嵌套代码块语法高亮、`源码 / 解析` 切换、一键格式化与按格式自动匹配后缀另存为文件。

<img src="docs/images/preview-viewer.png" alt="WarpDrop 全屏 Markdown 与 SQL 阅读器" width="100%" />

---

## 下载与安装（小白零门槛）

### 🍎 macOS 一键安装（推荐，自动绕过「已损坏 / 无法验证开发者」拦截）

打开 Mac「终端 (Terminal)」，复制粘贴下面一行并回车即可自动识别 **M 系列 / Intel 芯片**、下载最新版、安装到「应用程序」并自动打开：

```bash
curl -fsSL https://raw.githubusercontent.com/reddaylight/warpdrop/main/scripts/install-mac.sh | bash
```

> 首次启动若 macOS 弹出「WarpDrop 想要查找本地网络上的设备」，点击 **允许** 即可。
> 如手动从 **[Releases](https://github.com/reddaylight/warpdrop/releases)** 下载 `.dmg` 安装后遇到拦截，在终端执行一次 `xattr -cr /Applications/WarpDrop.app` 即可。

### 🪟 Windows 安装（推荐标准安装版，自动配置防火墙）

前往 **[GitHub Releases 下载页](https://github.com/reddaylight/warpdrop/releases)** 下载对应安装包：

| 平台 | 架构 | 安装包 | 说明 |
| :--- | :--- | :--- | :--- |
| **Windows** | 64 位 (x64) 标准安装版 | **`WarpDrop-x.y.z-win-x64-setup.exe`** | **强烈推荐**，安装时**自动添加 Windows 防火墙放行规则**（公用+专用网络），卸载自动清理 |
| **Windows** | 64 位 (x64) 便携单文件 | `WarpDrop-x.y.z-win-x64-portable.exe` | 免安装双击即用（内置「一键放行防火墙」与自动反向穿透） |
| **Windows** | 64 位 (x64) 绿色压缩包 | `WarpDrop-x.y.z-win.zip` | 解压后运行 `WarpDrop.exe` |
| **macOS** | Apple Silicon (M1–M4) | `WarpDrop-x.y.z-arm64.dmg` | 手动拖入「应用程序」安装 |
| **macOS** | Intel (x64) | `WarpDrop-x.y.z.dmg` | Intel Mac 手动安装版 |

> **遇到 Windows 蓝色「已保护你的电脑 (SmartScreen)」弹窗怎么办？**
> 个人开源项目未购买付费商业签名证书，首次运行 Windows 会提示未知发布者。点击 **「更多信息 (More info)」→「仍要运行 (Run anyway)」** 即可安全继续；所有版本均附带 `SHA256SUMS.txt` 可供校验。

---

## 核心技术亮点

### 1. 四层防丢包同 Wi-Fi 设备探测
- **多网卡定向子网广播**：优先识别物理 Wi-Fi / 以太网卡，规避 WSL2 / Hyper-V / Docker / VPN 虚拟网卡路由干扰。
- **UDP 组播 (`239.255.77.88:41234`) + 毫秒级单播即时应答**（`HELLO` / `REPLY` / `BYE`）。
- **手动输入局域网 IP 直连**：支持直接输入对端顶部显示的 `IP:端口`。
- **一键 `/24` 网段高速 TCP 扫描**：约 1.5 秒并行扫描当前网段，绕过禁止 UDP 广播的公司/校园路由器。

### 2. 防火墙免配置常驻 `ROLE_SIGNAL` 反向穿透
- 当 Windows 处于公用网络防火墙全拦状态时，设备发现后自动维持一条超轻量出站 TCP 信令通道（`ROLE_SIGNAL`）。
- Mac 向 Windows 发文件或文本且入站被拦截时，经 `ROLE_SIGNAL` **1 ms 触发 Windows 主动出站建立控制连接 + 8 条出站并行数据通道**，全程 **0 依赖入站端口、0 依赖 UDP**。
- **智能路由缓存**：记住曾走反向穿透的对端，后续互传 **0 ms** 直接秒连，无需等待超时探测。

### 3. WarpProto v1 Turbo 高吞吐引擎
- **自适应分片**：`< 2 MB` 整文件热连接流水线；`2–32 MB` 按 `1 MB` 分片；`>= 32 MB` 按 `4 MB` 分片。
- **双缓冲异步预读 + 接收端每通道 4 路异步落盘流水线**（`UV_THREADPOOL_SIZE=32`、`4 MB` Socket 缓冲、`truncate()` 预分配空间）。
- **21 字节极简二进制帧头 + 原生 C++ `zlib.crc32` 逐块硬件校验**、引用计数 LRU 文件句柄池、严格路径穿越与 Windows 保留名过滤、同名自动递增防覆盖。

### 4. Telegram 级端到端加密无痕聊天与零依赖代码解析
- **X25519 + AES-256-GCM 端到端加密**（[src/core/crypto-chat.js](src/core/crypto-chat.js)、[src/core/chat-engine.js](src/core/chat-engine.js)）：每次启动内存生成临时密钥对、HKDF-SHA256 派生独立密钥、顶部 4 图标安全指纹核验、对端重启自动 1ms 换钥恢复。
- **极致隐私保护**：全部消息**纯内存驻留不落盘**（退出软件即焚）；支持**删除自己或对方发的任意消息并同步抹除对方记录**、**一键清空双方/全员历史**、以及 **`15秒 / 1分钟 / 5分钟 / 30分钟` 定时阅后即焚**。
- **局域网全员加密群聊 + 表情包互动**：通过逐对端 E2EE + `ROLE_SIGNAL` 穿透通道实现局域网加密群聊；内置分类 Emoji 面板、直接粘贴截图/GIF、自定义表情包收藏夹、快捷 Reaction 回应、引用回复，以及零依赖防 XSS 的 **Markdown / SQL / JSON / YAML / Shell / 代码** 渲染与美化（[src/renderer/text-parser.js](src/renderer/text-parser.js)）。

---

## 架构与协议概览

```mermaid
flowchart LR
    subgraph Sender["发送端 (macOS / Windows)"]
        S1["拖拽 / 文本编辑器 / 剪贴板秒发"] --> S2["并发目录扫描 + 自适应分片"]
        S2 --> S3["双缓冲异步预读 (Read-Ahead)"]
        S3 --> S4["8× 并行 TCP 通道 + 硬件 CRC32"]
    end

    subgraph Discovery["四层探测与穿透"]
        D1["定向子网广播 + UDP 组播 :41234"]
        D2["常驻出站 TCP ROLE_SIGNAL 信令"]
        D3["手动 IP 直连 / /24 网段 TCP 扫描"]
    end

    subgraph Receiver["接收端 (Windows / macOS)"]
        R1["O(1) StreamReader + 背压流控"] --> R2["逐块硬件 CRC32 校验"]
        R2 --> R3["4 路并发异步 pwrite + LRU 句柄池"]
        R3 --> R4["路径清洗 + 取消自动清理残余"]
        R1 --> R5["零依赖 MD / SQL / JSON 解析渲染"]
    end

    Sender <--> Discovery <--> Receiver
    S4 == "直连 TCP :41235 或 出站反向穿透" ==> R1
```

---

## 实测基准性能

在 Apple Silicon Mac 上运行内置全链路端到端测试（`npm test` / `npm run bench`：真实磁盘读 → 多通道 TCP → 逐块硬件 CRC32 → 真实磁盘写 → 全量 SHA-256 逐位核验）：

| 测试场景 | 数据规模 | 耗时 | 实测吞吐 | 完整性校验 |
| :--- | :--- | :--- | :--- | :--- |
| **128 MB 大文件 6 通道并发** | 128 MB | **165 ms** | **775.8 MB/s** (~6.2 Gbps) | CRC32 + SHA-256 100% 一致 |
| **256 MB Turbo 8 通道基准** | 256 MB | **402 ms** | **636.8 MB/s** (~5.1 Gbps) | CRC32 + SHA-256 100% 一致 |
| **防火墙反向穿透（`ROLE_SIGNAL`，0 UDP）** | 32 MB | **40 ms** | **800.0 MB/s** | CRC32 + SHA-256 100% 一致 |
| **嵌套文件夹 + 小文件流水线（含空目录/0B/中文名）** | 302 文件 / 9.66 MB | **37 ms** | **261.1 MB/s** (> 8,000 文件/秒) | SHA-256 100% 一致 |

> 实际无线速度取决于路由器与终端协商速率（Wi-Fi 6/6E 实测常见 80–180 MB/s，千兆 / 2.5G 有线网口可轻松跑满物理上限）。

---

## 本地开发与构建

环境要求：Node.js `>= 20`（推荐 `22+`）

```bash
# 1. 安装开发依赖（0 运行时依赖）
npm install

# 2. 启动桌面客户端
npm start

# 3. 运行全部 9 项自动化端到端测试
npm test

# 4. 运行 256 MB 吞吐基准测试
npm run bench

# 5. 本地打包应用
npm run build:mac
npm run build:win
```

---

## 欢迎 Star 与参与贡献

如果 WarpDrop 帮你省下了折腾 Windows 防火墙、等网盘限速、或为了传一段 SQL/Markdown 反复新建临时文件的时间：
- 欢迎点一颗 **Star ⭐** 让更多 Mac + Windows 双机用户看到它！
- 欢迎提交 [Issue](https://github.com/reddaylight/warpdrop/issues) 反馈问题或建议新格式解析（如 CSV 表格、Diff 对比、Linux / 移动端支持等），也欢迎直接提 PR。

## 开源协议

[MIT](LICENSE) © 2026 [reddaylight](https://github.com/reddaylight)
