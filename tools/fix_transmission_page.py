#!/usr/bin/env python3
"""Fix transmission_page.dart: add "传动" filter tab + _getFilteredSkills case 4."""
import re

path = r'D:\VScodeWorkspace\loy_showdown\lib\pages\transmission_page.dart'

with open(path, 'r', encoding='utf-8') as f:
    content = f.read()

# === Change 1: Add "传动" to filter list ===
old_filters = """    final filters = hasPool
        ? ['全部', '基础', '技能石', '血脉']
        : ['全部'];"""

new_filters = """    final filters = hasPool
        ? ['全部', '基础', '技能石', '血脉', '传动']
        : ['全部', '传动'];"""

assert old_filters in content, 'Filter bar pattern not found!'
content = content.replace(old_filters, new_filters, 1)

# === Change 2: Update _skillFilterIndex comment ===
content = content.replace(
    "/// 技能筛选标签索引（0=全部, 1=基础, 2=技能石, 3=血脉）。",
    "/// 技能筛选标签索引（0=全部, 1=基础, 2=技能石, 3=血脉, 4=传动）。",
    1,
)

# === Change 3: Update _getFilteredSkills ===
old_get = """  List<Skill> _getFilteredSkills(SkillPool? pool, List<Skill> allSkills) {
    if (pool == null || pool.allSkillsWithMethod.isEmpty) {
      return allSkills;
    }

    final skillsWithMethod = pool.allSkillsWithMethod;
    switch (_skillFilterIndex) {
      case 1: // 基础
        return skillsWithMethod
            .where((s) => s.methods.contains(SkillLearnMethod.base))
            .map((s) => s.skill)
            .toList();
      case 2: // 技能石
        return skillsWithMethod
            .where((s) => s.methods.contains(SkillLearnMethod.stone))
            .map((s) => s.skill)
            .toList();
      case 3: // 血脉
        return skillsWithMethod
            .where((s) => s.methods.contains(SkillLearnMethod.bloodline))
            .map((s) => s.skill)
            .toList();
      default: // 全部
        return skillsWithMethod.map((s) => s.skill).toList();
    }
  }"""

new_get = """  List<Skill> _getFilteredSkills(SkillPool? pool, List<Skill> allSkills) {
    // 传动筛选：无论是否有技能池，都从 allSkills 中筛选传动技能
    if (_skillFilterIndex == 4) {
      return allSkills.where((s) => s.transmission > 0).toList();
    }

    if (pool == null || pool.allSkillsWithMethod.isEmpty) {
      return allSkills;
    }

    final skillsWithMethod = pool.allSkillsWithMethod;
    switch (_skillFilterIndex) {
      case 1: // 基础
        return skillsWithMethod
            .where((s) => s.methods.contains(SkillLearnMethod.base))
            .map((s) => s.skill)
            .toList();
      case 2: // 技能石
        return skillsWithMethod
            .where((s) => s.methods.contains(SkillLearnMethod.stone))
            .map((s) => s.skill)
            .toList();
      case 3: // 血脉
        return skillsWithMethod
            .where((s) => s.methods.contains(SkillLearnMethod.bloodline))
            .map((s) => s.skill)
            .toList();
      default: // 全部
        return skillsWithMethod.map((s) => s.skill).toList();
    }
  }"""

assert old_get in content, '_getFilteredSkills pattern not found!'
content = content.replace(old_get, new_get, 1)

with open(path, 'w', encoding='utf-8') as f:
    f.write(content)

print('SUCCESS: 传动 filter added to transmission_page.dart')