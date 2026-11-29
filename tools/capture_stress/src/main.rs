// tools/capture_stress — 1-5 Windows 原生捕获链定向压测夹具
//
// §六 唯一例外项：M1 窗口内允许改码，改动面仅限 Windows 捕获链 + fixture 落盘 / R-4 分池命名。
//
// 逐行复刻生产路径：
//   capture_once() ← desktop/src-tauri/src/lib.rs::capture_window_impl (L451-503)
//   foreground_probe() ← desktop/src-tauri/src/assistant_overlay.rs::foreground_matches_target (L481-512)
//
// 注意：生产端两处各声明「函数内 static XCAP_LOCK」，彼此独立（非跨模块共享）。
// 本夹具忠如实测语义，两条路径各自持独立函数内锁。

use std::env;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

// ── 常量（与生产端 assistantAutoPoller.ts / assistant_overlay.rs 同源）──
const SENTINEL_INTERVAL_MS: u64 = 200;    // 哨兵档轮询间隔
const FOREGROUND_INTERVAL_MS: u64 = 2000; // 前台检测线程间隔
const DEFAULT_TARGET: &str = "NRC-Win64-Shipping";
const SUMMARY_EVERY_SECS: u64 = 30;       // 每 30s 输出一条 SUMMARY

// ── 阶段耗时（纳秒）──
struct PhaseNs {
    enumerate: u128,
    capture: u128,
    save: u128,
    b64: u128,
}

// ── 单帧结果 ──
enum TickResult {
    Ok {
        width: u32,
        height: u32,
        png_bytes: u64,
        phases: PhaseNs,
    },
    Err {
        kind: String, // xcap / save / b64 / list / empty
        msg: String,
    },
}

// ── 捕获一次（复刻 capture_window_impl L451-503）──
// 生产端函数内 static XCAP_LOCK 语义：每次调用独立获取此函数专属的锁。
fn capture_once(process_name: &str, purge: bool) -> TickResult {
    // ── 枚举阶段 ──
    let t_enum = Instant::now();

    // 生产端 static XCAP_LOCK 在函数体内（L457），此处等价：
    // 每次调用获取此函数内的独立 Mutex，确保与 foreground_probe 串行化
    // （注：实际两个函数内的 static XCAP_LOCK 是各自独立的，此处按生产端真实语义复刻）
    static XCAP_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = XCAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let needle = process_name.trim().to_lowercase();
    if needle.is_empty() {
        return TickResult::Err {
            kind: "empty".into(),
            msg: "未配置目标进程名".into(),
        };
    }

    use xcap::Window;
    let windows = match Window::all() {
        Ok(w) => w,
        Err(e) => {
            return TickResult::Err {
                kind: "list".into(),
                msg: format!("枚举窗口失败: {e}"),
            };
        }
    };
    let elapsed_enum = t_enum.elapsed();

    // ── 截图阶段 ──
    let t_cap = Instant::now();
    let target = match windows
        .into_iter()
        .find(|w| {
            if w.is_minimized().unwrap_or(true) {
                return false;
            }
            let app = w.app_name().unwrap_or_default().to_lowercase();
            let title = w.title().unwrap_or_default().to_lowercase();
            app.contains(&needle) || title.contains(&needle)
        }) {
        Some(t) => t,
        None => {
            return TickResult::Err {
                kind: "empty".into(),
                msg: format!("未找到进程「{process_name}」的可见窗口"),
            };
        }
    };

    let image = match target.capture_image() {
        Ok(img) => img,
        Err(e) => {
            return TickResult::Err {
                kind: "xcap".into(),
                msg: format!("截取窗口失败: {e}"),
            };
        }
    };
    let elapsed_cap = t_cap.elapsed();
    let width = image.width();
    let height = image.height();

    // ── 落盘 PNG 阶段 ──
    let t_save = Instant::now();
    let out_dir = env::temp_dir().join("loy_showdown_stress_captures");
    let _ = fs::create_dir_all(&out_dir);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = out_dir.join(format!("stress_{stamp}.png"));
    if let Err(e) = image.save(&path) {
        return TickResult::Err {
            kind: "save".into(),
            msg: format!("保存截图失败: {e}"),
        };
    }
    let elapsed_save = t_save.elapsed();

    // ── 读取 + base64 阶段 ──
    let t_b64 = Instant::now();
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) => {
            return TickResult::Err {
                kind: "b64".into(),
                msg: format!("读取截图失败: {e}"),
            };
        }
    };
    let png_bytes = bytes.len() as u64;
    use base64::Engine as _;
    let _ = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let elapsed_b64 = t_b64.elapsed();

    // ── 清理（purge 模式：读完即删，不改计时）──
    if purge {
        let _ = fs::remove_file(&path);
    }

    TickResult::Ok {
        width,
        height,
        png_bytes,
        phases: PhaseNs {
            enumerate: elapsed_enum.as_nanos(),
            capture: elapsed_cap.as_nanos(),
            save: elapsed_save.as_nanos(),
            b64: elapsed_b64.as_nanos(),
        },
    }
}

