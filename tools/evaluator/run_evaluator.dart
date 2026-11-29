/// 精灵综合评价系统 — CLI 批处理入口（M8）。
///
/// 实际实现效果：
/// - 从 JSON seed_data（pets.json + skills.json）加载全部精灵形态数据
/// - 运行完整评价流水线（速度排名 → X 回合 → 队友 → 耐久 → 逐精灵评价）
/// - 输出 JSONL 分片 + 元数据 + 进度文件（断点续算）
/// - 合并分片为客户端只读的静态 JSON（assets/data/evaluation_results.json）
///
/// 用法：
/// ```bash
/// # 基本用法（使用默认 seed_data 路径）
/// dart run tools/evaluator/run_evaluator.dart
///
/// # 指定 JSON 路径 + verbose 日志
/// dart run tools/evaluator/run_evaluator.dart --pets-json /path/to/pets.json --skills-json /path/to/skills.json --verbose
///
/// # 仅运行评价，不合并到 assets（开发调试用）
/// dart run tools/evaluator/run_evaluator.dart --no-merge
///
/// # 从头开始（忽略检查点）
/// dart run tools/evaluator/run_evaluator.dart --no-resume
/// ```
///
/// 架构原则（2026-07-29 QQNT 风格 JSON 边界重构）：
/// - 解决 FFI 崩溃：原方案导入 Drift → dart:ffi NativeCallable →
///   Dart SDK 3.12.2 transformer bug（Windows `type 'InvalidType' is not
///   a subtype of type 'FunctionType' in type cast`）
/// - JSON 边界：用已有 seed_data JSON 替代 Drift DB 访问，彻底切断 FFI 依赖
/// - 本脚本仅在开发机运行，不打包进 release APK
/// - 结果以静态 JSON 随版本发布，客户端只读
///
/// 日志规范（规则 19-24）：日志输出到 stderr，JSONL 结果输出到文件。
library;

import 'dart:convert';
import 'dart:io';

import 'package:loy_showdown/tools/combat_evaluator/json_form_loader.dart';
import 'package:loy_showdown/tools/combat_evaluator/real_battle_evaluator.dart';

