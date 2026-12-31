# Kirino Space · 桐乃小屋 & 双端桌宠客户端

本目录包含 **3D 桐乃小屋网页端（Next.js + Three.js + three-vrm）** 以及位于 `kirino-pet/` 的 **Mac / Windows 双端透明穿透桌宠外壳（Tauri v2）**，已正式合并入 `kirino-qqbot-blueprint` 统一维护。

## 核心能力
- **3D 房间 v2 互动**：台灯、窗帘、电脑屏幕、昼夜天色、隐藏收藏柜三段开合、3 套穿搭切换、表情/动作库与串门广场。
- **桌宠模式（`?mode=pet`）**：透明背景隐藏房间、头顶防遮挡漫画气泡、极简悬浮工具栏、一键切换完整房间。
- **与 QQBOT 双向记忆桥**：同机回环（`127.0.0.1`）+ 私有 Token 鉴权，严格按 QQ 号/作用域隔离，支持超时降级与防回声去重。
- **自带 API（BYOK）与手动看屏幕吐槽**：支持 DeepSeek / 硅基流动 / 本机 Ollama / 自定义 OpenAI 兼容接口；API Key 仅存本机，截图直发用户所配视觉模型，绝不上传小屋服务器。
- **双端桌宠壳（`kirino-pet/`）**：无边框透明、鼠标穿透、托盘菜单、**窗口置顶 / 普通 / 沉底**切换、首次启动填写自建小屋网址。

## 快速自部署（Web 端）
1. 准备角色 VRM 1.0 模型，按 [public/vrm/README.md](public/vrm/README.md) 放入 `public/vrm/`。
2. 复制环境变量模板并填好私有配置（权限 `chmod 600`）：
   ```bash
   cp .env.example .env.local
   ```
3. 安装依赖、测试并启动：
   ```bash
   pnpm install
   pnpm exec jest --ci
   node scripts/generate_paths.js && pnpm exec next build
   pnpm exec next start -H 127.0.0.1 -p 3918
   ```

## 自构建双端桌宠（`kirino-pet/`）
- 前置：Rust 1.85+ / Cargo、Node.js 20+、`@tauri-apps/cli@2`（Windows 需 MSVC Build Tools 与 WebView2）。
- 通用版（首次启动手填小屋网址）：
  ```bash
  cd kirino-pet
  pnpm dlx @tauri-apps/cli@2 build --ignore-version-mismatches
  ```
- 如需为自己私有站点固定默认网址，可在构建时指定 `KIRINO_PET_DEFAULT_URL` 并收紧 `capabilities/default.json` 中的 `remote.urls` 到你自己的域名。
