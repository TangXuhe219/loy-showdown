/// 阵容码解码验证脚本。
///
/// 用法：dart tools/verify_lineup_code.dart
library;

import 'package:loy_showdown/models/lineup_code.dart';

void main() {
  const code = 'B~G6X~~~Q~C~BQBPBTbAli~ayJy~a-JS~a-HG~1c~~~M~V~BQBPBUayIY~bPOG~bZA0~bKWi~v6~~~H~W~BSBRBUbKTk~bKTu~bWjA~bPME~zW~~~H~X~BQBPBUbRrc~bDBK~a5PY~a2y0~u_~~~C~c~BPBT00a0W4~a0XC~a0Yc~a0Yw~xU~~~G~V~BPBTBUbKT4~bKTa~ax_o~ayDs~ZZC~FA~A~A~D~A~A~A~A~A~A~A~A~';

  print('阵容码长度: ${code.length}');
  print('');

  final result = decodeLineupCode(code);

  if (result == null) {
    print('❌ 解码失败！返回 null');
    return;
  }

  print('✅ 解码成功！');
  print('══════════════════════════════════════');
  print('版本号: ${result.version}');
  print('宠物数量: ${result.petNum}');
  print('共鸣魔法 ID: ${result.magicId}');
  print('队伍类型: ${result.teamType}');
  print('──────────────────────────────────────');

  for (var i = 0; i < result.pets.length; i++) {
    final pet = result.pets[i];
    print('宠物 ${i + 1}:');
    print('  baseConfId (→pokedexNo): ${pet.baseConfId}');
    print('  bloodId: ${pet.bloodId} (${_bloodName(pet.bloodId)})');
    print('  natureId: ${pet.natureId} (${natureIdToName[pet.natureId] ?? "未知"})');
    print('  IV 属性类型: ${pet.ivAttributes}');
    print('  正面属性类型: ${pet.posAttrType} (${nonPercentAttributeTypeToStatName[pet.posAttrType] ?? "无"})');
    print('  负面属性类型: ${pet.negAttrType} (${nonPercentAttributeTypeToStatName[pet.negAttrType] ?? "无"})');
    print('  技能 ID: ${pet.skillIds}');
    print('──────────────────────────────────────');
  }

  // 往返验证
  final encoded = encodeLineupCode(result);
  print('');
  print('══════════════════════════════════════');
  print('往返测试:');
  print('  原始码长度: ${code.length}');
  print('  编码码长度: ${encoded.length}');
  print('  长度一致: ${code.length == encoded.length}');
  print('  内容一致: ${code == encoded}');

  if (code != encoded) {
    print('');
    print('⚠️ 编码结果与原始码不一致！');
    print('  原始: $code');
    print('  编码: $encoded');

    // 逐字符比较找差异
    final minLen = code.length < encoded.length ? code.length : encoded.length;
    for (var i = 0; i < minLen; i++) {
      if (code[i] != encoded[i]) {
        print('  首个差异位置: $i (原始="${code[i]}", 编码="${encoded[i]}")');
        break;
      }
    }
  } else {
    print('✅ 往返完全一致！');
  }
}

String _bloodName(int bloodId) {
  return switch (bloodId) {
    1 => '普通',
    2 => '草系',
    3 => '火系',
    4 => '水系',
    5 => '光系',
    6 => '地系',
    7 => '冰系',
    8 => '龙系',
    9 => '电系',
    10 => '毒系',
    11 => '虫系',
    12 => '武系',
    13 => '翼系',
    14 => '萌系',
    15 => '幽灵系',
    16 => '恶系',
    17 => '机械系',
    18 => '幻系',
    19 => '首领',
    _ => '未知($bloodId)',
  };
}