/// CLI 入口。
///
/// 参数解析（手动解析，不依赖 args 包以减少依赖）：
/// - `--pets-json <path>`：pets.json 路径（默认：assets/seed_data/pets.json）
/// - `--skills-json <path>`：skills.json 路径（默认：assets/seed_data/skills.json）
/// - `--output-dir <path>`：输出目录（默认：tools/evaluator/output）
/// - `--merge-to <path>`：合并结果输出路径（默认：assets/data/evaluation_results.json）
/// - `--no-merge`：不合并到 assets（仅输出分片）
/// - `--no-resume`：忽略检查点，从头开始
/// - `--no-teammate`：不计算队友结果（加速）
/// - `--verbose`：输出 DEBUG 级别日志
/// - `--help` / `-h`：打印帮助信息
Future<void> main(List<String> args) async {
  final cliArgs = _parseArgs(args);

  if (cliArgs.help) {
    _printHelp();
    exit(0);
  }

  final stopwatch = Stopwatch()..start();

  // ── 1. 校验 JSON 文件存在 ──
  final petsFile = File(cliArgs.petsJsonPath);
  if (!petsFile.existsSync()) {
    stderr.writeln('[ERROR] pets.json 不存在：${cliArgs.petsJsonPath}');
    stderr.writeln('提示：使用 --pets-json <path> 指定路径');
    exit(1);
  }
  final skillsFile = File(cliArgs.skillsJsonPath);
  if (!skillsFile.existsSync()) {
    stderr.writeln('[ERROR] skills.json 不存在：${cliArgs.skillsJsonPath}');
    stderr.writeln('提示：使用 --skills-json <path> 指定路径');
    exit(1);
  }

  stderr.writeln('[INFO] 数据源：');
  stderr.writeln('[INFO]   pets.json   = ${cliArgs.petsJsonPath}');
  stderr.writeln('[INFO]   skills.json = ${cliArgs.skillsJsonPath}');

  // ── 2. 从 JSON 加载全部精灵形态 ──
  stderr.writeln('[INFO] 开始加载精灵形态数据...');
  final formData = await loadFormsFromJson(
    petsJsonPath: cliArgs.petsJsonPath,
    skillsJsonPath: cliArgs.skillsJsonPath,
  );
  stderr.writeln('[INFO] 精灵形态加载完成：'
      '${formData.forms.length} 个形态，'
      '${formData.highestStageFormUids.length} 个最高阶形态');

  if (formData.forms.isEmpty) {
    stderr.writeln('[ERROR] 未加载到任何精灵形态数据，请检查 JSON 文件内容');
    exit(1);
  }

  // ── 3. 运行真实对战评价流水线（v2） ──
  stderr.writeln('[INFO] 启动 v2 真实对战评价流水线...');
  final evaluator = RealBattleEvaluator(
    config: RealBattleEvalConfig(
      outputDir: cliArgs.outputDir,
      resumeFromCheckpoint: cliArgs.resume,
      includeTeammate: cliArgs.includeTeammate,
      verboseLogging: cliArgs.verbose,
    ),
  );

  final result = await evaluator.run(
    forms: formData.forms,
    highestStageFormUids: formData.highestStageFormUids,
    engineVersion: 'loy_showdown_evaluator_v2',
    formRange: cliArgs.formRange,
    progressCallback: (processed, total) {
      if (processed % 10 == 0 || processed == total) {
        final pct = total > 0 ? (processed / total * 100).toStringAsFixed(1) : '0.0';
        stderr.writeln('[INFO] 进度：$processed/$total ($pct%)');
      }
    },
  );

  stopwatch.stop();
  stderr.writeln('[INFO] ═══════════════════════════════════════');
  stderr.writeln('[INFO] v2 评价流水线完成');
  stderr.writeln('[INFO]   耗时：${stopwatch.elapsed}');
  stderr.writeln('[INFO]   总精灵数：${result.totalForms}');
  stderr.writeln('[INFO]   成功评价：${result.processedForms}');
  stderr.writeln('[INFO]   失败精灵：${result.errorForms.length}');
  stderr.writeln('[INFO]   输出目录：${cliArgs.outputDir}');

  if (result.errorForms.isNotEmpty) {
    stderr.writeln('[WARN] 失败精灵列表（前 10 个）：');
    for (final entry in result.errorForms.entries.take(10)) {
      stderr.writeln('[WARN]   ${entry.key}: ${entry.value}');
    }
  }

  // ── 4. 合并分片为客户端静态 JSON ──
  if (cliArgs.merge) {
    stderr.writeln('[INFO] 开始合并分片到 ${cliArgs.mergeToPath}...');
    final mergedCount = await _mergeShards(
      outputDir: cliArgs.outputDir,
      mergeToPath: cliArgs.mergeToPath,
    );
    stderr.writeln('[INFO] 合并完成：$mergedCount 条评价结果 → ${cliArgs.mergeToPath}');
  }

  stderr.writeln('[INFO] ═══════════════════════════════════════');
}

// ──────────────────────────────────────────────
// 分片合并
// ──────────────────────────────────────────────

