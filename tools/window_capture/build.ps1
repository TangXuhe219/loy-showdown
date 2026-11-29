# 编译 window_capture.exe（需 Visual Studio 与 CMake）。
# 产物：build/Release/window_capture.exe
# 用法：.\build.ps1  或  .\build.ps1 -Generator "Visual Studio 17 2022"
param([string]$Generator = "Visual Studio 17 2022")

cmake -S . -B build -G $Generator
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

cmake --build build --config Release
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "产物: build/Release/window_capture.exe"
Write-Host "示例: .\build\Release\window_capture.exe --process game.exe --output ./shots --count 5 --interval 2000"
