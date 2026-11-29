# @loyshowdown/host-contract · Host Bridge v1

> **定位**：`web-app` 与各端原生壳之间唯一的宿主能力契约。
> 决策记录：[ADR-385](../../../../docs/adr/ADR-385-多端UI单源与薄壳宿主架构_HostBridgeV1.md)。
>
> **一句话**：UI 只有一份（`web-app`），壳只提供「网页拿不到的系统能力」；
> 所有壳实现同一个 `loy_host/v1`。

## 1. 为什么需要它

- 之前每加一个原生能力（扫图、分享、截图）都要在一端新增注入对象、另一端再对一遍；
- 现在固定 **3 个 JS 入口**：`capabilities()` / `invoke()` / `invokeAsync()`；
  新能力只加**方法名**，不改注入代码。
- 页面必须先做能力协商，缺能力时**显式降级**（L1-019），不允许静默假装成功。

## 2. JS 表面

宿主把对象注入到 `window.__LOY_HOST__`：

```ts
window.__LOY_HOST__.capabilities(): string        // JSON: HostCapabilities
window.__LOY_HOST__.invoke(method, paramsJson): string   // JSON: HostResult<T>，同步
window.__LOY_HOST__.invokeAsync(method, paramsJson, callbackId): void
// 异步完成后宿主调用：
window.__LOY_HOST_RESOLVE__(callbackId, envelopeJson)    // JSON: HostResult<T>
```

WebView（Android `@JavascriptInterface`）只能返回原始类型，故统一用 JSON 字符串。

### 统一信封

```json
{ "ok": true, "data": { "opened": true } }
{ "ok": false, "error": { "code": "unsupported", "message": "scanImage not implemented" } }
```

`code` 闭集：`unsupported | denied | failed | bad_request`。未知码按 `failed` 处理。

### 能力清单

```json
{
  "schema": "loy_host/v1",
  "platform": "android",
  "appVersion": "1.0.27",
  "methods": ["getHostInfo", "openExternal", "copyText", "shareText", "toast", "getSafeArea"]
}
```

页面判定顺序：

1. 无 `window.__LOY_HOST__` → 纯 Web/桌面旧路径，走原有逻辑；
2. `schema !== 'loy_host/v1'` → 视为不可用（不猜 v2）；
3. 方法不在 `methods` → 显示降级 UI（如「请在 Android 客户端内使用扫图」），
   **不要**静默返回空结果。

## 3. 方法表

| 方法 | 模式 | 版本 | 说明 |
|---|---|---|---|
| `getHostInfo` | sync | v1 | 平台 / appVersion / bridgeVersion |
| `openExternal` | sync | v1 | 仅 `http/https`，交系统浏览器 |
| `copyText` | sync | v1 | 系统剪贴板 |
| `shareText` | sync | v1 | 系统分享面板 |
| `toast` | sync | v1 | 短提示（仅宿主可用时） |
| `getSafeArea` | sync | v1 | 系统栏安全区（CSS px） |
| `scanImage` | async | v1.1 | 相机/相册取图，返回 dataUrl（扫图识别用） |
| `pickFile` | async | v1.1 | 文件选择（注意大文件 base64 成本） |
| `secureStorage` | async | v1.1 | Keystore / Keychain / HUKS 安全存储（token 迁移用） |

**同步方法必须立刻返回**。任何需要系统 UI / 相机 / 文件选择 / 网络的方法一律 async。
新增方法：先改本包 `HOST_METHODS_V1` + 类型，再改壳；禁止壳先造私有方法。

### getHostInfo 附加字段

- `colorScheme`（v1 加法，可选）：宿主视角的系统深浅色 `light | dark`。
  WebView 的 `prefers-color-scheme` 受宿主主题影响可能恒为 light，**页面在
  `theme=system` 时应优先消费本字段**，缺失才回落 `matchMedia`。
- `apiBase`（v1 加法，可选）：API 绝对基址（含 `/api` 后缀）。壳从本地资源加载时，
  页面里的 `/api` 相对路径会落到虚拟 origin，必须消费本字段；纯 Web / 桌面旧路径缺失即同源。
- `bundledAssets`（v1 加法，可选）：页面来自壳内打包资源。true 时页面跳过 Web 版本探针与
  Service Worker 注册（随 APK 更新，不走 Web 热更）。
- `assistantEnabled`（v1 加法，可选；缺失视为 true）：宿主是否开放悬浮助手能力。
  false 时 Web UI 不展示「战斗助手（客户端）」入口与「下载 App 使用悬浮助手」引流文案。
- 系统深浅色变化时，宿主应：
  1. 更新 `window.__LOY_HOST_COLOR_SCHEME__ = 'light' | 'dark'`；
  2. 派发 `window.dispatchEvent(new CustomEvent('loy:color-scheme', { detail: scheme }))`。
  页面在 `theme=system` 时监听该事件重新解析主题（直播，不需要重开壳）。

## 4. 各壳实现状态

| 壳 | 状态 | 实现位置 |
|---|---|---|
| Windows（Tauri v2） | 现有 `scanImageBridge` 等先保持；P1 收敛到本契约 | `desktop/web/packages/desktop-app/src/lib/` |
| Android（WebView 薄壳） | **P0：6 个同步方法** | `android/app/src/main/kotlin/com/loyshowdown/app/web/HostBridgeV1.kt` |
| iOS（WKWebView） | P2 | 待建 |
| HarmonyOS（ArkWeb） | P2 | 待建 |
| Web（浏览器） | 无宿主；`capabilities()` 不存在即走原逻辑 | — |

## 5. 安全红线

1. **origin 白名单**：壳只在自己的可信 origin 上注入桥；导航到外部域必须交系统浏览器，
   禁止在外部页面保留桥对象。
2. **方法白名单**：壳只实现表中方法；不得暴露 `eval` / 任意路径文件读写 / 任意 `invoke`。
3. **参数校验**：`openExternal` 仅 http/https；`copyText`/`shareText`/`toast` 限制长度；
   `pickFile` 限制大小并在结果中返回 `size` 供页面判断。
4. **敏感数据**：token 不进 URL、不进日志；`secureStorage` 只存凭据，不存业务数据。
5. **HTTPS**：生产壳禁止加载明文 HTTP 页面。

## 6. 版本与兼容

- v1 只做**加法**：新增方法 / 新增可选字段 / 新增错误码。
- 破坏性变更（改信封、改已有方法语义）→ 开 `loy_host/v2`，壳同时暴露 v1 与 v2，
  页面按 `schema` 选择；v1 下线必须走 ADR。
- 页面不得根据 `appVersion` 推断能力，只能读 `methods`。

## 7. 最小接入示例

```ts
const host = (window as unknown as { __LOY_HOST__?: HostBridgeSurface }).__LOY_HOST__;
if (host) {
  const caps = JSON.parse(host.capabilities()) as HostCapabilities;
  if (caps.methods.includes('scanImage')) {
    // 拉起扫图；异步结果通过 __LOY_HOST_RESOLVE__ 回传
  } else {
    // 显式降级：提示在 Android 客户端内使用，不要假装成功
  }
}
```

✅ 符合 L1-012 / L1-016 / L1-019；同步改动需同步更新 ADR-385 与本文件（单一真相源）。
