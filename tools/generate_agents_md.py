#!/usr/bin/env python3
"""从 .trae/rules/ 生成 loy_showdown/AGENTS.md 与按需技能（单一真相源方案）。

背景：AGENTS.md 与 .trae/rules 曾靠手工双向同步，已实际失手（概览规则分叉、
战斗域口径只存在于 AGENTS.md）。本生成器确立单向数据流：

    .trae/rules/*.md（唯一手写源） --> tools/generate_agents_md.py
        --> AGENTS.md                    （常驻规则，生成产物，禁止手改）
        --> .agents/skills/<name>/SKILL.md（按需规则，生成产物，禁止手改）

2026-09-30 新增按需拆分：支持 AGENTS.md 的 Agent（如 DeepSeek Harness）对注入
指令有 64KB（maxBytes=65536）字节预算，全量拼装（约 110KB）会被从宽泛到具体
依次省略/截断，尾部规则实际丢失。因此：

  - 场景型 / 大体量规则（codereview、ui、server-ops、三域口径固化、概览更新）
    拆分为按需技能：常驻目录只保留触发描述，正文由 skill 按需加载；
  - 其余规则（整体规范、agent 原则、KB 治理、git 规则等）保持常驻 AGENTS.md；
  - AGENTS.md 末尾生成「按需规则索引」，为不支持技能的 Agent（ZCode 等）
    指向仓库内技能副本 .agents/skills/<name>/SKILL.md（随仓分发、路径可解析），
    跨 Agent 行为不回退。
    2026-12-14 修正（ADR-480）：旧索引写 `.trae/rules/xxx.md` 相对路径，但手写源实际在
    仓库外工作区级 `../.trae/rules/`，Agent 在仓库内按图索骥解析落空——索引改指仓库内副本，
    并注明手写源真实位置。

转换规则：
  1. RULES 按固定顺序拼装为 AGENTS.md 常驻段（顺序即阅读顺序，禁止随意调整）；
  2. SKILLS 逐条生成技能：frontmatter 的 description 优先取源文件 frontmatter，
     源文件没有 description 时用表内兜底描述；正文 = 源文件剥离 frontmatter 后原样保留；
  3. 每个常驻段 = `## 规则：{规则名}` + 源文件正文（剥离 YAML frontmatter，其余原样保留，
     含源文件首个 `# 主标题` 行）；头部说明由本脚本生成（含生成日期）。

用法：
  python tools/generate_agents_md.py          # 生成/覆盖 AGENTS.md 与技能
  python tools/generate_agents_md.py --check  # 校验产物是否过期（过期退出码 1，不写盘）

✅ 符合 L1-016（隔离变化点：规则正文只在 .trae/rules 一处维护）
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_RULES_DIR = REPO_ROOT.parent / ".trae" / "rules"
AGENTS_MD = REPO_ROOT / "AGENTS.md"
SKILLS_DIR = REPO_ROOT / ".agents" / "skills"

# 常驻规则：(源文件名, AGENTS.md 中的规则名)。顺序 = AGENTS.md 段落顺序，禁止调整需同步评审。
RULES: list[tuple[str, str]] = [
    ("整体.md", "整体"),
    # 2026-11-10：交付流程（统一构建 / 车·站验证 / 路线图回写）——用户要求「每轮对话
    # 都处理该更新的」，必须在常驻段且**前置**（AGENTS.md 有 53KB 截断风险，放末尾会被切掉）。
    ("交付流程与验证队列.md", "交付流程与验证队列"),
    ("agent-principles.md", "agent-principles"),
    ("知识库治理.md", "知识库治理（KB Governance）"),
    ("git-safety.md", "git-safety"),
    ("提示：当涉及到新的实现时提醒我细化，确认逻辑，注释要写清楚当前实际实现效果等.md", "新实现提醒"),
    ("用户偏好固化.md", "用户偏好固化"),
]

# 按需规则（生成为技能）：(源文件名, 技能名, 索引标题, 兜底描述)。
# 顺序 = AGENTS.md「按需规则索引」与生成输出的顺序。技能名用 loy- 前缀避免与
# 通用技能（code-review / ui / review-agent 等）重名冲突。
SKILLS: list[tuple[str, str, str, str | None]] = [
    (
        "识别域用户口径固化.md",
        "loy-recognition-rules",
        "识别域用户口径固化",
        None,  # 源文件 frontmatter 自带 description
    ),
    (
        "阵容域用户口径固化.md",
        "loy-lineup-rules",
        "阵容域用户口径固化",
        None,
    ),
    (
        "战斗域用户口径固化.md",
        "loy-battle-rules",
        "战斗域用户口径固化",
        None,
    ),
    (
        "自动根据项目的进度更新项目概览文件.md",
        "loy-update-overview",
        "自动根据项目进度更新项目概览",
        None,
    ),
    (
        "codereview.md",
        "loy-codereview",
        "codereview",
        "Loy Showdown 代码审查规则（v2 · 多平台架构）。在审查代码、执行 code review、"
        "提交前自检、评审 diff 时加载。",
    ),
    (
        "ui.md",
        "loy-ui",
        "ui",
        "Loy Showdown UI 设计规范（多平台：Flutter / Android Compose / Web React / "
        "Windows Tauri / 鸿蒙 ArkTS），设计令牌 packages/design-tokens/tokens.json 为单一真相源。"
        "在修改界面、样式、主题、动效时加载。",
    ),
    (
        "server-ops.md",
        "loy-server-ops",
        "server-ops",
        "Loy Showdown 服务器运维规则（生产服务器 + 极空间 Z4 NAS + Tailscale 虚拟局域网）。"
        "在部署、运维、备份、排查线上问题时加载。",
    ),
    (
        # 2026-11-25：规划-执行分工（强模型规划 / deepseek-flash 执行 / 跨厂商复核）。
        # 场景型：分派子代理、并行执行、批量修复时加载；子代理定义在 .zcode/agents/。
        "子代理分派协议.md",
        "loy-delegate",
        "子代理分派协议",
        None,  # 源文件 frontmatter 自带 description
    ),
]

_FRONTMATTER = re.compile(r"\A---\s*\n(.*?)\n---\s*\n?", re.DOTALL)
_DESCRIPTION = re.compile(r"^description:\s*(.+)$", re.MULTILINE)


def _split_frontmatter(text: str) -> tuple[str, str]:
    """返回 (frontmatter 正文, 去掉 frontmatter 的正文)。无 frontmatter 时 frontmatter 为空。"""
    m = _FRONTMATTER.match(text)
    if not m:
        return "", text
    return m.group(1), text[m.end():]


def _strip_frontmatter(text: str) -> str:
    return _split_frontmatter(text)[1].strip("\n")


def _skill_description(frontmatter: str, body: str, fallback: str | None) -> str:
    """技能 description：优先源文件 frontmatter，其次兜底描述。两者都缺则报错（fail loud）。"""
    m = _DESCRIPTION.search(frontmatter)
    if m:
        return m.group(1).strip()
    if fallback:
        return fallback
    name = body.splitlines()[0] if body.splitlines() else "?"
    raise ValueError(f"规则源文件缺少 description 且未提供兜底描述: {name}")


def _yaml_description(value: str) -> str:
    """description 用 JSON 字符串字面量输出（YAML 1.2 兼容），免疫冒号/引号问题。"""
    return json.dumps(value, ensure_ascii=False)


def build_agents_md(rules_dir: Path, generated_on: str | None = None) -> str:
    today = generated_on or _dt.date.today().isoformat()
    parts: list[str] = [
        f"# 项目规则（由 .trae/rules 生成，勿手改）\n\n"
        f"> 本文件由 `tools/generate_agents_md.py` 从工作区级 Trae 规则目录 `../.trae/rules/`"
        f"（仓库外手写源）生成（最近生成：{today}），供 DeepSeek Harness / ZCode 等支持 AGENTS.md 的 Agent 加载。\n"
        f"> **修改规则请落在 `../.trae/rules/` 源文件（仓库外），然后重新生成本文件**；"
        f"直接手改会在下次生成时被覆盖。\n"
        f"> 场景型/大体量规则已拆分为按需技能（受 64KB 指令预算约束），"
        f"见文末「按需规则索引」。\n"
    ]
    for filename, rule_name in RULES:
        path = rules_dir / filename
        if not path.is_file():
            raise FileNotFoundError(f"规则源文件缺失: {path}")
        body = _strip_frontmatter(path.read_text(encoding="utf-8"))
        parts.append(f"## 规则：{rule_name}\n\n{body}\n")

    index: list[str] = [
        "## 按需规则索引（场景型 / 大体量规则，正文不在本文件）\n\n",
        "> 以下规则按场景加载：**DeepSeek Harness** 用同名 skill（描述即触发条件）；\n",
        "> **其他 Agent（ZCode / Claude 等）** 按「源文件」列路径读取**仓库内技能副本**正文（随仓分发，路径可解析）。\n",
        "> 手写源在工作区级 `../.trae/rules/`（仓库外）；改规则 → 改源文件 → 重跑生成器，禁止手改副本。\n\n",
        "| 规则 | 触发场景 / 说明 | 源文件（仓库内副本） | DSH 技能名 |\n",
        "|---|---|---|---|\n",
    ]
    for filename, skill_name, label, fallback in SKILLS:
        path = rules_dir / filename
        if not path.is_file():
            raise FileNotFoundError(f"规则源文件缺失: {path}")
        frontmatter, body = _split_frontmatter(path.read_text(encoding="utf-8"))
        desc = _skill_description(frontmatter, body, fallback)
        # 索引列只留「何时用」的触发句；指针尾（规则卡/完整记录路径）在技能正文里
        # 不重复（AGENTS.md 体积预算，2026-12-14 ADR-480 瘦身）。
        desc_index = re.split(r"；(?:规则卡注册表|完整记录)", desc)[0]
        desc_index = desc_index.replace("，必须先遵循本规则", "").replace("，必须先遵循本协议", "")
        # 首句是「XX域（…）用户口径固化。」类身份句时砍掉（标签列已有名字），只留触发句；
        # 以「当/在」开头的描述本身就是触发句，保留。
        first_sentence = re.match(r"^[^。]*。", desc_index)
        if first_sentence and not desc_index.startswith(("当", "在")):
            rest = desc_index[first_sentence.end():]
            if rest.strip():
                desc_index = rest
        if desc_index != desc:
            desc_index += "…"
        desc_index = desc_index.replace("\n", " ").replace("|", "\\|")
        index.append(f"| {label} | {desc_index} | `.agents/skills/{skill_name}/SKILL.md` | `{skill_name}` |\n")
    parts.append("".join(index))
    return "\n".join(parts)


def build_skill(filename: str, skill_name: str, fallback: str | None, rules_dir: Path) -> str:
    path = rules_dir / filename
    if not path.is_file():
        raise FileNotFoundError(f"规则源文件缺失: {path}")
    frontmatter, body = _split_frontmatter(path.read_text(encoding="utf-8"))
    desc = _skill_description(frontmatter, body, fallback)
    return (
        "---\n"
        f"name: {skill_name}\n"
        f"description: {_yaml_description(desc)}\n"
        "---\n\n"
        f"{_strip_frontmatter(body)}\n"
    )


def _normalize(text: str) -> str:
    """归一化换行，避免 CRLF/LF 造成假差异。"""
    return text.replace("\r\n", "\n").strip() + "\n"


def _collect_expected(rules_dir: Path, generated_on: str | None = None) -> tuple[str, dict[str, str]]:
    agents = build_agents_md(rules_dir, generated_on)
    skills = {
        skill_name: build_skill(filename, skill_name, fallback, rules_dir)
        for filename, skill_name, _label, fallback in SKILLS
    }
    return agents, skills


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="仅校验产物是否与 .trae/rules 一致")
    parser.add_argument("--rules-dir", type=Path, default=DEFAULT_RULES_DIR, help=".trae/rules 目录")
    args = parser.parse_args()

    expected_agents, expected_skills = _collect_expected(args.rules_dir)

    stale: list[str] = []
    current = AGENTS_MD.read_text(encoding="utf-8") if AGENTS_MD.is_file() else ""
    if _normalize(expected_agents) != _normalize(current):
        stale.append(f"AGENTS_MD ({len(expected_agents.encode('utf-8'))} B 生成结果)")
    for skill_name, expected in expected_skills.items():
        skill_path = SKILLS_DIR / skill_name / "SKILL.md"
        cur = skill_path.read_text(encoding="utf-8") if skill_path.is_file() else ""
        if _normalize(expected) != _normalize(cur):
            stale.append(f"skill:{skill_name}")

    if not stale:
        print(
            f"[OK] AGENTS.md 与技能均与 .trae/rules 一致"
            f"（{len(RULES)} 个常驻规则段 + {len(SKILLS)} 个按需技能）"
        )
        return 0

    if args.check:
        for item in stale:
            print(f"[STALE] {item}")
        print("[STALE] 请运行: python tools/generate_agents_md.py")
        return 1

    AGENTS_MD.parent.mkdir(parents=True, exist_ok=True)
    AGENTS_MD.write_text(expected_agents, encoding="utf-8", newline="\n")
    for skill_name, content in expected_skills.items():
        skill_dir = SKILLS_DIR / skill_name
        skill_dir.mkdir(parents=True, exist_ok=True)
        (skill_dir / "SKILL.md").write_text(content, encoding="utf-8", newline="\n")
    print(
        f"[DONE] 已重建 {AGENTS_MD.name}"
        f"（{len(expected_agents.encode('utf-8'))} B，{len(RULES)} 个常驻规则段）"
        f" + {len(expected_skills)} 个技能 -> {SKILLS_DIR.relative_to(REPO_ROOT)}"
    )
    budget = 65536 - 10240 - 2048  # DSH 指令预算 - 同级 CLAUDE.md - 全局/杂项
    if len(expected_agents.encode("utf-8")) > budget:
        print(f"[WARN] AGENTS_MD 超过安全预算（{budget} B），链路可能被截断")
    return 0


if __name__ == "__main__":
    sys.exit(main())
