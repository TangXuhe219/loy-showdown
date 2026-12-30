//! Windows 原生 OCR（7F-3；2026-09-16 引擎替换：Rust 原生 ort + PP-OCRv5 rec）。
//!
//! 2026-09-17 模型升级（v4 → v5 rec mobile）：v4 的 `character` 字典仅 6623 项，**不含
//! 「敵」「戰」「認」「貓」「隻」等常见繁体字形**，玩家名 / 精灵名里的繁体字在 CTC 解码时
//! 落 blank 被整字吞掉（实测「無敵戰神DQ」→「無神DQ」，结算胜负比对因此永远落 draw）。
//! v5 字典 18383 项含繁体字形，同名 ROI 输出「無敵戰神DQ」，置信度 0.85~0.97。
//!
//! 为何换掉 Windows.Media.Ocr：实测系统内置引擎对本项目标定 ROI（约 24px 高的中文
//! 技能名 / 精灵名）能力不足——把已确认含「折射」字的隔离裁切图分别按整图、放大 16x、
//! 二值化、反相四种形态喂入，命中数全为 0，与裁切口径、预处理、版面上下文无关，
//! 属引擎能力上限。故改用 RapidOCR 同源的 PP-OCRv5 rec 模型（ONNX），由 `ort` crate
//! 原生推理：模型随包（`assets/data/ch_PP-OCRv5_rec_mobile.onnx`，见 tauri.conf.json
//! `bundle.resources`），离线可跑、不依赖任何外部进程（旧链路的 Python / Tesseract
//! 在打包态不可用）。
//!
//! 为何 rec-only（不走 det/cls）：本项目已有标定 ROI（`assets/config/regions_*.json`），
//! 每个 ROI 本身即「一行文本」⇒ 可跳过文本检测（det）与方向分类（cls），直接对 ROI
//! 裁切图做单行识别。同帧实测 9/9 命中（含 `skill_1_name => 折射 0.997`），单 ROI 17~36ms。
//!
//! 输出契约与 `tools/ocr/windows_ocr.py` 兼容（前端唯一解析器
//! `recognitionPreview.parseOcrText` 只消费 `blocks[].text`，几何/置信度字段保持同形）：
//! `{"blocks": [{"text","left","top","width","height","confidence"}], "count": N}`
//! - 几何：相对原图的绝对像素（即实际参与识别的 ROI 矩形，越界部分已夹回图内），与 python 版一致；
//! - 置信度：CTC 解码各字符最大概率均值 ×100（取值 0~100，与 python 版同量纲）；
//!   旧实现 WinOCR 无词级置信度曾恒填 100；
//! - 未识别出任何字符时返回 `blocks: []`、`count: 0`（前端据此判空：`parseOcrText` 得空串，
//!   `sceneDetector.detectScene` 返回 null，不会把空白 ROI 误判成有场景）。
//!
//! tight_gray 预处理（ADR-100 §3.1，2026-10-12）：rec 输入先做**墨迹包围盒紧裁剪 + 灰度化**
//! （见 `tight_gray`）。实测效果（1963 张真实横幅 ROI 离线对比，ally 技能段可锚定子集 n=37）：
//! 技能段对协议池 best_sim 0.633 → 0.806，多例乱码变精确；「使出了」保留率不变。空区域
//! 预检（下方 BLANK_* 阈值）仍在**原图**上做——阈值按原图标定，紧裁剪只作用于推理输入。
//!
//! 帧缓存：同一次轮询会对**同一张截图**按多个 ROI 连续调用本模块，若每次调用都重新
//! 解码整帧（1920x1200 PNG 约 0.43s）则识别耗时被解码淹没。故槽位内保留**单帧缓存**
//! （键 = 路径 + 修改时间 + 文件长度），同一帧的多 ROI 连续识别只解码一次。
//!
//! 不支持整图识别（`width/height ≤ 0`）：rec 模型只吃单行文本，无 det 无法定位文本行，
//! 直接返回明确错误而**不是**把整帧当一行喂进去（后者会产出噪声文本污染场景判定）。
//! 现有调用方（`sceneDetector` / `recognitionPreview` / `assistantAutoPoller`）均传具体矩形。

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde_json::json;
use xcap::image::imageops::{self, FilterType};
use xcap::image::{open as open_image, RgbImage};

