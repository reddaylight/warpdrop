<div align="center">
  <a href="https://github.com/reddaylight/warpdrop/releases">
    <img src="docs/images/social-preview.png" alt="WarpDrop — Blazing-Fast Cross-Platform LAN File, Folder & Code Transfer" width="100%" />
  </a>

  <br />
  <br />

  <h1>WarpDrop</h1>
  <p><strong>AirDrop-like LAN file, folder, and formatted code/text transfer between macOS &amp; Windows — engineered for multi-lane speed and strict firewalls.</strong></p>

  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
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
    <a href="#quick-install"><strong>Download</strong></a> ·
    <a href="#why-warpdrop"><strong>Why WarpDrop?</strong></a> ·
    <a href="#screenshots"><strong>Screenshots</strong></a> ·
    <a href="#benchmarks"><strong>Benchmarks</strong></a> ·
    <a href="#architecture"><strong>Architecture</strong></a>
  </p>
</div>

---

## Why WarpDrop?

If you work daily across **Mac and Windows** on the same Wi-Fi, you have probably hit these exact frustrations:
- **Mac → Windows transfers silently time out** because Windows Public Wi-Fi Firewall blocks inbound TCP/UDP ports.
- **Single-stream LAN tools stall on Wi-Fi jitter** or crawl when transferring folders containing thousands of tiny files.
- **Sending a quick SQL query, JSON payload, or Markdown note** forces you to save a temporary file, send it, open it, copy it, and delete it.

**WarpDrop** was built from scratch with **zero runtime dependencies** to eliminate all three:

| Capability | WarpDrop | Typical Single-Stream LAN Tools | Cloud / Chat Apps |
| :--- | :--- | :--- | :--- |
| **Transfer Engine** | **8-lane parallel TCP** (up to 12) + double-buffered prefetch & 4-way pipelined async disk I/O | Single TCP / HTTP stream | Cloud upload + download bottleneck |
| **Strict Windows Public Firewall** | **Works out-of-the-box** via persistent outbound `ROLE_SIGNAL` Reverse-Connect + NSIS auto-firewall installer | Frequently fails Mac → Win until manual firewall setup | Needs Internet & login |
| **Nested Folders & Tiny Files** | Hot-lane pipelining (> 8,000 files/s), preserves empty folders, 0B files & mtimes | Slow per-file handshake or manual ZIP required | Often rejects folders |
| **Formatted Text & Code Transfer** | **Built-in Markdown, SQL, JSON, YAML, Shell & Code** auto-detection, syntax highlighting, **SQL/JSON beautifier**, clipboard quick-send & save-as-file | Plain text only (or file-only) | Breaks indentation & formatting |
| **Mid-Transfer Cancel Safety** | Instant cancel on either side + **auto-deletes partial files/folders** | Often leaves corrupt partial files | N/A |
| **Privacy & Bloat** | **100% local LAN P2P**, hardware CRC32 per chunk, **0 runtime npm dependencies** | Varies | Third-party servers, size limits |

---

## Screenshots

### 1. Multi-Lane Turbo File & Folder Transfer
Drag and drop multi-GB files or entire project directories onto the main drop zone or directly onto any device card on the left. Automatically engages **8 parallel lanes** and **Reverse-Connect** when a peer's inbound firewall blocks direct TCP.

<img src="docs/images/preview-files.png" alt="WarpDrop File & Folder Turbo Transfer" width="100%" />

### 2. Instant Text & Code Transfer (`⚡ Clipboard Quick-Send` + SQL / JSON Beautifier)
Switch to **Text / Code** mode (or hit **`⚡ 剪贴板秒发`** from anywhere) to transfer up to **16 MB** of UTF-8 text with CRC32 verification. Live auto-detection highlights **SQL**, **Markdown**, **JSON**, **YAML**, **Shell**, **Code**, and **URLs** with zero external libraries.

<img src="docs/images/preview-text.png" alt="WarpDrop Instant Text & SQL Preview" width="100%" />

### 3. Fullscreen Markdown & Code Reader
Expand any received snippet into a distraction-free reader with rendered tables, task lists, nested syntax-highlighted code blocks, raw/rendered toggle, one-click beautify, copy, and format-aware **Save as File** (`.md`, `.sql`, `.json`, `.yml`, `.sh`, `.txt`).

