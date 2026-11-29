# window_capture — 特定应用窗口客户区截图 CLI（v1.1.6）。
#
# 编译：cmake -S . -B build && cmake --build build --config Release
# 产物：build/Release/window_capture.exe
# 依赖：Windows SDK（GDI+ 系统自带），无第三方库。

cmake_minimum_required(VERSION 3.16)
project(window_capture LANGUAGES CXX)

add_executable(window_capture main.cpp)
target_compile_features(window_capture PRIVATE cxx_std_17)
target_link_libraries(window_capture PRIVATE gdiplus)

# 与项目 C++ 一致的严格编译（警告即错误）
if(MSVC)
  target_compile_options(window_capture PRIVATE /W4 /WX)
endif()
