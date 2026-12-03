# Contributing to WarpDrop

感谢你关注并为 **WarpDrop** 贡献代码、文档或反馈问题！

## 开发环境准备

- Node.js `>= 20.x`（推荐 `22+`，可直接使用原生硬件加速 `zlib.crc32`）
- npm `>= 10.x`
- 操作系统：macOS（Apple Silicon / Intel）或 Windows 10/11 (x64)

```bash
git clone https://github.com/reddaylight/warpdrop.git
cd warpdrop
npm install
```

## 常用命令

```bash
npm start          # 启动本地 Electron 桌面开发实例
npm test           # 运行设备发现、文件夹同步、安全性与 6 通道吞吐基准测试
npm run icons      # 重新生成 macOS (.icns)、Windows (.ico) 及托盘图标
npm run build:mac  # 打包 macOS Apple Silicon (.dmg + .zip)
npm run build:win  # 打包 Windows x64 (便携 .exe + 免安装 .zip)
```

## 目录结构

```text
warpdrop/
├── assets/               # 应用内图标与系统托盘资源
├── build/                # 打包图标 (.icns / .ico / .png)
├── scripts/
│   ├── generate-icons.js # 零依赖纯 Node.js 图标生成器
│   └── checksums.js      # 发布包 SHA-256 校验文件生成器
├── src/
│   ├── core/
│   │   ├── discovery.js  # 四层局域网设备探测引擎 (UDP 定向广播/组播/TCP 扫网段)
│   │   ├── protocol.js   # WarpProto v1 二进制帧协议与流解析器
│   │   ├── scanner.js    # 异步并发文件/文件夹递归扫描器
│   │   ├── transfer.js   # 6 通道并行传输引擎、句柄池与流控
│   │   └── utils.js      # 网卡筛选、子网广播计算、路径安全过滤与 CRC32
│   ├── main/
│   │   ├── main.js       # Electron 主进程、托盘菜单、通知与 IPC
│   │   ├── preload.js    # contextBridge 安全隔离桥接
│   │   └── store.js      # 本地配置持久化
│   └── renderer/         # 原生风格桌面 UI (HTML / CSS / JS)
└── tests/
    └── run-tests.js      # 端到端功能与吞吐量基准测试
```

## 提交规范

1. 提交 PR 前请确保 `npm test` 全部通过。
2. 保持运行时零外部 npm 依赖原则（核心引擎仅使用 Node.js 内置模块），以保证跨平台稳定与最小包体积。
3. 涉及跨平台路径或网络改动时，请同时考虑 macOS (`darwin`) 与 Windows (`win32`) 的差异（如路径分隔符、保留文件名、虚拟网卡过滤与防火墙行为）。