/// rec 输入高度：PP-OCRv5 rec mobile 固定 48，宽度按原图等比缩放。
const REC_INPUT_H: u32 = 48;
/// 归一化分母：`px/127.5 - 1.0` 等价 PaddleOCR 的 `(px/255 - 0.5) / 0.5`。
const REC_NORM_DIV: f32 = 127.5;
/// CTC blank 类索引（第 0 类为 blank，字符从索引 1 起映射到字典）。
const CTC_BLANK: usize = 0;
/// 字典项数为该值时补一个空格字符（对齐 PaddleOCR `use_space_char`，见 `RecEngine::new`）。
///
/// 取值 = v5 rec mobile 模型元数据 `character` 的 18383 项；rec 输出类别数 18385
/// = 18383 字符 + 1 空格 + 1 blank（v4 时代为 6623 + 1 + 1，模型已整体替换为 v5）。
const DICT_LEN_WITHOUT_SPACE: usize = 18383;
/// 空区域预检：判定「强反差像素」的灰度偏离阈值（灰度偏离均值 ±40 以上视为笔画像素）。
const BLANK_INK_DEV: f64 = 40.0;
/// 空区域预检：灰度标准差下界——低于该值且强反差占比也低于 `BLANK_INK_MIN` 时判为「无字」。
///
/// 取值依据（2026-09-16，26 帧全区域对照，判据 = `roi_ink_stats`）：幻觉 ROI stddev ≤ 10.56；
/// 另有一批「低对比真文本」ROI（`right_player_rank` 17.87、`fainted_notice` 17.08，
/// 灰字 + 低饱和卡底）不得误杀 ⇒ 取 16.0，紧贴噪声包络而非取中值。
const BLANK_STDDEV_MIN: f64 = 16.0;
/// 空区域预检：强反差像素占比下界（百分点，与比较式 `ink * 100.0` 同单位）——
/// 与 `BLANK_STDDEV_MIN` 为**与**关系。
///
/// 取值依据：幻觉 ROI ink ≤ 2.30%，低对比真文本 ≥ 3.22% ⇒ 取 2.5 紧贴噪声包络。
/// 两指标取「与」、且都贴噪声上界，宁可对边缘 ROI 多跑一次 rec，也不误杀真文本。
const BLANK_INK_MIN: f64 = 2.5;

/// 模型随包相对路径（相对项目根、posix 风格，与 tauri.conf.json `bundle.resources`
/// 的映射目标一致）；由 lib.rs 经 `find_resource_file` 解析后注入本模块。
pub const MODEL_REL_PATH: &str = "assets/data/ch_PP-OCRv5_rec_mobile.onnx";

/// rec 引擎（常驻复用）。
struct RecEngine {
    session: ort::session::Session,
    /// 输入节点名（模型固定，构造时取一次，避免每次推理重新查询）。
    input_name: String,
    /// 字符字典：取自 ONNX 元数据 `character`（`\n` 分隔），无需额外随包字典文件。
    dict: Vec<String>,
}

/// ort 环境（rc.15 起 `Session::builder` 需要 `&Environment`；进程级一次初始化）。
/// `pub(crate)`：det 引擎（`card_det_ocr`）与 rec 共用同一环境实例（2026-11-20 扫图批）。
pub(crate) fn ort_environment() -> Result<ort::environment::Environment, String> {
    static ENV: std::sync::OnceLock<Result<ort::environment::Environment, String>> =
        std::sync::OnceLock::new();
    ENV.get_or_init(|| {
        ort::init()
            .build()
            .map_err(|e| format!("初始化 ONNX Runtime 失败: {e}"))
    })
    .clone()
}