/// 将 JSONL 分片合并为单个 JSON 数组文件。
///
/// 读取 [outputDir]/shards/eval_*.jsonl 全部分片文件，
/// 合并为 JSON 数组写入 [mergeToPath]。
///
/// JSON 数组格式与 [evaluationListProvider] 的 `rootBundle.loadString` 读取一致。
///
/// 返回合并的精灵评价条目数。
Future<int> _mergeShards({
  required String outputDir,
  required String mergeToPath,
}) async {
  final shardsDir = Directory('$outputDir/shards_v2');
  if (!shardsDir.existsSync()) {
    stderr.writeln('[ERROR] 分片目录不存在：${shardsDir.path}');
    return 0;
  }

  // 收集并排序分片文件（eval_0.jsonl, eval_1.jsonl, ...）
  final shardFiles = shardsDir
      .listSync()
      .whereType<File>()
      .where((f) => f.path.endsWith('.jsonl'))
      .toList()
    ..sort((a, b) => a.path.compareTo(b.path));

  if (shardFiles.isEmpty) {
    stderr.writeln('[WARN] 无分片文件可合并');
    return 0;
  }

  // 读取全部分片行，合并为 JSON 数组
  final allEntries = <Map<String, dynamic>>[];
  for (final shardFile in shardFiles) {
    final lines = shardFile.readAsLinesSync();
    for (final line in lines) {
      if (line.trim().isEmpty) continue;
      try {
        allEntries.add(jsonDecode(line) as Map<String, dynamic>);
      } catch (e) {
        stderr.writeln('[WARN] 分片行解析失败，跳过：$e');
      }
    }
  }

  // 写入合并后的 JSON 文件（格式化输出，便于版本控制 diff）
  final outputFile = File(mergeToPath);
  await outputFile.parent.create(recursive: true);
  final jsonStr = JsonEncoder.withIndent('  ').convert(allEntries);
  await outputFile.writeAsString(jsonStr);

  return allEntries.length;
}

// ──────────────────────────────────────────────
// CLI 参数解析
// ──────────────────────────────────────────────

/// CLI 参数。
class _CliArgs {
  _CliArgs({
    this.petsJsonPath = 'assets/seed_data/pets.json',
    this.skillsJsonPath = 'assets/seed_data/skills.json',
    this.outputDir = 'tools/evaluator/output',
    this.mergeToPath = 'assets/data/evaluation_results.json',
    this.merge = true,
    this.resume = true,
    this.includeTeammate = true,
    this.formRange,
    this.verbose = false,
    this.help = false,
  });

  /// pets.json 文件路径（seed_data 精灵数据源）。
  final String petsJsonPath;

  /// skills.json 文件路径（seed_data 技能数据源）。
  final String skillsJsonPath;

  /// 输出目录（分片 + 进度 + 元数据）。
  final String outputDir;

  /// 合并结果输出路径（客户端静态 JSON）。
  final String mergeToPath;

  /// 是否合并分片到 assets。
  final bool merge;

  /// 是否从检查点恢复。
  final bool resume;

  /// 是否计算队友结果。
  final bool includeTeammate;

  /// 分片范围（[start, end) 半开区间，null = 全量）。
  ///
  /// 用于多进程并行跑批：每个进程分配不同范围（如 --form-range 0:100），
  /// 产出独立分片后统一合并。注意多进程需使用不同 --output-dir。
  final ({int start, int end})? formRange;

  /// 是否输出 DEBUG 级别日志。
  final bool verbose;

  /// 是否打印帮助信息。
  final bool help;
}