<img src="docs/images/preview-viewer.png" alt="WarpDrop Fullscreen Markdown & SQL Reader" width="100%" />

---

## Quick Install

### macOS (Apple Silicon M1–M4 & Intel)

**Recommended — One-line quarantine-free install** (auto-detects `arm64`/`x64`, downloads the latest release, installs to `/Applications`, clears Gatekeeper quarantine, and launches WarpDrop):

```bash
curl -fsSL https://raw.githubusercontent.com/reddaylight/warpdrop/main/scripts/install-mac.sh | bash
```

> On first launch, click **Allow** when macOS asks *"WarpDrop would like to find and connect to devices on your local network"*.
> Prefer manual `.dmg`? Download from **[Releases](https://github.com/reddaylight/warpdrop/releases)** and run `xattr -cr /Applications/WarpDrop.app` if macOS warns about an unsigned open-source app.

### Windows (64-bit x64)

Download from **[GitHub Releases](https://github.com/reddaylight/warpdrop/releases)**:

| Package | Recommendation | Notes |
| :--- | :--- | :--- |
| **`WarpDrop-x.y.z-win-x64-setup.exe`** | **Recommended** | Standard installer that **automatically adds Windows Firewall rules** (Private + Public networks) on install and cleans them up on uninstall. |
| `WarpDrop-x.y.z-win-x64-portable.exe` | Portable | Single-file zero-install binary with an in-app one-click firewall helper + automatic Reverse-Connect fallback. |
| `WarpDrop-x.y.z-win.zip` | Archive | Unzip and run `WarpDrop.exe`. |

> **Windows SmartScreen notice**: Because WarpDrop is an independent MIT open-source project without a paid commercial code-signing certificate, Windows may show *"Windows protected your PC"* on first run. Click **More info → Run anyway**. Every release includes `SHA256SUMS.txt` for verification.

---

## Key Engineering Highlights

### 1. 4-Layer Zero-Drop LAN Discovery
- **Directed subnet broadcast** per physical Wi-Fi / Ethernet NIC (automatically deprioritizes WSL2, Hyper-V, Docker & VPN virtual adapters).
- **UDP multicast (`239.255.77.88:41234`) + instant unicast replies** (`HELLO` / `REPLY` / `BYE`).
- **Direct manual `IP:Port` probe** when routers isolate broadcast traffic.
- **Fast parallel `/24` TCP subnet scanner** (~1.5s) for enterprise / campus Wi-Fi where UDP broadcast is disabled.

### 2. Firewall-Proof Persistent `ROLE_SIGNAL` Reverse-Connect
On Windows Public Wi-Fi, Windows Defender Firewall silently drops inbound TCP `41235` **and** inbound unicast UDP `41234`, while allowing outbound TCP.
- When two peers see each other, WarpDrop maintains an ultra-lightweight outbound TCP signaling channel (`ROLE_SIGNAL`).
- If Mac → Windows direct TCP is blocked, Mac signals Windows over `ROLE_SIGNAL` in **~1 ms**, and Windows immediately opens outbound reverse control + **8 outbound parallel data lanes** back to Mac — **100% outbound TCP from Windows, zero UDP required, zero manual firewall config**.
- A **Smart Route Cache** remembers reverse-connect peers so subsequent file & text transfers connect in **0 ms** with no timeout delay.

### 3. WarpProto v1 Turbo Engine
- **Adaptive chunking**: `< 2 MB` files stream whole over hot lanes; `2–32 MB` files split into `1 MB` chunks; `>= 32 MB` files split into `4 MB` chunks.
- **Double-buffered read-ahead prefetch** on sender + **4-way pipelined async `pwrite`** per lane on receiver (`UV_THREADPOOL_SIZE=32`, `4 MB` socket buffers, `truncate()` pre-allocation).
- **21-byte binary frame header + native C++ `zlib.crc32`** per chunk, bounded LRU file handle pools (`ReadFilePool` / `WriteFilePool`), strict path-traversal & Windows reserved-name sanitization, and automatic duplicate renaming (`name (1)`).

### 4. Built-in Zero-Dependency Text & Code Parser
- Single-pass tokenizers & formatters in vanilla JS ([src/renderer/text-parser.js](src/renderer/text-parser.js)) — **zero external runtime npm dependencies**.
- Supports **Markdown**, **SQL** (with string/comment-safe SQL pretty-printer), **JSON** (with pretty-printer), **YAML**, **Shell**, **Code**, **URL**, and **Plain Text**.
- Strict XSS defense: escapes raw HTML tags and rejects non-`http(s)://` links.
- Optional **Auto-copy incoming text to clipboard** setting (off by default for privacy).

---

## Architecture

```mermaid
flowchart LR
    subgraph Sender["Sender (macOS / Windows)"]
        S1["Drag & Drop / Text Composer / Clipboard"] --> S2["Concurrent Scanner & Adaptive Chunker"]
        S2 --> S3["Double-Buffered Read-Ahead Prefetch"]
        S3 --> S4["8× Parallel TCP Lanes + Hardware CRC32"]
    end

    subgraph Discovery["4-Layer Discovery & Traversal"]
        D1["Directed Broadcast + UDP Multicast :41234"]
        D2["Persistent Outbound TCP ROLE_SIGNAL"]
        D3["Manual IP Probe / Parallel /24 TCP Scan"]
    end

    subgraph Receiver["Receiver (Windows / macOS)"]
        R1["O(1) StreamReader + Backpressure"] --> R2["Per-Chunk CRC32 Verification"]
        R2 --> R3["4-Way Pipelined Async pwrite + LRU Pool"]
        R3 --> R4["Path Sanitizer + Partial Cleanup on Cancel"]
        R1 --> R5["Zero-Dep MD / SQL / JSON Renderer"]
    end

    Sender <--> Discovery <--> Receiver
    S4 == "Direct TCP :41235 OR Outbound Reverse-Connect" ==> R1
```

---

## Benchmarks

End-to-end automated test & benchmark suite (`npm test` / `npm run bench` — real disk read → multi-lane TCP → per-chunk hardware CRC32 → real disk write → full SHA-256 verification on Apple Silicon):

| Scenario | Payload | Time | Measured Throughput | Integrity |
| :--- | :--- | :--- | :--- | :--- |
| **128 MB Large File (6 lanes)** | 128 MB | **165 ms** | **775.8 MB/s** (~6.2 Gbps) | CRC32 + SHA-256 Bit-Exact |
| **256 MB Turbo Benchmark (8 lanes)** | 256 MB | **402 ms** | **636.8 MB/s** (~5.1 Gbps) | CRC32 + SHA-256 Bit-Exact |
| **Firewall Reverse-Connect (`ROLE_SIGNAL`, 0 UDP)** | 32 MB | **40 ms** | **800.0 MB/s** | CRC32 + SHA-256 Bit-Exact |
| **Nested Folder + Tiny Files (empty dirs, 0B, Unicode)** | 302 files / 9.66 MB | **37 ms** | **261.1 MB/s** (> 8,000 files/s) | SHA-256 100% Bit-Exact |

> Real-world wireless speeds scale directly to your router & NIC link rate (typically 80–180 MB/s on Wi-Fi 6/6E, or line-rate saturation on 1GbE / 2.5GbE Ethernet).

---

## Local Development

Requires **Node.js >= 20** (Node 22+ recommended):

```bash
# 1. Install dev dependencies (Electron + electron-builder; 0 runtime deps)
npm install

# 2. Run desktop app
npm start

# 3. Run full 9-case end-to-end test suite (files, folders, reverse-connect, cancel, text & parsers)
npm test

# 4. Run 256 MB multi-lane throughput benchmark
npm run bench

# 5. Build installers locally
npm run build:mac
npm run build:win
```

---

## Contributing & Support

If WarpDrop saved you from fighting Windows Firewall, slow cloud uploads, or creating throwaway `.sql` / `.md` files just to move snippets between machines:

- **Star this repo** so more Mac + Windows developers can discover it!
- **Open an [Issue](https://github.com/reddaylight/warpdrop/issues)** for bug reports, platform feedback, or format parser requests (e.g., XML, CSV tables, Diff view, Linux / mobile support).
- **Pull Requests** are always welcome — keep the core zero-dependency, fast, and tested.

## License

[MIT](LICENSE) © 2026 [reddaylight](https://github.com/reddaylight)
