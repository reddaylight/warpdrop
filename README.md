<div align="center">
  <img src="assets/logo.png" alt="WarpDrop Logo" width="96" height="96" />
  <h1>WarpDrop</h1>
  <p><strong>macOS &amp; Windows 跨平台极速局域网文件 / 文件夹 / 文本代码快传工具</strong></p>
  <p>
    同一 Wi-Fi 自动发现 · 8 通道并行 TCP 满速直传 · 跨设备文本/Markdown/SQL/JSON 实时解析秒传 · 整个文件夹无损保留结构 · CRC32 硬件级校验
  </p>
  <p>
    <a href="https://github.com/reddaylight/warpdrop/releases"><img src="https://img.shields.io/github/v/release/reddaylight/warpdrop?style=flat-square&color=0ea5e9&label=Release" alt="Release" /></a>
    <a href="https://github.com/reddaylight/warpdrop/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/reddaylight/warpdrop/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
    <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-0ea5e9?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/license-MIT-34d399?style=flat-square" alt="MIT License" />
    <img src="https://img.shields.io/badge/runtime%20deps-0-6366f1?style=flat-square" alt="Zero Runtime Dependencies" />
  </p>
</div>

---

## 为什么做 WarpDrop？

多台 **Mac 与 Windows** 电脑之间互传大文件或整个项目文件夹，常常让人崩溃：微信/QQ 限速限大小、网盘要先上传再下载、U 盘来回插拔、系统自带共享配置繁琐，普通单线程局域网工具在 Wi-Fi 环境下遇到轻微丢包速度就断崖式下跌，传几千个小文件的文件夹更是慢如蜗牛。

**WarpDrop** 专为解决这一痛点而生：纯局域网 P2P 直连、零云端中转、零外部运行时依赖，让你像 AirDrop 一样在 Mac 与 Windows 之间**拖进去就满速飞传**。

---

## 下载与安装（小白零门槛指南）

### 🍎 macOS 一键安装（推荐，免「无法验证 / 已损坏」拦截）

打开 Mac 的「终端 (Terminal)」，粘贴下面这一行命令回车即可自动识别 **M 系列 / Intel 芯片**、下载最新版并安装打开：

```bash
curl -fsSL https://raw.githubusercontent.com/reddaylight/warpdrop/main/scripts/install-mac.sh | bash
```

> 首次启动若 macOS 弹出「WarpDrop 想要查找本地网络上的设备」，点击 **允许** 即可。

### 🪟 Windows 安装（推荐标准安装版，自动配置防火墙）