/// OCR 推理 intra-op 线程上限（默认 `min(2, 物理核数)`）。
///
/// 背景（2026-12-30 音频卡顿缓解①；实机 2026-12-29 用户反馈「开助手时后台音乐出
/// 噪音/卡顿」）：ORT 默认 intra-op 线程 = 物理核数**且自旋等待**，每轮识别突发把全部
/// 核打满 ⇒ 音频缓冲欠载（尤其蓝牙耳机）。限 2 线程 + 关自旋（见
/// [`apply_ocr_session_config`]），识别延迟略增（交互场景可接受），系统/音频保留核心。
/// `LOY_OCR_INTRA_THREADS` 可覆盖（音频排查 A/B 用：设 1/2/4 对比；非法值静默走默认）。
pub(crate) fn ocr_intra_threads() -> usize {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    let default = 2.min(cores);
    match std::env::var("LOY_OCR_INTRA_THREADS") {
        Ok(s) => s.trim().parse::<usize>().ok().filter(|n| *n >= 1).unwrap_or(default),
        Err(_) => default,
    }
}

/// 给 OCR Session builder 套上线程与自旋配置（det/rec 共用；必须在 `commit_from_file` 前调用）。
/// 自旋关闭用 ORT 会话配置键 `session.intra_op.allow_spinning = "0"`（ORT 侧按 `"1"` 解析真值，
/// `"0"` 即禁忙等）。
pub(crate) fn apply_ocr_session_config(
    builder: ort::session::builder::SessionBuilder,
) -> Result<ort::session::builder::SessionBuilder, String> {
    builder
        .with_intra_threads(ocr_intra_threads())
        .map_err(|e| format!("设置 OCR 推理线程数失败: {e}"))?
        .with_config_entry("session.intra_op.allow_spinning", "0")
        .map_err(|e| format!("关闭 OCR 推理自旋失败: {e}"))
}

impl RecEngine {
    /// 加载模型：构造 `ort` 会话 + 从模型元数据读字符字典（实测初始化约 0.16s）。
    fn new(model_path: &Path) -> Result<Self, String> {
        let env = ort_environment()?;
        let session = apply_ocr_session_config(
            ort::session::Session::builder(&env).map_err(|e| format!("初始化 ONNX Runtime 失败: {e}"))?,
        )
        .map_err(|e| format!("OCR 推理会话配置失败: {e}"))?
        .commit_from_file(model_path)
        .map_err(|e| {
            format!("加载 OCR 模型失败（{}）: {e}", model_path.display())
        })?;
        // 注意：`metadata()` 借用 session，必须在块作用域内把字典拷成拥有所有权的字符串，
        // 否则 session 无法移动进 RecEngine（借用检查 E0505）。
        let mut dict: Vec<String> = {
            let meta = session
                .metadata()
                .map_err(|e| format!("读取模型元数据失败: {e}"))?;
            let raw = meta
                .custom("character")
                .ok_or_else(|| "模型元数据缺少 character 字典".to_string())?;
            raw.split('\n').map(|s| s.to_string()).collect()
        };
        if dict.is_empty() {
            return Err("模型 character 字典为空".to_string());
        }
        // rec 输出类别数 = 字典项数 + 1（CTC blank）。PP-OCRv5 rec mobile 中文模型的
        // character 元数据为 18383 项（不含空格），PaddleOCR 推理时按 use_space_char
        // 追加一个空格 ⇒ 18384 项（+ blank 共 18385 类，与模型输出维度一致）。
        if dict.len() == DICT_LEN_WITHOUT_SPACE {
            dict.push(" ".to_string());
        }
        let input_name = session
            .inputs()
            .first()
            .map(|i| i.name().to_string())
            .ok_or_else(|| "模型没有输入节点".to_string())?;
        Ok(Self {
            session,
            input_name,
            dict,
        })
    }

