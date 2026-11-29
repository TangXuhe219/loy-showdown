// tools/window_capture/main.cpp — 特定应用窗口客户区截图 CLI（v1.1.6）。
//
// 用途：开发机批量采集「纯游戏画面」截图（不含标题栏/边框），供区域标定与
// 训练样本采集；与 App 内 WindowCaptureService（windows/runner 通道）同源能力。
//
// 用法：
//   window_capture.exe --process game.exe --output out_dir [--count N] [--interval MS]
//   - --process   目标应用进程名（大小写不敏感，可省略 .exe）   必填
//   - --output    输出目录（默认当前目录）；以 .png 结尾则视为单文件
//   - --count     连拍张数（默认 1，采集训练样本用）
//   - --interval  连拍间隔毫秒（默认 2000）
//   - --quiet     安静模式（不打印过程，仅退出码）
// 输出：out_dir/window_capture_<时间戳>[_<序号>].png
//
// 编译：cmake -S . -B build && cmake --build build --config Release
// 依赖：Windows SDK（GDI+ 系统自带），无第三方库。
//
// 实际实现效果：
// - 枚举顶层窗口，按进程名定位「可见 + 有标题 + 非自身进程」的第一个窗口
// - GetClientRect 客户区尺寸 → PrintWindow(hwnd, mem_dc, PW_CLIENTONLY)
//   仅绘制客户区（不含标题栏/边框）→ GDI+ 编码 PNG
// - 限制：PrintWindow 对 DirectX 硬件加速（独占全屏）窗口可能截到黑屏，
//   目标应用建议以**窗口模式**运行（开发机标定场景满足）

#include <windows.h>
#include <gdiplus.h>
#include <shellscalingapi.h>

#include <cstdio>
#include <cwctype>
#include <string>
#include <vector>

