"""验证 parseSkillNamesFromComment 对用户阵容码的解析结果。

模拟 Dart 的 parseSkillNamesFromComment 逻辑：
1. fullCode.split('\\n') 分割行
2. 对每行用正则 ^#\\s*(?<petName>[^：:]+)[：:].*\\{(?<skills>[^}]*)\\} 匹配
3. 返回 {pet_name: [skill_name1, ...]}
"""
import re

# 用户提供的阵容码（单行版本，# 作为分隔符）
RAW_INPUT = (
    "### 战斗小队"
    "# 魔法：进化之力"
    "## 火巨人：火系血脉、{火云车、焚身}"
    "# 刺电环：电系血脉、{加大功率、引雷、增程电池、先发制人}"
    "# 绒光优优：毒系血脉、{毒孢子、泥浆、天光、放晴}"
    "# 机幕方舟：恶系血脉、{过山车、晒太阳、倾泻、相位移动}"
    "# 千棘盔：水系血脉、{感染病、盐水浴、涌泉、腐化}"
    "# 琉璃水母：地系血脉、{泡沫幻影、疫病吐息、鸩毒}"
    "#B~G6s~~~D~b~BSBP00a21A~a26K~0000000000x8~~~J~c~BU0000bH5-~bH5C~bH50~ayGq~55~~~K~V~BPBTBUbKT4~bAlO~a7r8~a7sQ~6X~~~Q~C~BQBPBTa-JS~ayIs~ayJy~a-I-~0E~~~E~a~BPBTBUbKTu~a5Sq~a5SW~bKVm~ww~~~G~a~BPBTBUa5QU~bKVw~bKVc~00000ZZH~BA~A~A~A~A~A~A~A~A~A~A~A~A~##"
)

# 标准多行版本（游戏内复制的正确格式）
MULTILINE_INPUT = """### 战斗小队
# 魔法：进化之力
#
# 火巨人：火系血脉、{火云车、焚身}
# 刺电环：电系血脉、{加大功率、引雷、增程电池、先发制人}
# 绒光优优：毒系血脉、{毒孢子、泥浆、天光、放晴}
# 机幕方舟：恶系血脉、{过山车、晒太阳、倾泻、相位移动}
# 千棘盔：水系血脉、{感染病、盐水浴、涌泉、腐化}
# 琉璃水母：地系血脉、{泡沫幻影、疫病吐息、鸩毒}
#
B~G6s~~~D~b~BSBP00a21A~a26K~0000000000x8
#想要使用这套阵容，请先复制到剪贴板，然后在游戏中的编队界面进行粘贴。"""

# Dart 正则：^#\s*(?<petName>[^：:]+)[：:].*\{(?<skills>[^}]*)\}
PET_COMMENT_REGEX = re.compile(r'^#\s*(?P<petName>[^：:]+)[：:].*\{(?P<skills>[^}]*)\}')


def parse_skill_names_from_comment(full_code: str) -> dict:
    """模拟 Dart 的 parseSkillNamesFromComment。"""
    result = {}
    for line in full_code.split('\n'):
        match = PET_COMMENT_REGEX.match(line.strip())
        if match is None:
            continue
        pet_name = match.group('petName').strip()
        skills_str = match.group('skills') or ''
        # 兼容全角「、」与半角「,」分隔符
        skills = [s.strip() for s in re.split(r'[、,]', skills_str) if s.strip()]
        result[pet_name] = skills
    return result


print('=' * 60)
print('测试1：用户提供的单行格式（# 作为分隔符）')
print('=' * 60)
result1 = parse_skill_names_from_comment(RAW_INPUT)
print(f'解析结果: {result1}')
print(f'key 列表: {list(result1.keys())}')
print(f'能否查到 "火巨人": {"火巨人" in result1}')

print()
print('=' * 60)
print('测试2：标准多行格式（游戏内复制）')
print('=' * 60)
result2 = parse_skill_names_from_comment(MULTILINE_INPUT)
print(f'解析结果: {result2}')
print(f'key 列表: {list(result2.keys())}')
print(f'能否查到 "火巨人": {"火巨人" in result2}')

print()
print('=' * 60)
print('结论')
print('=' * 60)
if '火巨人' not in result1 and '火巨人' in result2:
    print('✅ 根因确认：单行格式导致 parseSkillNamesFromComment 解析失败！')
    print('   单行格式下，正则把 "## 战斗小队# 魔法" 当作 petName，')
    print('   导致 commentSkillNames 的 key 与本地 DB 的 pet.name="火巨人" 不匹配，')
    print('   兜底逻辑无法找到技能名，最终走"已忽略"分支。')
    print()
    print('   解决方案：')
    print('   1. 用户需确保粘贴的是多行格式（含换行符）的阵容码')
    print('   2. 或增强 parseSkillNamesFromComment 对单行格式的容错')
elif '火巨人' in result1:
    print('❌ 假设不成立：单行格式也能正确解析，问题在其他地方')
else:
    print('⚠️ 两种格式都解析失败，需检查正则逻辑')