// ── 前台检测探针（复刻 foreground_matches_target L481-512）──
// 生产端另一个函数内 static XCAP_LOCK（L484），与 capture_once 各自独立。
fn foreground_probe(target: &str) -> Result<bool, String> {
    static FG_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = FG_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    let target_l = target.trim().to_lowercase();
    let own_l = env::current_exe()
        .ok()
        .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_lowercase()))
        .unwrap_or_default();

    use xcap::Window;
    let windows = Window::all().map_err(|e| format!("枚举窗口失败: {e}"))?;
    for w in windows {
        if !w.is_focused().unwrap_or(false) {
            continue;
        }
        let name = w.app_name().unwrap_or_default().trim().to_lowercase();
        if name.is_empty() {
            continue;
        }
        if !target_l.is_empty() && (name.contains(&target_l) || target_l.contains(&name)) {
            return Ok(true);
        }
        if !own_l.is_empty() && (name.contains(&own_l) || own_l.contains(&name)) {
            return Ok(true);
        }
    }
    Ok(false)
}

// ── 列出所有可见窗口 ──
fn list_windows() {
    use xcap::Window;
    let windows = Window::all().expect("枚举窗口失败");
    println!("PID\tTITLE\tAPP_NAME");
    for w in &windows {
        if w.is_minimized().unwrap_or(true) {
            continue;
        }
        println!(
            "{}\t{}\t{}",
            w.pid().unwrap_or(0),
            w.title().unwrap_or_default(),
            w.app_name().unwrap_or_default(),
        );
    }
}

fn parse_args() -> (String, bool, u64, String, Option<String>, bool) {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut target = env::var("STRESS_TARGET").unwrap_or_else(|_| DEFAULT_TARGET.to_string());
    let mut once = false;
    let mut secs = env::var("STRESS_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(600u64);
    let mut csv_path: Option<String> = env::var("STRESS_CSV").ok();
    let mut out_dir = env::var("STRESS_OUTDIR")
        .unwrap_or_else(|_| "out_1_5".to_string());
    let mut purge = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--list" => {
                list_windows();
                std::process::exit(0);
            }
            "--once" => once = true,
            "--target" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    target = v.clone();
                }
            }
            "--secs" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    secs = v.parse().unwrap_or(secs);
                }
            }
            "--csv" => {
                i += 1;
                csv_path = args.get(i).cloned();
            }
            "--outdir" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    out_dir = v.clone();
                }
            }
            "--purge" => purge = true,
            other => {
                eprintln!("未知参数: {other}");
                eprintln!("用法: capture-stress [--list|--once|--target NAME|--secs N|--csv PATH|--outdir DIR|--purge]");
                std::process::exit(1);
            }
        }
        i += 1;
    }

    (target, once, secs, out_dir, csv_path, purge)
}