    /// 对单行裁切图做识别，返回（文本, 平均置信度 0~1）。
    ///
    /// 预处理镜像 PaddleOCR rec：等比缩放到高 48 → 归一化 `px/127.5 - 1.0` → CHW → 加 batch 维。
    /// 源图本是 RGB（xcap 解码产物），无需 BGR↔RGB 交换。
    fn rec(&mut self, crop: &RgbImage) -> Result<(String, f32), String> {
        let (cw, ch) = (crop.width().max(1), crop.height().max(1));
        let target_w = ((REC_INPUT_H as f32 * cw as f32 / ch as f32).round() as u32).max(1);
        let resized = imageops::resize(crop, target_w, REC_INPUT_H, FilterType::Triangle);

        let plane = (REC_INPUT_H * target_w) as usize;
        let mut data = vec![0f32; 3 * plane];
        for (i, px) in resized.pixels().enumerate() {
            for c in 0..3 {
                data[c * plane + i] = px.0[c] as f32 / REC_NORM_DIV - 1.0;
            }
        }
        let shape = [1usize, 3, REC_INPUT_H as usize, target_w as usize];
        let input = ort::value::Tensor::from_array((shape, data))
            .map_err(|e| format!("构造输入张量失败: {e}"))?;
        let outputs = self
            .session
            .run(ort::inputs![self.input_name.as_str() => input])
            .map_err(|e| format!("OCR 推理失败: {e}"))?;
        // rc.15：try_extract_tensor 返回 (&Shape, &[f32])——形状与数据切片一并取出
        //（旧 as_slice 的「内存非连续」防御由 API 契约承担）。
        let (shape, flat) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("读取推理输出失败: {e}"))?;
        let dims: Vec<i64> = shape.to_vec();
        if dims.len() != 3 {
            return Err(format!("推理输出维度异常（期望 3 维）: {dims:?}"));
        }
        let (steps, classes) = (dims[1] as usize, dims[2] as usize);

        // CTC 贪心解码：逐时间步取最大类 → 去 blank → 去连续重复 → 按 dict[idx-1] 取字符。
        let mut text = String::new();
        let mut prob_sum = 0f32;
        let mut prob_n = 0f32;
        let mut prev = CTC_BLANK;
        for step in 0..steps {
            let row = &flat[step * classes..(step + 1) * classes];
            let (best, best_prob) =
                row.iter()
                    .enumerate()
                    .fold((CTC_BLANK, f32::MIN), |acc, (k, &v)| {
                        if v > acc.1 {
                            (k, v)
                        } else {
                            acc
                        }
                    });
            if best != CTC_BLANK && best != prev {
                if let Some(ch) = self.dict.get(best - 1) {
                    text.push_str(ch);
                }
                prob_sum += best_prob;
                prob_n += 1.0;
            }
            prev = best;
        }
        Ok((text, if prob_n > 0.0 { prob_sum / prob_n } else { 0.0 }))
    }
}

/// 已解码帧缓存（单帧）。键 = 路径 + 修改时间 + 文件长度：三项全等才复用，
/// 保证「保存到同一路径的新截图」不会被误当旧帧（大小/时间任一变化即失效）。
struct CachedFrame {
    path: PathBuf,
    stamp: (Option<SystemTime>, u64),
    image: RgbImage,
}

/// 常驻引擎槽：模型路径由 lib.rs 注入（dev / 打包双通道），引擎首次使用时构造并复用
/// （避免每次截图都付 ~0.16s 的模型加载开销）。`ort::Session` 是 Send + Sync，
/// 单槽 Mutex 串行化推理（`run` 需要 `&mut self`）。
struct EngineSlot {
    model_path: Option<PathBuf>,
    engine: Option<RecEngine>,
    /// 单帧解码缓存（见 `CachedFrame`）；解码/裁切与推理同在锁内，避免多次裁切时的借用纠缠。
    frame: Option<CachedFrame>,
}

static SLOT: Mutex<EngineSlot> = Mutex::new(EngineSlot {
    model_path: None,
    engine: None,
    frame: None,
});

/// 取锁（Mutex 中毒时沿用内部数据，避免一次 panic 让 OCR 永久不可用）。
fn lock_slot() -> std::sync::MutexGuard<'static, EngineSlot> {
    SLOT.lock().unwrap_or_else(|e| e.into_inner())
}

