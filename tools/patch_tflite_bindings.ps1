# 临时补丁脚本：为 tflite_flutter 本地副本的 FFI 绑定类添加 final 修饰符
# 背景：Dart 3 中 ffi.Opaque/Struct/Union 为 base class，子类必须声明为 base/final/sealed
# 上游 ffigen 在新版 Dart 下会生成 `final class`，此副本为旧版生成结果，需补丁。
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File tools\patch_tflite_bindings.ps1

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$file = Join-Path $repoRoot 'third_party\tflite_flutter\lib\src\bindings\tensorflow_lite_bindings_generated.dart'

if (-not (Test-Path $file)) {
    Write-Error "目标文件不存在: $file"
    exit 1
}

$content = [System.IO.File]::ReadAllText($file)

$before = ([regex]::Matches($content, '(?m)^class \w+ extends ffi\.(Opaque|Struct|Union)')).Count

# 仅对行首的 `class Xxx extends ffi.Opaque/Struct/Union` 添加 final 前缀
$content = [regex]::Replace($content, '(?m)^class (\w+ extends ffi\.(Opaque|Struct|Union))', 'final class $1')

$afterFinal = ([regex]::Matches($content, '(?m)^final class \w+ extends ffi\.(Opaque|Struct|Union)')).Count
$remaining = ([regex]::Matches($content, '(?m)^class \w+ extends ffi\.(Opaque|Struct|Union)')).Count

# 以无 BOM 的 UTF-8 写回，避免破坏 Dart 源码编码
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($file, $content, $utf8NoBom)

Write-Output "before=$before afterFinal=$afterFinal remainingPlain=$remaining"