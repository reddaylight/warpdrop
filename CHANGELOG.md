# Changelog

All notable changes to **WarpDrop** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-03

### Added
- **自动反向穿透（Reverse-Connect）绕过 Windows 防火墙入站拦截**：当发送端直连目标设备的 TCP `41235` 端口超时（常见于 Windows 公用网络防火墙拦截或便携版路径变化）时，自动通过已联通的 UDP 通道触发接收端主动发起 **6 条出站并行 TCP 反向连接**，无需手动配置防火墙即可满速传输。
- **多网卡 IP 自动回退探测**：发送前自动依次尝试对端通告的多个局域网 IP，显著提升双网卡/多网段环境下的直连成功率。
- **Windows 设置页内置「一键放行防火墙」按钮**：在 Windows 端设置里一键为 TCP `41235` 和 UDP `41234` 添加公用+专用网络放行规则。
- **传输卡片新增「反向穿透」状态标识**与更清晰的防火墙排查错误提示。

## [1.0.0] - 2026-12-03

### Added
- **四层高可靠局域网探测引擎**：
  - 多网卡定向子网广播（优先物理 Wi-Fi / 以太网卡，规避 Windows WSL / Hyper-V / VPN 虚拟网卡路由偏移）
  - UDP 组播 (`239.255.77.88:41234`) 与毫秒级单播即时应答 (`HELLO` / `REPLY` / `BYE`)
  - 手动输入局域网 IP (`IP:端口`) 直接 TCP 探测连接
  - 一键 `/24` 当前网段高速并发 TCP 扫描（绕过路由器禁止 UDP 广播限制）
- **多通道并行二进制传输引擎（WarpProto v1）**：
  - 大文件（>= 4 MB）自动按 2 MB 分片，通过 6 通道并行 TCP 动态负载均衡（Work-Stealing）直传
  - 整个文件夹直传：完整保留多级目录结构、空目录、0 字节文件与修改时间，小文件复用热 TCP 连接流水线发送
  - 原生 C++ `zlib.crc32` 逐块硬件级校验，保证零比特错误
  - 引用计数 LRU 文件句柄池与双端流控背压，避免大文件夹触发 `EMFILE` 或内存飙升
  - 严格路径穿越校验、Windows 保留设备名/非法字符过滤、同名文件/文件夹自动递增防覆盖
- **macOS & Windows 原生桌面客户端**：
  - 支持直接拖拽文件/文件夹至主窗口或左侧任意设备卡片秒发
  - 支持「信任并接收」、自动接收模式与系统托盘常驻后台
  - 实时速率、剩余时间（ETA）、通道数展示及完成后一键在 Finder / 资源管理器中定位
- **开源工程与自动发布体系**：
  - 完整的 GitHub Actions CI（macOS + Windows 双端自动测试）与多平台 Release 自动构建流水线