/// tight_gray 预处理（ADR-100 §3.1）：墨迹包围盒紧裁剪（±2px 边距）+ BT.601 灰度化三通道。
///
/// 为何有效（离线基准 `tools/vision/ocr_engine_benchmark.py` 同配方）：横幅 ROI 上下留白大，
/// 整图缩到高 48 后文字被压小；紧裁剪让文字占满输入高度。灰度化去颜色噪声（艺术字渐变色）。
/// **二值化已实测有害**（best_sim 0.633→0.041，描边/渐变被摧毁），禁用。
///
/// 墨迹判据与 `roi_ink_stats` 同源（灰度偏离均值 ≥40）；包围盒 <8px 或无墨迹 → 原图返回
/// （不放大噪声区）。输入本是 RGB，输出灰度复制三通道（rec 仍是 3 通道输入）。
fn tight_gray(crop: &RgbImage) -> RgbImage {
    let (w, h) = (crop.width(), crop.height());
    let n = (w * h) as f64;
    if n <= 0.0 {
        return crop.clone();
    }
    let luma = |p: &xcap::image::Rgb<u8>| 0.299 * p.0[0] as f32 + 0.587 * p.0[1] as f32 + 0.114 * p.0[2] as f32;
    // 第一遍：均值（墨迹判据分母）。
    let mut mean = 0f32;
    for p in crop.pixels() {
        mean += luma(p);
    }
    mean /= n as f32;
    // 第二遍：墨迹包围盒 + 灰度输出（单遍完成，免中间缓冲）。
    let mut min_x = w;
    let mut min_y = h;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let mut out = crop.clone();
    for (x, y, p) in out.enumerate_pixels_mut() {
        let yv = luma(p);
        if (yv - mean).abs() >= BLANK_INK_DEV as f32 {
            if x < min_x {
                min_x = x;
            }
            if x > max_x {
                max_x = x;
            }
            if y < min_y {
                min_y = y;
            }
            if y > max_y {
                max_y = y;
            }
        }
        let g = yv.clamp(0.0, 255.0) as u8;
        *p = xcap::image::Rgb([g, g, g]);
    }
    if min_x > max_x || min_y > max_y {
        // 无墨迹（预检已拦下大多数）：保持灰度原图，不做裁剪。
        return out;
    }
    // ±2px 边距夹回图内；包围盒 <8px 视为噪声区不裁剪。
    let x0 = min_x.saturating_sub(2);
    let y0 = min_y.saturating_sub(2);
    let x1 = (max_x + 2 + 1).min(w); // 开区间
    let y1 = (max_y + 2 + 1).min(h);
    if x1 - x0 < 8 || y1 - y0 < 8 {
        return out;
    }
    imageops::crop_imm(&out, x0, y0, x1 - x0, y1 - y0).to_image()
}

/// 文件系统级模型路径自解析（2026-11-12 局2 修复：懒解析原先只在 lib.rs `ocr_region_impl`
/// 一处挂了，而角标裁决/探针走 `ocr_whole` 等路径**直呼** `ocr_region_native`——首调 OCR
/// 就是角标探针时模型路径从未被注入，报「未找到随包资源」而模型明明在 exe 同级随包）。
///
/// 与 lib.rs `find_resource_file` 的非 AppHandle 分支同语义：cwd 上溯 ≤8 级（dev）→
/// exe 同级（raw 免安装 / NSIS 安装目录均命中）。只在 `model_path` 未注入时探测；
/// 已注入不覆盖（lib.rs 的 resource_dir 解析与测试显式 set 优先级更高）。
fn ensure_model_path_fs(slot: &mut EngineSlot) {
    if slot.model_path.is_some() {
        return;
    }
    let rel = PathBuf::from(MODEL_REL_PATH.replace('/', std::path::MAIN_SEPARATOR_STR));
    let mut hit: Option<PathBuf> = None;
    if let Ok(mut dir) = std::env::current_dir() {
        for _ in 0..8 {
            let cand = dir.join(&rel);
            if cand.is_file() {
                hit = Some(cand);
                break;
            }
            if !dir.pop() {
                break;
            }
        }
    }
    if hit.is_none() {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                let cand = exe_dir.join(&rel);
                if cand.is_file() {
                    hit = Some(cand);
                }
            }
        }
    }
    if let Some(p) = hit {
        slot.model_path = Some(p);
        // engine 保持 None：由下方懒加载按新路径构建。
    }
}

