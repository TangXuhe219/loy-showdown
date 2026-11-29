# NOTICE

本文件说明本仓库的许可范围、第三方组件，以及**不属于**本许可的内容。

## 1. 许可范围

- 本仓库中由维护者原创的**源代码与文档**，按根目录 [`LICENSE`](LICENSE)（Business Source License 1.1）授权。
- 该许可允许**非商业**目的的使用、修改与再分发；商业用途（含作为付费产品或托管服务提供给第三方）需另行取得商业许可。
- Change Date（2030-11-28）之后，上述内容将转为 Mozilla Public License 2.0。
- **附加条款**：根目录 [`LICENSE-ADDENDUM.md`](LICENSE-ADDENDUM.md) 与本许可同时适用，明确**禁止**使用本作品的代码 / 文档 / 数据 / 输出训练、微调、蒸馏或评测与本项目构成竞争的机器学习模型。

## 2. 不属于本许可的内容

| 内容 | 说明 |
|---|---|
| **游戏素材与游戏数据** | `assets/`（立绘、精灵图、图标、HUD、字体、种子数据等）、`tools/calib_frames/`、`docs/reviews/assets/` 中的游戏截图，均源自游戏客户端或游戏画面，**版权归原权利人**。本许可不覆盖这些内容，公开仓库也不分发它们。 |
| **协议解密实现** | `core/protocol-wire/src/crypto.rs`、`be21.rs` 等与游戏协议加密相关的实现，**不随公开版本分发**。 |
| **第三方二进制** | `assets/third_party/npcap-installer.exe`：Npcap 仅允许个人/非商业使用，**再分发需取得 Npcap 作者许可**。公开版本不包含该安装包，请用户自行从官方渠道安装。 |
| **内嵌字体** | **商业授权字体不得入库/分发**：`assets/fonts/roco-kingdom-sans.ttf` 为「上首墩墩体」（商业授权），公开版不含。`fonts/` 与 `promo-video/public/fonts/` 下残留的 HarmonyOS Sans 仅用于宣传素材与历史参考，产品 UI 不再引用，公开版随 P1 剥离。 |
| **第三方参考代码** | `temp_references/` 为本地参考资料（部分为第三方开源项目），**不纳入版本控制、不随仓库分发**。 |
| **模型权重与训练数据** | `tools/ml/` **只公开方法与流程代码**；训练/标注数据、模型权重（`.onnx`/`.pt`/`.pth`/`.tflite`）、`MODEL_CARD`、评测基准与逐例结果**均不随仓库分发**（详见 `tools/ml/README.md`）。 |

## 3. 第三方组件与许可

| 组件 | 许可 | 用途 |
|---|---|---|
| **Noto Sans SC / 思源黑体**（`fonts/NotoSansSC-Regular.otf`） | SIL OFL 1.1（可商用、可再分发，需保留许可与版权声明） | 产品 UI 正文字体 |
| **猫啃网糖圆体**（`assets/fonts/猫啃网糖圆体(测试版)0.11.ttf`、`res/font/hud_tangyuan.ttf`） | SIL OFL 1.1（基于 Kosugi Maru / Varela Round） | HUD / 游戏观感字体 |
| OpenCV（`libopencv_java4.so`） | Apache-2.0 | 图像处理 |
| ONNX Runtime（`onnxruntime.dll`） | MIT | 本地推理 |
| PaddleOCR 模型（`assets/data/*.onnx`） | Apache-2.0（模型条款以官方为准） | OCR |
| Rust / JavaScript 依赖 | 见 `core/Cargo.lock`、`desktop/pnpm-lock.yaml` | — |

## 4. 商标声明

「洛克王国」「Roco Kingdom」及相关名称、标识归腾讯公司所有。本项目为**非官方**的玩家工具，与腾讯公司无关联，也未获其授权或认可。项目名称「洛奕 / Loy Showdown」仅为区分用途，不主张任何官方身份。

## 5. 免责声明

本项目通过解析公开可见的网络协议与客户端表现提供辅助分析功能，不提供游戏本体、不修改游戏客户端、不绕过任何付费或权限机制。使用本项目可能违反游戏服务条款，由此产生的账号风险由使用者自行承担。详见 [`LICENSE`](LICENSE) 的免责条款。
