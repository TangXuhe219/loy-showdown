import 'package:flutter/foundation.dart';

/// 验证 USS 采集器 key 提取逻辑：
/// Key('xxx') 是否 == ValueKey<String>('xxx')，能否被 `is ValueKey<String>` 命中。
void main() {
  final k = const Key('appbar_settings');
  print('runtimeType: ${k.runtimeType}');
  print('is ValueKey<String>: ${k is ValueKey<String>}');
  if (k is ValueKey<String>) {
    print('extracted value: ${k.value}');
  }
  // 对照：显式 ValueKey
  const vk = ValueKey<String>('appbar_settings');
  print('Key==ValueKey equality: ${k == vk}');
}
