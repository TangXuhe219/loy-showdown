// 导出精灵头像到服务端 — 悬浮战斗助手服务器反推校准（阶段 B，2026-08-07）。
//
// 实际实现效果：
// - 读取客户端 lib/data/pet_asset_map.dart 的 petHeadAssetMap
//   （唯一真相源：DB pet_forms + assets 文件验证生成），导出为服务端索引
// - 复制 assets/images/icons/pets/head/*.webp 到服务端头像目录
// - 生成 packages/battle_server/data/avatars/index.json：
//   {"精灵名": "headicon_xxx", "精灵名|形态名": "headicon_xxx_yyy"}
//   （服务端 CalibrationService 按精灵名/形态加载模板）
//
// 使用方式（在 loy_showdown 根目录）：
//   dart run tools/export_avatars_to_server.dart
//
// 索引生成规则：
// - petHeadAssetMap key 格式 "{精灵名}|{form_type}|{form_name}"
// - form_name 非空 → 键 "精灵名|形态名"（多形态精灵）
// - form_name 为空 → 键 "精灵名"（默认形态；同键多条目时 default 形态优先）

import 'dart:convert';
import 'dart:io';

import 'package:path/path.dart' as p;

import '../lib/data/pet_asset_map.dart' show petHeadAssetMap;

/// 项目根目录（运行目录 = loy_showdown）。
final String repoRoot = Directory.current.path;

/// 源头像目录（客户端 assets）。
final String sourceHeadDir =
    p.join(repoRoot, 'assets', 'images', 'icons', 'pets', 'head');

/// 服务端头像目录。
final String serverAvatarDir =
    p.join(repoRoot, 'packages', 'battle_server', 'data', 'avatars');

Future<void> main() async {
  stdout.writeln('[export_avatars] 源目录: $sourceHeadDir');
  stdout.writeln('[export_avatars] 目标目录: $serverAvatarDir');

  // 1. 校验源目录存在
  final srcDir = Directory(sourceHeadDir);
  if (!await srcDir.exists()) {
    stderr.writeln('[export_avatars] 错误: 源头像目录不存在: $sourceHeadDir');
    exitCode = 1;
    return;
  }

  // 2. 复制 headicon 文件
  final filesDir = Directory(p.join(serverAvatarDir, 'files'));
  await filesDir.create(recursive: true);
  var copied = 0;
  await for (final entity in srcDir.list()) {
    if (entity is! File) continue;
    if (!entity.path.toLowerCase().endsWith('.webp')) continue;
    final dest = File(p.join(filesDir.path, p.basename(entity.path)));
    if (!await dest.exists() ||
        (await dest.length()) != (await entity.length())) {
      await entity.copy(dest.path);
    }
    copied++;
  }
  stdout.writeln('[export_avatars] headicon 文件就绪: $copied 个');

  // 3. 生成 index.json（精灵名 → headicon 文件名）
  final index = <String, String>{};
  petHeadAssetMap.forEach((key, value) {
    final parts = key.split('|');
    if (parts.length < 2) return;
    final name = parts[0].trim();
    final formType = parts[1].trim();
    final formName = (parts.length > 2 ? parts[2] : '').trim();
    if (name.isEmpty) return;

    final indexKey = formName.isEmpty ? name : '$name|$formName';
    final existing = index[indexKey];
    // 同键多条目（如 default 与 leader）：优先保留 default 形态
    if (existing == null || formType == 'default') {
      index[indexKey] = value;
    }
  });
  stdout.writeln('[export_avatars] 索引条目: ${index.length} 个');

  // 4. 校验：索引中的文件是否都存在
  var missing = 0;
  for (final entry in index.entries) {
    final f = File(p.join(filesDir.path, '${entry.value}.webp'));
    if (!await f.exists()) {
      stderr.writeln('[export_avatars] 警告: 索引文件缺失 ${entry.key} -> '
          '${entry.value}.webp');
      missing++;
    }
  }
  if (missing > 0) {
    stderr.writeln('[export_avatars] 注意: $missing 个索引条目无对应文件'
        '（客户端 UI 也会回退默认形态，可接受）');
  }

  // 5. 写入 index.json
  final indexFile = File(p.join(serverAvatarDir, 'index.json'));
  await indexFile.writeAsString(
    const JsonEncoder.withIndent('  ').convert(index),
  );
  stdout.writeln('[export_avatars] 已写入: ${indexFile.path}');
  stdout.writeln('[export_avatars] 完成');
}