fn main() {
    let (target, once, secs, out_dir, csv_path, purge) = parse_args();

    if once {
        match capture_once(&target, purge) {
            TickResult::Ok { width, height, png_bytes, phases } => {
                println!(
                    "OK {width}x{height} {png_bytes}B | enum={:.1}ms cap={:.1}ms save={:.1}ms b64={:.1}ms",
                    phases.enumerate as f64 / 1e6,
                    phases.capture as f64 / 1e6,
                    phases.save as f64 / 1e6,
                    phases.b64 as f64 / 1e6,
                );
            }
            TickResult::Err { kind, msg } => {
                eprintln!("ERR [{kind}] {msg}");
                std::process::exit(2);
            }
        }
        return;
    }

    // ── 连续压测模式 ──
    let _ = fs::create_dir_all(&out_dir);
    let mut csv_writer: Option<BufWriter<File>> = csv_path.as_ref().map(|p| {
        let f = File::create(&p).expect("创建 CSV 失败");
        let mut w = BufWriter::new(f);
        writeln!(w, "tick,ts_ms,ok,width,height,png_bytes,ms,enum_ms,cap_ms,save_ms,b64_ms,err_kind").unwrap();
        w
    });

    // 启动前台检测线程（复刻 start_foreground_detector L458-478 的轮询节奏）
    let fg_running = Arc::new(AtomicBool::new(true));
    let fg_target = target.clone();
    let fg_handle = {
        let running = Arc::clone(&fg_running);
        std::thread::spawn(move || {
            let mut last: Option<bool> = None;
            let mut ticks = 0u64;
            while running.load(Ordering::Relaxed) {
                ticks += 1;
                let active = foreground_probe(&fg_target).unwrap_or(false);
                if Some(active) != last {
                    let prev = last;
                    last = Some(active);
                    eprintln!(
                        "[fg-probe #{ticks}] active={active} (changed from {prev:?})",
                    );
                }
                std::thread::sleep(Duration::from_millis(FOREGROUND_INTERVAL_MS));
            }
        })
    };

    // ── 主循环：200ms 哨兵档 ──
    let deadline = Instant::now() + Duration::from_secs(secs);
    let mut tick = 0u64;
    let mut total_ok = 0u64;
    let mut total_err = 0u64;
    let mut sum_ms = 0f64;
    let mut sum_png = 0u64;
    let mut sum_phase_enum = 0u128;
    let mut sum_phase_cap = 0u128;
    let mut sum_phase_save = 0u128;
    let mut sum_phase_b64 = 0u128;
    let mut max_ms = 0f64;
    let mut err_kinds: std::collections::HashMap<String, u64> = std::collections::HashMap::new();

    let mut last_summary = Instant::now();
    let mut summary_tick_start = 0u64;

    let all_start = Instant::now();
    eprintln!("[stress] target={target} secs={secs} purge={purge} | started");

    while Instant::now() < deadline {
        tick += 1;
        let t_tick = Instant::now();
        let ts_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        match capture_once(&target, purge) {
            TickResult::Ok { width, height, png_bytes, phases } => {
                let ms = t_tick.elapsed().as_secs_f64() * 1000.0;
                total_ok += 1;
                sum_ms += ms;
                sum_png += png_bytes;
                sum_phase_enum += phases.enumerate;
                sum_phase_cap += phases.capture;
                sum_phase_save += phases.save;
                sum_phase_b64 += phases.b64;
                if ms > max_ms {
                    max_ms = ms;
                }

                // 每 tick 明细写 CSV
                if let Some(ref mut w) = csv_writer {
                    let _ = writeln!(
                        w,
                        "{tick},{ts_ms},1,{width},{height},{png_bytes},{ms:.2},{:.1},{:.1},{:.1},{:.1},",
                        phases.enumerate as f64 / 1e6,
                        phases.capture as f64 / 1e6,
                        phases.save as f64 / 1e6,
                        phases.b64 as f64 / 1e6,
                    );
                }
            }
            TickResult::Err { kind, msg } => {
                let ms = t_tick.elapsed().as_secs_f64() * 1000.0;
                total_err += 1;
                *err_kinds.entry(kind.clone()).or_insert(0) += 1;

                if let Some(ref mut w) = csv_writer {
                    let _ = writeln!(
                        w,
                        "{tick},{ts_ms},0,0,0,0,{ms:.2},0,0,0,0,{kind}",
                    );
                }

                eprintln!("[tick #{tick}] ERR [{kind}] {msg}");
            }
        }

        // 每 30s SUMMARY
        if last_summary.elapsed() >= Duration::from_secs(SUMMARY_EVERY_SECS) {
            let done = tick - summary_tick_start;
            let ticks_ok = total_ok; // cumulative
            let ticks_err = total_err;
            let avg_ms = if ticks_ok > 0 { sum_ms / ticks_ok as f64 } else { 0.0 };
            eprintln!(
                "[stress] SUMMARY tick={tick} done={done} total_ok={ticks_ok} total_err={ticks_err} avg_ms={avg_ms:.2} max_ms={max_ms:.2}",
            );
            last_summary = Instant::now();
            summary_tick_start = tick;
        }

        // 对齐 200ms 间隔（减去已用时间）
        let elapsed = t_tick.elapsed();
        let interval = Duration::from_millis(SENTINEL_INTERVAL_MS);
        if elapsed < interval {
            std::thread::sleep(interval - elapsed);
        } else {
            eprintln!("[tick #{tick}] OVERSHOT {:.1}ms", elapsed.as_secs_f64() * 1000.0 - SENTINEL_INTERVAL_MS as f64);
        }
    }

    // ── 停止前台检测线程 ──
    fg_running.store(false, Ordering::Relaxed);
    let _ = fg_handle.join();

    // ── FINAL ──
    let total_secs = all_start.elapsed().as_secs_f64();
    let avg_ms = if total_ok > 0 { sum_ms / total_ok as f64 } else { 0.0 };
    let avg_png = if total_ok > 0 { sum_png / total_ok } else { 0 };
    let p_enum = if total_ok > 0 { sum_phase_enum as f64 / total_ok as f64 / 1e6 } else { 0.0 };
    let p_cap = if total_ok > 0 { sum_phase_cap as f64 / total_ok as f64 / 1e6 } else { 0.0 };
    let p_save = if total_ok > 0 { sum_phase_save as f64 / total_ok as f64 / 1e6 } else { 0.0 };
    let p_b64 = if total_ok > 0 { sum_phase_b64 as f64 / total_ok as f64 / 1e6 } else { 0.0 };

    println!(
        "FINAL,secs={total_secs:.0},ticks={tick},ok={total_ok},err={total_err},avg_ms={avg_ms:.2},max_ms={max_ms:.2},avg_png_bytes={avg_png},phase_avg_ms=enum:{p_enum:.2}/capture:{p_cap:.2}/save:{p_save:.2}/b64:{p_b64:.2},err_kinds={err_kinds:?}"
    );

    if total_err > 0 {
        for (kind, count) in &err_kinds {
            println!("ERRKIND,{kind},{count}");
        }
    }

    if let Some(p) = csv_path {
        eprintln!("[stress] CSV → {p}");
    }
}