/// 锁内共享段：空区域预检 → 引擎懒加载 → 单行推理，返回 (文本, 置信度 0~1)。
///
/// 预检判空返回 `("", 0.0)`（组装层据此产出空 blocks，与「近乎无字 ROI 不推理」的
/// 旧路径行为一致）。路径入口（`ocr_region_native`）与内存直通入口（`ocr_crop`）共用，
/// 保证两条入口的预检阈值 / 引擎构造永远同源。
fn ocr_prepared_crop(slot: &mut EngineSlot, crop: &RgbImage) -> Result<(String, f32), String> {
    // ── 空区域预检：近乎无字的 ROI 直接判空（不推理）──
    //
    // 为何需要：rec 模型在近乎无字的 ROI 上会产出**纯符号幻觉**（`·...........` /
    // `EE` / `.`），而场景判定只判「文本是否非空」⇒ 幻觉会把非战斗帧误判成 battle。
    // 阈值依据见常量注释（stddev 16.0 / ink 2.5，「与」关系，紧贴噪声上界）。
    let (_, stddev, ink) = roi_ink_stats(crop);
    if stddev < BLANK_STDDEV_MIN && ink * 100.0 < BLANK_INK_MIN {
        return Ok((String::new(), 0.0));
    }
    if slot.engine.is_none() && slot.model_path.is_none() {
        // 局2 修复：直呼入口（探针/角标）没有 lib.rs 的懒解析，这里兜底自解析。
        ensure_model_path_fs(slot);
    }
    if slot.engine.is_none() {
        let model_path = slot
            .model_path
            .clone()
            .ok_or_else(|| format!("OCR 模型路径未初始化：未找到随包资源 {MODEL_REL_PATH}"))?;
        slot.engine = Some(RecEngine::new(&model_path)?);
    }
    let engine = slot
        .engine
        .as_mut()
        .ok_or_else(|| "OCR 引擎不可用".to_string())?;
    // ADR-100 §3.1：rec 输入过 tight_gray（紧裁剪+灰度）；预检已在原图上做过（上方），
    // 此处只换推理输入，不影响空判与输出几何（几何 = 调用方给的 ROI 矩形，见模块头注）。
    let mut pre = tight_gray(crop);
    // ★ ADR-356（2026-11-18 局20）：**小字放大**——rec 引擎最佳输入高约 32~48px，而
    // 640×480 客户区里技能名/精灵名字形只有约 10~12px ⇒ 直接推理几乎读不出（实测该局
    // 对拍 37 个回合全部 unknown、横幅 OCR 只读出 1 个字符）。紧裁剪后按高度放大到 ≥40px
    // （上限 4×、像素上限 400 万防异常 ROI 爆内存）。放大只在内存里做，不改 ROI 几何。
    if pre.width() > 0 && pre.height() > 0 && pre.height() < 40 {
        let factor = ((40.0 / pre.height() as f32).ceil() as u32).clamp(1, 4);
        if factor > 1 {
            let w2 = pre.width().saturating_mul(factor);
            let h2 = pre.height().saturating_mul(factor);
            if w2.saturating_mul(h2) <= 4_000_000 {
                pre = imageops::resize(&pre, w2, h2, FilterType::Triangle);
            }
        }
    }
    engine.rec(&pre)
}