namespace {

// 进程名归一化：转小写并去掉 ".exe" 后缀（匹配大小写不敏感）。
std::wstring NormalizeProcessName(const std::wstring& name) {
  std::wstring lower = name;
  for (auto& c : lower) c = towlower(c);
  const std::wstring suffix = L".exe";
  if (lower.size() > suffix.size() &&
      lower.compare(lower.size() - suffix.size(), suffix.size(), suffix) == 0) {
    lower.resize(lower.size() - suffix.size());
  }
  return lower;
}

// 顶层窗口枚举上下文：按进程名匹配。
struct WindowMatchContext {
  std::wstring process_name_lower;
  HWND found = nullptr;
  std::wstring title;
  RECT client_rect = {};
};

// 顶层窗口枚举回调（EnumWindows）。
BOOL CALLBACK FindWindowByProcessProc(HWND hwnd, LPARAM lparam) {
  WindowMatchContext* ctx = reinterpret_cast<WindowMatchContext*>(lparam);
  if (ctx->found != nullptr) return FALSE;
  if (!::IsWindowVisible(hwnd)) return TRUE;
  if (::GetWindowTextLengthW(hwnd) <= 0) return TRUE;

  DWORD pid = 0;
  ::GetWindowThreadProcessId(hwnd, &pid);
  if (pid == 0 || pid == ::GetCurrentProcessId()) return TRUE;

  HANDLE proc = ::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (proc == nullptr) return TRUE;
  wchar_t exe_path[MAX_PATH] = {};
  DWORD path_size = MAX_PATH;
  ::QueryFullProcessImageNameW(proc, 0, exe_path, &path_size);
  ::CloseHandle(proc);

  const std::wstring path(exe_path);
  const size_t slash = path.find_last_of(L"\\/");
  const std::wstring exe_name =
      slash == std::wstring::npos ? path : path.substr(slash + 1);
  if (NormalizeProcessName(exe_name) != ctx->process_name_lower) return TRUE;

  ctx->found = hwnd;
  const int len = ::GetWindowTextLengthW(hwnd);
  std::wstring title(static_cast<size_t>(len) + 1, 0);
  ::GetWindowTextW(hwnd, title.data(), len + 1);
  title.resize(static_cast<size_t>(len));
  ctx->title = title;
  ::GetClientRect(hwnd, &ctx->client_rect);
  return FALSE;
}

// 查找指定 MIME 类型的 GDI+ 编码器 CLSID。
int GetEncoderClsid(const wchar_t* mime_type, CLSID* clsid) {
  UINT num = 0, size = 0;
  Gdiplus::GetImageEncodersSize(&num, &size);
  if (size == 0) return -1;
  std::vector<BYTE> buffer(size);
  Gdiplus::ImageCodecInfo* info =
      reinterpret_cast<Gdiplus::ImageCodecInfo*>(buffer.data());
  Gdiplus::GetImageEncoders(num, size, info);
  for (UINT i = 0; i < num; ++i) {
    if (wcscmp(info[i].MimeType, mime_type) == 0) {
      *clsid = info[i].Clsid;
      return i;
    }
  }
  return -1;
}

// 位图是否「几乎全黑」：非黑像素占比 < 0.5% 判定无效
// （PrintWindow 对 DX 硬件加速窗口的典型失败形态——返回 TRUE 但内容全黑）。
bool IsBitmapMostlyBlack(HBITMAP bmp, HDC mem_dc) {
  BITMAP bm = {};
  ::GetObject(bmp, sizeof(bm), &bm);
  if (bm.bmWidth <= 0 || bm.bmHeight <= 0) return true;
  std::vector<DWORD> pixels(static_cast<size_t>(bm.bmWidth) * bm.bmHeight);
  BITMAPINFO bmi = {};
  bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  bmi.bmiHeader.biWidth = bm.bmWidth;
  bmi.bmiHeader.biHeight = -bm.bmHeight;  // 自顶向下（top-down）
  bmi.bmiHeader.biPlanes = 1;
  bmi.bmiHeader.biBitCount = 32;
  bmi.bmiHeader.biCompression = BI_RGB;
  const int lines = ::GetDIBits(mem_dc, bmp, 0, bm.bmHeight, pixels.data(),
                                &bmi, DIB_RGB_COLORS);
  if (lines <= 0) return true;
  int nonblack = 0;
  for (const DWORD p : pixels) {
    if ((p & 0x00FFFFFF) != 0) nonblack++;
  }
  return nonblack * 100 <= static_cast<int>(pixels.size()) / 2;
}

// 截取窗口客户区为 PNG；成功返回 true。
//
// 阶段 1：PrintWindow(PW_CLIENTONLY) 仅绘制客户区（不含标题栏/边框）。
// 阶段 2 兜底：PrintWindow 失败或黑屏（UE/Unity 等 DX 硬件加速窗口常见）→
// GDI 屏幕抓取客户区（ClientToScreen 定位 + BitBlt 从屏幕 DC 拷贝）；
// DWM 合成下可抓到 DX 内容，但需窗口可见未被完全遮挡；全屏独占仍失败。
bool CaptureClientAreaToPng(HWND hwnd, const std::wstring& file_path) {
  RECT rc = {};
  if (!::GetClientRect(hwnd, &rc)) return false;
  const int width = rc.right - rc.left;
  const int height = rc.bottom - rc.top;
  if (width <= 0 || height <= 0) return false;

  HDC window_dc = ::GetWindowDC(hwnd);
  HDC mem_dc = ::CreateCompatibleDC(window_dc);
  HBITMAP bmp = ::CreateCompatibleBitmap(window_dc, width, height);
  if (bmp == nullptr) {
    ::DeleteDC(mem_dc);
    ::ReleaseDC(hwnd, window_dc);
    return false;
  }
  HGDIOBJ old_bmp = ::SelectObject(mem_dc, bmp);

  bool captured = ::PrintWindow(hwnd, mem_dc, PW_CLIENTONLY) == TRUE;
  if (!captured || IsBitmapMostlyBlack(bmp, mem_dc)) {
    POINT pt = {0, 0};
    ::ClientToScreen(hwnd, &pt);
    HDC screen_dc = ::GetDC(nullptr);
    captured = ::BitBlt(mem_dc, 0, 0, width, height, screen_dc, pt.x, pt.y,
                        SRCCOPY) == TRUE;
    ::ReleaseDC(nullptr, screen_dc);
  }

  bool saved = false;
  if (captured) {
    CLSID png_clsid;
    if (GetEncoderClsid(L"image/png", &png_clsid) >= 0) {
      Gdiplus::Bitmap gdi_bitmap(bmp, nullptr);
      saved =
          gdi_bitmap.Save(file_path.c_str(), &png_clsid, nullptr) == Gdiplus::Ok;
    }
  }

  ::SelectObject(mem_dc, old_bmp);
  ::DeleteObject(bmp);
  ::DeleteDC(mem_dc);
  ::ReleaseDC(hwnd, window_dc);
  return saved;
}

// 后缀（大小写不敏感）判断：--output 以 .png 结尾视为单文件模式。
bool EndsWithIgnoreCase(const std::wstring& s, const std::wstring& suffix) {
  if (s.size() < suffix.size()) return false;
  std::wstring tail = s.substr(s.size() - suffix.size());
  for (auto& c : tail) c = towlower(c);
  return tail == suffix;
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  // DPI aware（Per-Monitor V2）：保证 GetClientRect / ClientToScreen /
  // BitBlt 屏幕抓取都在物理像素域，坐标与尺寸一致（幂等，已设置则失败忽略）。
  ::SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  std::wstring process_name, output = L".";
  int count = 1, interval_ms = 2000;
  bool quiet = false;

  for (int i = 1; i < argc; ++i) {
    const std::wstring arg = argv[i];
    if (arg == L"--process" && i + 1 < argc) {
      process_name = argv[++i];
    } else if (arg == L"--output" && i + 1 < argc) {
      output = argv[++i];
    } else if (arg == L"--count" && i + 1 < argc) {
      count = _wtoi(argv[++i]);
    } else if (arg == L"--interval" && i + 1 < argc) {
      interval_ms = _wtoi(argv[++i]);
    } else if (arg == L"--quiet") {
      quiet = true;
    } else if (arg == L"--help" || arg == L"-h") {
      fwprintf(stderr,
               L"用法: window_capture --process <进程名> "
               L"[--output <目录|文件.png>] [--count N] [--interval MS] [--quiet]\n");
      return 0;
    }
  }

  if (process_name.empty()) {
    fwprintf(stderr, L"错误: 缺少 --process 参数（目标进程名）\n");
    return 1;
  }
  if (count < 1) count = 1;

  Gdiplus::GdiplusStartupInput startup_input;
  ULONG_PTR token = 0;
  Gdiplus::GdiplusStartup(&token, &startup_input, nullptr);

  const bool single_file = EndsWithIgnoreCase(output, L".png");
  if (!single_file) ::CreateDirectoryW(output.c_str(), nullptr);

  const uint64_t start_ts = ::GetTickCount64();
  int success = 0;
  for (int i = 0; i < count; ++i) {
    if (i > 0) ::Sleep(static_cast<DWORD>(interval_ms));

    WindowMatchContext ctx;
    ctx.process_name_lower = NormalizeProcessName(process_name);
    ::EnumWindows(FindWindowByProcessProc, reinterpret_cast<LPARAM>(&ctx));
    if (ctx.found == nullptr) {
      if (!quiet) {
        fwprintf(stderr, L"[%d/%d] 未找到进程 %s 的可见窗口\n", i + 1, count,
                 process_name.c_str());
      }
      continue;
    }

    std::wstring file_path;
    if (single_file) {
      file_path = output;
    } else {
      file_path = output + L"\\window_capture_" + std::to_wstring(start_ts) +
                  (count > 1 ? (L"_" + std::to_wstring(i + 1)) : L"") + L".png";
    }

    if (CaptureClientAreaToPng(ctx.found, file_path)) {
      ++success;
      if (!quiet) {
        fwprintf(stdout, L"[%d/%d] %s（标题: %s, %dx%d）-> %s\n", i + 1, count,
                 process_name.c_str(), ctx.title.c_str(),
                 ctx.client_rect.right - ctx.client_rect.left,
                 ctx.client_rect.bottom - ctx.client_rect.top,
                 file_path.c_str());
      }
    } else if (!quiet) {
      fwprintf(stderr,
               L"[%d/%d] 截图失败（PrintWindow 与屏幕抓取均失败，"
               L"请把窗口置前并以窗口模式运行）: %s\n",
               i + 1, count, process_name.c_str());
    }
  }

  Gdiplus::GdiplusShutdown(token);
  if (!quiet) fwprintf(stdout, L"完成: %d/%d 张\n", success, count);
  return success > 0 ? 0 : 2;
}
