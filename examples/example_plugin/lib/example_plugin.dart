/// 示例插件：胜疗（Victory Heal）
///
/// 特性效果：
/// - onAfterSkillDamage：若击倒对手，自身回复 25 HP 并设置 'victory_healed' 标记。
///
/// 本文件演示：
/// 1. 实现 [TraitPlugin] 接口（来自 battle_core 包）
/// 2. main() 中与主 Isolate 的握手通信协议
/// 3. JSON 序列化的 PluginResult / PluginEffect 跨 Isolate 传输
///
/// ── 编译为 .dill ──
///
/// 在项目根目录执行：
///   cd examples/example_plugin
///   dart pub get
///   dart compile kernel lib/example_plugin.dart -o example_plugin.dill
///
/// 产出 example_plugin.dill 即插件文件，与 plugin.json 一起放入数据包的
/// plugins/ 目录即可被 battle_server 自动加载。
///
/// ── Isolate 通信协议 ──
///
/// 主机（battle_server）                     插件 Isolate（本文件）
///   │                                         │
///   │─ Isolate.spawnUri(.dill, [], parentPort)─→│ main(args, parentPort)
///   │                                         │ 创建 ReceivePort
///   │←─ {type:"init_ok", traitName:"胜疗",
///   │    handledHooks:[...], replyPort:... } ─│ parentPort.send(...)
///   │                                         │
///   │─ {type:"hook", hookName:...,
///   │    context:{...}, replyPort:...} ───────→│ 插件处理 hook
///   │←─ {type:"hook_result", result:{...}} ───│ replyPort.send(...)
///   │                                         │
///   │─ {type:"shutdown"} ─────────────────────→│ ReceivePort.close()
///   │   isolate.kill()                        │
library;

import 'dart:isolate';

import 'package:battle_core/battle_core.dart' as core;

// ═══════════════════════════════════════════════════════════════════════════
// 入口：Isolate 通信握手
// ═══════════════════════════════════════════════════════════════════════════

/// 插件 Isolate 入口。
///
/// [args] — spawnUri 传入的命令行参数（本例为空列表）。
/// [parentPort] — 与主 Isolate 通信的 SendPort（即 spawnUri 的 message 参数）。
///
/// 流程：
/// 1. 创建插件侧 ReceivePort，用于接收主 Isolate 的 hook 请求。
/// 2. 通过 parentPort 向主 Isolate 发送 init_ok（含插件元数据 + replyPort）。
/// 3. 监听 hook / shutdown 消息。
void main(List<String> args, SendPort parentPort) {
  // 创建插件侧通信端口
  final pluginPort = ReceivePort();

  // 实例化特性插件
  const plugin = VictoryHealPlugin();

  // 握手：通知主 Isolate 插件就绪
  parentPort.send({
    'type': 'init_ok',
    'traitName': plugin.traitName,
    'handledHooks': plugin.handledHooks.toList(),
    'replyPort': pluginPort.sendPort,
  });

  // 监听 hook 请求
  pluginPort.listen((message) async {
    final msg = message as Map<String, dynamic>;
    final type = msg['type'] as String?;

    switch (type) {
      case 'hook':
        // 处理 hook 事件
        final hookName = msg['hookName'] as String;
        final context = msg['context'] as Map<String, dynamic>;
        final replyPort = msg['replyPort'] as SendPort;

        final result = await plugin.onHook(hookName, context);

        // 回传结果（null 表示"不处理"）
        replyPort.send({
          'type': 'hook_result',
          'result': result?.toJson(),
        });
        break;

      case 'shutdown':
        // 清理端口，让 Isolate 自然退出
        pluginPort.close();
        break;
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 特性插件实现
// ═══════════════════════════════════════════════════════════════════════════

/// 胜疗特性：击败对手后回复自身 HP。
///
/// 实际效果：
/// - 当持有本特性的精灵使用技能击倒对手时（defenderDefeated=true），
///   自身回复 25 HP 并设置 'victory_healed' 标记。
///
/// 标记用途：其他 hook（如 onTurnEnd）可通过 traitBuffs['victory_healed']
/// 读取此标记做连锁判定（本示例未实现，仅作说明）。
class VictoryHealPlugin extends core.TraitPlugin {
  const VictoryHealPlugin();

  @override
  String get traitName => '胜疗';

  @override
  Set<String> get handledHooks => {'onAfterSkillDamage'};

  @override
  Future<core.PluginResult?> onHook(
    String hookName,
    Map<String, dynamic> context,
  ) async {
    switch (hookName) {
      case 'onAfterSkillDamage':
        return _onAfterSkillDamage(context);
      default:
        return null;
    }
  }

  /// 处理 onAfterSkillDamage hook。
  ///
  /// [context] 结构（由 PluginTrait._onAfterSkillDamage 构建）：
  /// ```json
  /// {
  ///   "hp": 100, "maxHp": 150, "energy": 85, "petIdx": 0,
  ///   "baseStats": { "attack": 120, "defense": 90, ... },
  ///   "traitBuffs": { ... },
  ///   "turn": 3, "attackerIdx": 0, "defenderIdx": 1,
  ///   "skill": { "name": "龙爪", "power": 100, "type": "dragon", ... },
  ///   "typeModifier": 1.5, "effectiveCost": 2,
  ///   "defenderDefeated": true
  /// }
  /// ```
  core.PluginResult? _onAfterSkillDamage(Map<String, dynamic> context) {
    final defenderDefeated = context['defenderDefeated'] as bool? ?? false;

    if (!defenderDefeated) return null; // 未击倒 → 无效果

    // 击倒对手 → 回复 25 HP + 设置标记
    return core.PluginResult(effects: const [
      core.HealEffect(target: 'self', amount: 25),
      core.SetFlagEffect(flagKey: 'victory_healed', flagValue: 1),
    ]);
  }
}