/// 解析命令行参数。
///
/// 手动解析（不依赖 args 包），支持 `--key value` 和 `--flag` 两种格式。
///
/// 注意：_CliArgs 字段全为 final，每次参数变更需用 copyWith 模式重建。
/// 为避免 _CliArgs.copyWith 样板代码，这里采用累积赋值策略：
/// 先解析到可变 Map，最后一次性构造 _CliArgs。
_CliArgs _parseArgs(List<String> args) {
  var petsJsonPath = 'assets/seed_data/pets.json';
  var skillsJsonPath = 'assets/seed_data/skills.json';
  var outputDir = 'tools/evaluator/output';
  var mergeToPath = 'assets/data/evaluation_results.json';
  var merge = true;
  var resume = true;
  var includeTeammate = true;
  ({int start, int end})? formRange;
  var verbose = false;

  for (var i = 0; i < args.length; i++) {
    final arg = args[i];
    switch (arg) {
      case '--help':
      case '-h':
        return _CliArgs(help: true);
      case '--pets-json':
        if (i + 1 < args.length) {
          petsJsonPath = args[++i];
        }
      case '--skills-json':
        if (i + 1 < args.length) {
          skillsJsonPath = args[++i];
        }
      case '--output-dir':
        if (i + 1 < args.length) {
          outputDir = args[++i];
        }
      case '--merge-to':
        if (i + 1 < args.length) {
          mergeToPath = args[++i];
        }
      case '--form-range':
        if (i + 1 < args.length) {
          final range = args[++i];
          final parts = range.split(':');
          if (parts.length == 2) {
            final start = int.tryParse(parts[0]);
            final end = int.tryParse(parts[1]);
            if (start != null && end != null) {
              formRange = (start: start, end: end);
            } else {
              stderr.writeln('[WARN] --form-range 格式应为 start:end，忽略：$range');
            }
          } else {
            stderr.writeln('[WARN] --form-range 格式应为 start:end，忽略：$range');
          }
        }
      case '--no-merge':
        merge = false;
      case '--no-resume':
        resume = false;
      case '--no-teammate':
        includeTeammate = false;
      case '--verbose':
        verbose = true;
      default:
        stderr.writeln('[WARN] 未知参数：$arg（忽略）');
    }
  }

  return _CliArgs(
    petsJsonPath: petsJsonPath,
    skillsJsonPath: skillsJsonPath,
    outputDir: outputDir,
    mergeToPath: mergeToPath,
    merge: merge,
    resume: resume,
    includeTeammate: includeTeammate,
    formRange: formRange,
    verbose: verbose,
  );
}

/// 打印帮助信息。
void _printHelp() {
  stdout.writeln('''
精灵综合评价系统 — CLI 批处理入口

用法：
  dart run tools/evaluator/run_evaluator.dart [选项]

选项：
  --pets-json <path>     pets.json 路径（默认：assets/seed_data/pets.json）
  --skills-json <path>   skills.json 路径（默认：assets/seed_data/skills.json）
  --output-dir <path>    输出目录（默认：tools/evaluator/output）
  --merge-to <path>      合并结果输出路径（默认：assets/data/evaluation_results.json）
  --form-range a:b       分片范围（基于 isUsed 过滤后列表的 [a,b) 半开区间）。
                         多进程并行时每个进程用不同 --output-dir + 范围，
                         跑完统一合并（示例：--form-range 0:100）
  --no-merge             不合并到 assets（仅输出分片）
  --no-resume            忽略检查点，从头开始
  --no-teammate          不计算队友结果（加速）
  --verbose              输出 DEBUG 级别日志
  -h, --help             打印此帮助信息

示例：
  # 基本用法（v2 真实对战引擎，全量）
  dart run tools/evaluator/run_evaluator.dart

  # 从头开始，不合并
  dart run tools/evaluator/run_evaluator.dart --no-resume --no-merge

  # 多进程并行（8 进程示例，每进程独立输出目录，最后合并第 1 个目录需手动
  # 将所有 shards_v2 汇总；或逐进程 --merge 覆盖合并）
  dart run tools/evaluator/run_evaluator.dart --output-dir out0 --form-range 0:75 --no-merge &
  dart run tools/evaluator/run_evaluator.dart --output-dir out1 --form-range 75:150 --no-merge &
  # ... 跑完后将所有 out*/shards_v2/eval_*.jsonl 汇总到一个目录再合并

输出文件（v2）：
  tools/evaluator/output/
  ├── shards_v2/eval_*.jsonl   # JSONL 分片（每行一只精灵评价 JSON）
  ├── progress_v2.json         # 检查点进度（断点续算）
  └── metadata_v2.json         # 全局元数据（配置 + 统计）

  assets/data/evaluation_results.json  # 合并后的客户端只读 JSON
''');
}
