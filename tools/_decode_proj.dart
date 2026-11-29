/// 解码项目导出码，检查 posAttr/negAttr 和 IV 顺序。
library;

import 'package:loy_showdown/models/lineup_code.dart';

void main() {
  const projCode = 'B~G6X~~~Q~C~BQBPBTbY-y~ayJy~00000a-HG~zp~~~T~e~BPBSBTa0X-~bKUC~000000000031~~~H~b~BPBSBUa22a~a23C~bFcK~ayJK~xU~~~G~c~BPBSBTbKT4~bKTa~ayIs~ax_A~2Q~~~G~E~BPBSBTbMyo~bUGI~bUFM~bMzG~v9~~~Q~Y~BQBTBUa5Ru~ayBW~a5Sg~bRoA~ZZC~FC~E~B~G~B~D~B~E~C~G~G~F~';

  final decoded = decodeLineupCode(projCode);
  if (decoded == null) {
    print('FAIL: decode returned null');
    return;
  }

  print('=== Project code decoded ===');
  for (var i = 0; i < decoded.pets.length; i++) {
    final p = decoded.pets[i];
    final posName = nonPercentAttributeTypeToStatName[p.posAttrType] ?? '?';
    final negName = nonPercentAttributeTypeToStatName[p.negAttrType] ?? '?';
    print('Pet${i + 1}: baseConfId=${p.baseConfId}, natureId=${p.natureId}, posAttr=${p.posAttrType}($posName), negAttr=${p.negAttrType}($negName), ivs=${p.ivAttributes}');
  }

  // Also decode game code for comparison
  const gameCode = 'B~G6X~~~Q~C~BQBPBTbY-y~ayJy~a-JS~a-HG~zp~~~T~e~BSBPBTa0X-~bKUC~000000000031~~~H~b~BSBPBUa22a~a23C~bFcK~ayJK~xU~~~G~c~BSBPBTbKT4~bKTa~ayIs~ax_A~2Q~~~G~E~BSBPBTbMyo~bUGI~bUFM~bMzG~v9~~~Q~Y~BQBTBUa5Ru~ayBW~a5Sg~bRoA~ZZC~FA~A~A~A~A~D~A~A~A~A~A~A~';
  final gameDecoded = decodeLineupCode(gameCode);
  if (gameDecoded == null) return;

  print('');
  print('=== Game code decoded ===');
  for (var i = 0; i < gameDecoded.pets.length; i++) {
    final p = gameDecoded.pets[i];
    final posName = nonPercentAttributeTypeToStatName[p.posAttrType] ?? '?';
    final negName = nonPercentAttributeTypeToStatName[p.negAttrType] ?? '?';
    print('Pet${i + 1}: baseConfId=${p.baseConfId}, natureId=${p.natureId}, posAttr=${p.posAttrType}($posName), negAttr=${p.negAttrType}($negName), ivs=${p.ivAttributes}');
  }

  // Compare differences
  print('');
  print('=== Differences ===');
  for (var i = 0; i < 6; i++) {
    final gp = gameDecoded.pets[i];
    final pp = decoded.pets[i];
    final diffs = <String>[];
    if (gp.baseConfId != pp.baseConfId) diffs.add('baseConfId: ${gp.baseConfId}→${pp.baseConfId}');
    if (gp.natureId != pp.natureId) diffs.add('natureId: ${gp.natureId}→${pp.natureId}');
    if (gp.posAttrType != pp.posAttrType) diffs.add('posAttr: ${gp.posAttrType}→${pp.posAttrType}');
    if (gp.negAttrType != pp.negAttrType) diffs.add('negAttr: ${gp.negAttrType}→${pp.negAttrType}');
    if (!_listEq(gp.ivAttributes, pp.ivAttributes)) diffs.add('ivs: ${gp.ivAttributes}→${pp.ivAttributes}');
    if (!_listEq(gp.skillIds, pp.skillIds)) diffs.add('skills: ${gp.skillIds}→${pp.skillIds}');
    if (diffs.isNotEmpty) {
      print('Pet${i + 1}: ${diffs.join(', ')}');
    }
  }
}

bool _listEq(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}