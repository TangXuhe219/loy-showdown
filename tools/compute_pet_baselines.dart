/// 精灵定位种群基准预计算脚本（版本更新时运行，App 运行期不调用）。
///
/// 用途：扫描全精灵表（六维种族值）与全技能（威力），计算 4 个「前 30%」百分位
/// （p70），并覆写 [lib/config/pet_position_config.dart] 的 [kPetPopulationStats]，
/// 使精灵定位归一化基准随版本数据自适应。
///
/// 运行方式（在版本更新 / 数据包重导流水线中）：
/// ```bash
/// dart run tools/compute_pet_baselines.dart
/// ```
///
/// 设计约束（用户确认 2026-08-12）：
/// - 仅在此脚本中做全量统计；App 运行期只读 [kPetPopulationStats]，零实时计算。
/// - 若 DB 为空（未导入数据包），脚本输出 fallback 值并写入，不抛异常。
library;

import 'dart:io';

import 'package:battle_core/battle_core.dart' hide Skill, SkillCategory;
import 'package:battle_protocol/battle_protocol.dart' as proto;
import 'package:drift/drift.dart';

import '../lib/data/database.dart';
import '../lib/application/self_play/pet_form_spec_converter.dart';

/// 计算升序数列的第 p 百分位（nearest-rank，p∈[0,1]）。
double _percentile(List<double> sorted, double p) {
  if (sorted.isEmpty) return 0.0;
  if (sorted.length == 1) return sorted.first;
  final rank = (p * (sorted.length - 1)).round();
  return sorted[rank.clamp(0, sorted.length - 1)];
}

/// 从 proto.SkillSpec 提取威力数值（兼容固定/可变威力与 int/double 形态）。
int? _skillPower(proto.SkillSpec spec) {
  final dynamic pw = spec.power;
  if (pw == null) return null;
  if (pw is int) return pw;
  if (pw is double) return pw.round();
  // 密封类形态（FixedPower/VaiablePower）：尝试取 value/base 字段
  try {
    // ignore: avoid_dynamic_calls
    final v = (pw as dynamic).value ?? (pw as dynamic).base;
    if (v is int) return v;
    if (v is double) return v.round();
  } catch (_) {
    return null;
  }
  return null;
}

Future<void> main() async {
  final db = AppDatabase();

  // 1. 全精灵六维 → 算 speed / offense(max(物攻,魔攻)) / bulk(HP+物防+魔防) 的 p70
  final forms = await db.select(db.petForms).get();
  final speeds = <double>[];
  final offenses = <double>[];
  final bulks = <double>[];
  for (final f in forms) {
    final hp = f.hp;
    final atk = f.attack;
    final mag = f.magicAttack;
    final def = f.defense;
    final mdef = f.magicDefense;
    final spd = f.speed;
    if ([hp, atk, mag, def, mdef, spd].any((v) => v == null)) continue;
    speeds.add(spd!.toDouble());
    offenses.add((atk! > mag! ? atk : mag).toDouble());
    bulks.add((hp! + def! + mdef!).toDouble());
  }
  speeds.sort();
  offenses.sort();
  bulks.sort();

  // 2. 全技能威力 → 算 power p70
  final skillRows = await db.select(db.skills).get();
  final powers = <double>[];
  for (final row in skillRows) {
    final p = _skillPower(skillRowToSpec(row));
    if (p != null) powers.add(p.toDouble());
  }
  powers.sort();

  final speedP70 = _percentile(speeds, 0.7);
  final offenseP70 = _percentile(offenses, 0.7);
  final bulkP70 = _percentile(bulks, 0.7);
  final powerP70 = _percentile(powers, 0.7);

  // 3. 覆写 config 文件
  final file = File('lib/config/pet_position_config.dart');
  final content = '''
/// 精灵定位种群基准配置（由 tools/compute_pet_baselines.dart 预计算产出，App 运行期只读）。
///
/// 本文件由版本更新流水线自动覆写，不要手动修改数值。
library;

import '../models/pet_population_stats.dart';

/// 全精灵前 30% 基准线（speed / offense / bulk / power 的 p70 百分位）。
/// 样本量：形态 ${forms.length} 个，技能 ${skillRows.length} 个。
const PetPopulationStats kPetPopulationStats = PetPopulationStats(
  speedP70: ${speedP70.toStringAsFixed(1)},
  offenseP70: ${offenseP70.toStringAsFixed(1)},
  bulkP70: ${bulkP70.toStringAsFixed(1)},
  powerP70: ${powerP70.toStringAsFixed(1)},
);
''';
  await file.writeAsString(content);

  // ignore: avoid_print
  print('[compute_pet_baselines] 样本: 形态=${forms.length}, 技能=${skillRows.length}');
  // ignore: avoid_print
  print('[compute_pet_baselines] p70 -> '
      'speed=$speedP70, offense=$offenseP70, bulk=$bulkP70, power=$powerP70');
  // ignore: avoid_print
  print('[compute_pet_baselines] 已覆写 ${file.path}');
}