/// 内存图直通 OCR（ADR-084 vision_pulse 通道）：帧池 ROI 直采小图不经磁盘 JPEG 往返，
/// 直接推理，返回 (已 trim 文本, 置信度 0~1)。预检判空 → `("", 0.0)`。
///
/// 与 `ocr_region_native` 共享 `ocr_prepared_crop`（同预检 / 同引擎 / 同解码），区别仅在
/// 输入来源（内存 `RgbImage` vs 落盘路径）——横幅链路免盘化的关键入口。
pub fn ocr_crop(crop: &RgbImage) -> Result<(String, f32), String> {
    let mut slot = lock_slot();
    let (text, conf) = ocr_prepared_crop(&mut slot, crop)?;
    Ok((text.trim().to_string(), conf))
}

/// 注入模型路径（lib.rs 经 `find_resource_file` 解析后调用）。
///
/// 路径与已注入值不同时丢弃旧引擎（下次调用按新路径重建）。
pub fn set_model_path(path: PathBuf) {
    let mut slot = lock_slot();
    if slot.model_path.as_deref() != Some(path.as_path()) {
        slot.model_path = Some(path);
        slot.engine = None;
    }
}

/// 引擎是否已就绪（供启动期自检 / 探针判断模型是否已被解析到）。
pub fn model_ready() -> bool {
    lock_slot().model_path.is_some()
}

/// ROI 灰度统计：(均值, 标准差, 强反差像素占比)，供空区域预检与探针共用同一实现。
///
/// - 灰度按 BT.601 亮度权重取（`0.299R + 0.587G + 0.114B`）；
/// - 强反差像素 = 灰度偏离均值 ≥ `BLANK_INK_DEV`（即相对卡片底色的「笔画」像素）占比。
///
/// 单一实现的意义：探针打印的就是生产判据本身，避免「探针口径 ≠ 线上口径」。
pub(crate) fn roi_ink_stats(crop: &RgbImage) -> (f64, f64, f64) {
    let n = (crop.width() as f64 * crop.height() as f64).max(1.0);
    let luma = |p: &xcap::image::Rgb<u8>| {
        0.299 * p.0[0] as f64 + 0.587 * p.0[1] as f64 + 0.114 * p.0[2] as f64
    };
    let mean = crop.pixels().map(luma).sum::<f64>() / n;
    let (var_sum, ink) = crop.pixels().fold((0f64, 0f64), |(v, k), p| {
        let d = luma(p) - mean;
        (
            v + d * d,
            k + if d.abs() >= BLANK_INK_DEV { 1.0 } else { 0.0 },
        )
    });
    (mean, (var_sum / n).sqrt(), ink / n)
}