前往 **[Releases 下载页](https://github.com/reddaylight/warpdrop/releases)** 下载对应平台的安装包：

| 平台 | 架构 | 推荐安装包 | 说明 |
| :--- | :--- | :--- | :--- |
| **Windows** | 64 位 (x64) 标准安装程序 | `WarpDrop-x.y.z-win-x64-setup.exe` | **强烈推荐**，安装时**自动添加 Windows 防火墙放行规则**，零手动配置 |
| **Windows** | 64 位 (x64) 便携单文件 | `WarpDrop-x.y.z-win-x64-portable.exe` | 免安装双击即用（应用内提供「一键放行防火墙」按钮） |
| **Windows** | 64 位 (x64) 绿色解压版 | `WarpDrop-x.y.z-win.zip` | 解压后运行 `WarpDrop.exe` |
| **macOS** | Apple Silicon (M1/M2/M3/M4) | `WarpDrop-x.y.z-arm64.dmg` | 手动拖入「应用程序」安装 |
| **macOS** | Intel (x64) | `WarpDrop-x.y.z.dmg` | Intel Mac 手动安装版 |

> **遇到 Windows 蓝色「已保护你的电脑」弹窗怎么办？**
> 开源项目未购买付费商业签名证书，Windows SmartScreen 首次会提示「未知发布者」。只需点击 **「更多信息 (More info)」** → 点击 **「仍要运行 (Run anyway)」** 即可安全继续。所有安装包均附带 `SHA256SUMS.txt` 可随时验真。

---

## 核心技术亮点

### 1. 四层防丢包同 Wi-Fi 设备探测
传统局域网工具在 Windows 多网卡（WSL2 / Hyper-V / Docker / VPN）或限制广播的路由器下经常互相找不到设备。WarpDrop 内置四层发现机制：
1. **多网卡定向子网广播**：自动优先筛选物理 Wi-Fi / 以太网卡，精确计算定向子网广播地址（如 `192.168.1.255`），避免数据包误发到虚拟网卡。
2. **UDP 组播 + 即时单播应答**：监听 `239.255.77.88:41234`，收到新设备广播后毫秒级单播回复，在线设备即开即现；退出时立即广播 `BYE` 下线。
3. **手动 IP 直连探测**：界面右上角「连接 IP」支持直接输入对端顶部显示的局域网地址（如 `192.168.1.105`）跨广播限制直连。
4. **一键 `/24` 网段高速扫描**：约 1.5 秒并行 TCP 探测当前局域网所有主机，彻底绕过禁止 UDP 广播的公司/校园 Wi-Fi。

### 2. 多通道并行二进制传输引擎（WarpProto v1）
- **大文件 6 通道并行分片**：大于 4 MB 的文件自动切分为 2 MB 分片，由多条并行 TCP 连接通过动态任务窃取（Work-Stealing）并发传输，显著抵抗 Wi-Fi 抖动并跑满物理带宽。
- **整个文件夹高速流水线**：完整保留多级目录树（含空文件夹、0 字节文件、文件修改时间），小文件直接复用热 TCP 连接连续流水线发送，彻底消除单文件握手延迟。
- **零拷贝帧封装 + 硬件级 CRC32 校验**：纯二进制帧协议（单块仅 21 字节头部开销），结合 `socket.cork()` 与原生 C++ `zlib.crc32` 实现每块实时校验。
- **内存与句柄严格有界**：双端采用引用计数 LRU 文件句柄池与 TCP 背压流控，传输数万个小文件或数十 GB 超大文件也不会触发 `EMFILE` 或内存飙升。
- **原生桌面交互体验**：支持将文件/文件夹直接拖拽到主窗口或**左侧任意设备卡片**上立即开传；支持「信任并接收」与自动接收、同名自动递增防覆盖、系统托盘后台常驻。

### 3. 跨设备文本 / 代码秒传与多格式智能解析（v1.5 新增）
- **告别“先建文件再传”**：支持直接粘贴发送文本或点击 `⚡ 剪贴板秒发`，复用 `ROLE_SIGNAL` 反向穿透与智能路由，最高支持 **16 MB** UTF-8 内容 + CRC32 校验毫秒级直达。
- **零依赖格式识别、渲染与一键美化**：自动识别并高亮渲染 **Markdown**（含表格、任务列表与嵌套代码块高亮）、**SQL**（支持一键美化排版）、**JSON**（支持一键格式化）、**YAML**、**Shell**、**代码片段** 与 **URL 链接**，严格防 XSS。
- **即看、即复制、即落盘**：传输卡片内置预览与全屏阅读器，支持 `源码 / 解析` 切换、一键复制、按格式扩展名（`.md` / `.sql` / `.json` 等）另存为文件，以及可选的「收到文本自动复制到剪贴板」跨机无缝粘贴。

---

## 架构与协议概览

```mermaid
flowchart LR
    subgraph Sender["发送端 (macOS / Windows)"]
        S1["拖拽 / 原生选择器"] --> S2["并发目录扫描器"]
        S2 --> S3["任务分片队列<br/>大文件 2MB 分片 / 小文件流水线"]
        S3 --> S4["6 通道并行 TCP + CRC32"]
    end

    subgraph Discovery["四层同 Wi-Fi 探测"]
        D1["定向子网广播 + UDP 组播 :41234"]
        D2["手动 IP 直连 / TCP 网段扫描 :41235"]
    end

    subgraph Receiver["接收端 (Windows / macOS)"]
        R1["WarpProto v1 帧解析 + 背压流控"] --> R2["CRC32 实时校验"]
        R2 --> R3["LRU 句柄池并发随机写 (pwrite)"]
        R3 --> R4["路径安全清洗 + 防覆盖重命名"]
    end

    Sender <--> Discovery <--> Receiver
    S4 == "控制通道 + 6× 并行数据通道 (TCP :41235)" ==> R1
```

---

## 实测基准性能

在 Apple Silicon Mac 上运行内置全链路端到端基准测试（`npm test`，真实磁盘读取 → 6 通道 TCP → 逐块硬件 CRC32 → 真实磁盘写入 → 全量 SHA-256 逐位核验）：

| 测试场景 | 规模 | 耗时 | 实测吞吐 | 完整性校验 |
| :--- | :--- | :--- | :--- | :--- |
| 嵌套文件夹 + 小文件流水线（含空目录、0B 文件、中文名） | 302 个文件 / 9.66 MB | **37 ms** | **261.1 MB/s** (> 8,000 文件/秒) | SHA-256 100% 一致 |
| 大文件 6 通道并发直传 | 128 MB | **171 ms** | **748.5 MB/s** (~6.0 Gbps) | CRC32 + SHA-256 100% 一致 |

> 实际无线传输速度受限于路由器规格与终端 Wi-Fi 协商速率（Wi-Fi 6 常见实测 80–160 MB/s，Wi-Fi 6E/7 或有线千兆/2.5G 网口可轻松跑满物理上限）。

---

## 首次使用与常见问题

### macOS 首次打开提示"无法验证开发者"或"已损坏"
因为开源社区版本暂未购买付费 Apple 开发者公证证书，通过浏览器或 AirDrop 下载到新 Mac 后，系统可能会附加隔离属性。在终端执行一次以下命令即可正常打开：

```bash
xattr -cr /Applications/WarpDrop.app
```

> 若 macOS 弹出「WarpDrop 想要查找本地网络上的设备」系统授权弹窗，请务必点击 **允许**（或在「系统设置 → 隐私与安全性 → 本地网络」中开启 WarpDrop）。

### Windows 防火墙放行说明
首次运行 `WarpDrop` 时，Windows Defender 防火墙会弹出网络访问提示，请勾选 **专用网络（Private networks）** 并点击 **允许访问**。若误点了取消，可在「Windows 安全中心 → 防火墙和网络保护 → 允许应用通过防火墙」中为 `WarpDrop` 放行（使用端口：UDP `41234`、TCP `41235`）。

### 两台电脑连了同一个 Wi-Fi 但没自动出现？
1. 确认双方未开启会接管局域网路由的全局代理 / VPN，或确认顶部显示的本机 IP 处于同一网段（例如 `192.168.1.x`）。
2. 点击右上角 **「连接 IP」**，输入另一台电脑顶部显示的 IP（点击顶部 IP 胶囊可一键复制），或点击 **「开始扫描」** 绕过路由器广播隔离。

---

## 本地开发与自行构建

要求：Node.js `>= 20`（推荐 `22+`）

```bash
# 1. 安装依赖
npm install

# 2. 启动桌面客户端
npm start

# 3. 运行端到端自动化测试与吞吐基准
npm test

# 4. 本地打包应用
npm run build:mac   # 生成 macOS Apple Silicon (.dmg + .zip)
npm run build:win   # 生成 Windows x64 (便携 .exe + .zip)
npm run build:all   # 同时打包 macOS + Windows
npm run checksums   # 生成 dist/SHA256SUMS.txt
```

### 通过 GitHub Actions 自动构建全平台安装包

本仓库已内置 [.github/workflows/release.yml](.github/workflows/release.yml)，只需在推送代码到 GitHub 后打一个版本标签，GitHub 官方的 macOS 和 Windows 构建机就会自动编译并发布全套安装包到 Releases 页面：

```bash
git tag v1.0.0
git push origin main --tags
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎自由使用、二次开发与提交 PR。详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。