/// 对图片指定矩形区域做 OCR，返回与 windows_ocr.py 同构的 JSON 串。
///
/// `x/y/width/height`：相对原图的像素矩形（越界部分夹回图内）；要求宽高均 > 0，
/// 宽高 ≤ 0 视为「整图识别」请求——rec-only 引擎不支持，返回明确错误（见模块头注）。
pub fn ocr_region_native(
    path: &str,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<String, String> {
    if width <= 0 || height <= 0 {
        return Err(
            "OCR 区域为空：rec-only 引擎需传入非零宽高的 ROI 矩形（整图识别需文本框检测模型，未随包）"
                .to_string(),
        );
    }
    // 帧解码 / 裁切 / 推理同在锁内：同帧多 ROI 连续调用时只解码一次（见模块头注「帧缓存」），
    // 引擎本身也已由本锁串行化（`run` 需要 `&mut self`），故不额外损失并发度。
    let (text, conf, left, top, crop_w, crop_h) = {
        let mut slot = lock_slot();

        // ── 帧缓存命中判定：路径 + 修改时间 + 文件长度三项全等才复用 ──
        let frame_path = PathBuf::from(path);
        let stamp = std::fs::metadata(&frame_path)
            .map(|m| (m.modified().ok(), m.len()))
            .unwrap_or((None, 0));
        let hit = slot
            .frame
            .as_ref()
            .map(|c| c.path == frame_path && c.stamp == stamp)
            .unwrap_or(false);
        if !hit {
            let image = open_image(&frame_path)
                .map_err(|e| format!("打开/解码图片失败（{path}）: {e}"))?
                .to_rgb8();
            slot.frame = Some(CachedFrame {
                path: frame_path,
                stamp,
                image,
            });
        }
        let frame_img = slot
            .frame
            .as_ref()
            .map(|c| &c.image)
            .ok_or_else(|| "帧缓存不可用".to_string())?;
        let (iw, ih) = (frame_img.width() as i32, frame_img.height() as i32);

        // 夹回图内（与 python 版 x.max(0) 同语义），几何口径随之取夹取后的实际识别区域。
        let left = x.clamp(0, (iw - 1).max(0));
        let top = y.clamp(0, (ih - 1).max(0));
        let crop_w = width.min(iw - left).max(1) as u32;
        let crop_h = height.min(ih - top).max(1) as u32;
        // 裁切出独立图像后再借引擎（frame 借用在此结束，避免与 engine 借用冲突）。
        let crop = imageops::crop_imm(frame_img, left as u32, top as u32, crop_w, crop_h).to_image();
        let (text, conf) = ocr_prepared_crop(&mut slot, &crop)?;
        (text, conf, left, top, crop_w, crop_h)
    };

    let text = text.trim();
    let mut blocks = Vec::new();
    if !text.is_empty() {
        blocks.push(json!({
            "text": text,
            "left": left,
            "top": top,
            "width": crop_w,
            "height": crop_h,
            "confidence": (conf * 100.0).round() as i32,
        }));
    }
    let count = blocks.len();
    Ok(json!({ "blocks": blocks, "count": count }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use xcap::image::Rgb;

    /// 构造测试图：底色 bg，中心 (x,y,w,h) 区域画 fg 色块（模拟笔画/文字）。
    fn fixture(w: u32, h: u32, bg: [u8; 3], rect: (u32, u32, u32, u32), fg: [u8; 3]) -> RgbImage {
        let mut img = RgbImage::from_pixel(w, h, Rgb(bg));
        for y in rect.1..rect.1 + rect.3 {
            for x in rect.0..rect.0 + rect.2 {
                img.put_pixel(x, y, Rgb(fg));
            }
        }
        img
    }

    fn is_gray(img: &RgbImage) -> bool {
        img.pixels().all(|p| p.0[0] == p.0[1] && p.0[1] == p.0[2])
    }

    /// 紧裁剪：留白被裁掉、包围盒±2 边距、内容仍完整。
    #[test]
    fn tight_gray_crops_to_ink_bbox() {
        // 100x60 底色白，笔画黑色块 (20,15,30,20) → 包围盒 +2 边距 = (18,13)-(52,37)
        let img = fixture(100, 60, [255, 255, 255], (20, 15, 30, 20), [0, 0, 0]);
        let out = tight_gray(&img);
        assert!(is_gray(&out), "输出应为灰度三通道");
        assert_eq!(out.width(), 52 - 18, "宽 = 包围盒+2边距");
        assert_eq!(out.height(), 37 - 13, "高 = 包围盒+2边距");
        // 内容像素仍在：中心应为深灰
        let c = out.get_pixel(out.width() / 2, out.height() / 2);
        assert!(c.0[0] < 60, "笔画应保留，得 {:?}", c.0);
    }

    /// 包围盒 <8px 视为噪声区：不裁剪（灰度化仍生效）。
    #[test]
    fn tight_gray_keeps_tiny_ink_region() {
        let img = fixture(50, 50, [255, 255, 255], (10, 10, 3, 3), [0, 0, 0]);
        let out = tight_gray(&img);
        assert_eq!((out.width(), out.height()), (50, 50), "小墨迹不裁剪");
        assert!(is_gray(&out));
    }

    /// 无墨迹（均匀图）：不裁剪只灰度。
    #[test]
    fn tight_gray_flat_image_unchanged_geometry() {
        let img = fixture(40, 24, [128, 128, 128], (0, 0, 0, 0), [0, 0, 0]);
        let out = tight_gray(&img);
        assert_eq!((out.width(), out.height()), (40, 24));
        assert!(is_gray(&out));
    }
}
