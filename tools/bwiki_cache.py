#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
bwiki_cache.py — Bwiki 数据缓存管理器

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
背景：消除两阶段写入流程中的重复抓取
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
原流程存在 3 次重复抓取 Bwiki 页面的问题：
  1. dry-run 阶段：抓取所有精灵页面（~25 min）
  2. confirm 阶段：重新抓取相同页面（~34 min）
  3. assets 阶段：再次抓取页面提取立绘 URL（~31 min）

缓存架构：dry-run 阶段一次性抓取页面 + 下载资源到缓存目录，
confirm / assets 阶段从本地缓存读取，避免重复网络请求。
预估总耗时从 ~90 min 降至 ~35 min（仅 dry-run 阶段访问网络）。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
缓存策略：固定目录 + 覆盖刷新
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
- dry-run 时创建/覆盖缓存（抓取页面 + 下载资源 + 保存解析后数据）
- --confirm 时从缓存读取解析后数据（秒级加载，避免重复抓取）
- --assets 时从缓存复制资源文件（秒级复制，避免重复下载）
- --no-cache 绕过缓存（直接抓取，兼容旧流程）

缓存失效场景：
- 数据结构变更（CACHE_VERSION 递增时自动失效）
- 核心数据文件缺失（is_valid 检查）
- 手动调用 invalidate() 清空

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
缓存目录结构（tools/cache/bwiki/）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    meta.json                 # 缓存元数据（时间戳/数量/版本）
    pages/                    # 原始页面内容
        filter.html           # 精灵筛选页 HTML（专用，不走 _url_to_page_path）
        pets/                 # 精灵详细页（按「站点段__页名」索引）
            nrc__{pet_name}.html      # 渲染 HTML（站点段区分 nrc / rocom）
            nrc__{pet_name}.raw.txt   # ?action=raw 模板文本
    parsed/                   # 解析后的 JSON 数据
        bwiki_pets.json       # 精灵数据（tuple keys 已序列化为 list）
        bwiki_skills.json     # 技能数据（普通 dict，直接序列化）
        bwiki_pet_skills.json # 精灵-技能关联（tuple keys 已序列化）
    assets/                   # 预下载的资源文件（保持相对路径结构）
        sprites/pets/         # 精灵立绘 + 异色
        icons/skills/         # 技能图标
        icons/type/large/     # 属性图标

依赖: 无（仅使用标准库）
"""

import json
import logging
import os
import shutil
from datetime import datetime
from typing import Optional
from urllib.parse import unquote


# ══════════════════════════════════════════════════════════════
# 常量
# ══════════════════════════════════════════════════════════════

# 缓存根目录：tools/cache/bwiki/
# 与 tools/ 目录同级，便于管理和清理
_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_CACHE_DIR = os.path.join(_SCRIPT_DIR, 'cache', 'bwiki')

# 缓存版本：数据结构变更时递增，旧缓存自动失效
# 版本 1：初始版本，包含 pages/parsed/assets 三部分
# 版本 2（2026-09-13）：nrc 详情页解析扩展 —— 新增多分支进化链
#   （pet_data['evolution_chain']，含入向 evolve_level/evolve_condition）
#   且修正「本页形态」小头像选择器（#rocodex-pEvo .roco-evo-card.is-cur）。
#   parsed 缓存须重解析；pages/ HTML 缓存不受版本门控（仍复用，无网络请求）。
CACHE_VERSION = 2


# ══════════════════════════════════════════════════════════════
# Tuple Key 序列化辅助函数
# ══════════════════════════════════════════════════════════════
# JSON 不支持 tuple 作为 dict key（JSON object key 必须是字符串），
# 需要在序列化前将 tuple-keyed dict 转为 list 格式。
#
# 影响的数据结构：
#   bwiki_pets: {(pokedex_no, pet_name, form_name): pet_data}
#   bwiki_pet_skills: {(pokedex_no, pet_name, form_name): [(skill_name, learn_method, learn_level)]}
#
# bwiki_skills 是普通 dict（key 是 str），无需转换。
# ────────────────────────────────────────────────────────────────

def serialize_tuple_dict(d):
    """将 {tuple_key: value} 序列化为 JSON 兼容格式。

    用于处理 bwiki_pets / bwiki_pet_skills 等 tuple-keyed dict。
    转换为 list of {"key": [...], "value": ...} 结构，
    避免 JSON 自动将 tuple key 转为字符串（导致反序列化困难）。

    Args:
        d: {(k1, k2, ...): value, ...}

    Returns:
        [{"key": [k1, k2, ...], "value": value}, ...]

    注意:
        - form_name 为 None 时,JSON 中为 null,反序列化后仍为 None
        - value 中的 tuple（如 bwiki_pet_skills 的 [(name, method, level)]）
          会被 JSON 自动转为 list,下游解构语法 `for a, b, c in lst` 仍可用
    """
    return [{"key": list(k), "value": v} for k, v in d.items()]


def deserialize_tuple_dict(lst):
    """将 JSON 格式反序列化回 {tuple_key: value}。

    Args:
        lst: [{"key": [k1, k2, ...], "value": value}, ...]

    Returns:
        {(k1, k2, ...): value, ...}

    注意:
        - key list 通过 tuple() 还原为 tuple,保证可作为 dict key
        - value 中的 list of lists 不还原为 tuple（下游解构语法兼容 list）
    """
    return {tuple(item["key"]): item["value"] for item in lst}


# ══════════════════════════════════════════════════════════════
# BwikiCache 类
# ══════════════════════════════════════════════════════════════

class BwikiCache:
    """Bwiki 数据缓存管理器。

    使用方式：
        cache = BwikiCache(logger=logger)

        # dry-run 阶段：fetch_page / download_file 传入 cache 自动缓存
        html = fetch_page(session, url, logger, cache=cache)

        # 保存解析后数据（tuple-keyed dict 需先转换）
        cache.save_parsed('bwiki_pets', serialize_tuple_dict(bwiki_pets))
        cache.save_parsed('bwiki_skills', bwiki_skills)  # 普通 dict 直接保存
        cache.save_meta(pet_count=len(bwiki_pets), skill_count=len(bwiki_skills))

        # confirm 阶段：从缓存加载
        if cache.is_valid():
            bwiki_pets = deserialize_tuple_dict(cache.load_parsed('bwiki_pets'))
            bwiki_skills = cache.load_parsed('bwiki_skills')
        else:
            # 缓存失效,回退到抓取
            ...
    """

    def __init__(self, cache_dir: str = DEFAULT_CACHE_DIR,
                 logger: Optional[logging.Logger] = None):
        """初始化缓存管理器。

        Args:
            cache_dir: 缓存目录路径，默认 tools/cache/bwiki/
            logger: 日志记录器，为 None 时使用名为 'bwiki_cache' 的 logger
        """
        self.cache_dir = os.path.normpath(cache_dir)
        self.pages_dir = os.path.join(self.cache_dir, 'pages', 'pets')
        self.parsed_dir = os.path.join(self.cache_dir, 'parsed')
        self.assets_dir = os.path.join(self.cache_dir, 'assets')
        self.meta_path = os.path.join(self.cache_dir, 'meta.json')
        self.logger = logger or logging.getLogger('bwiki_cache')
        # 网络使用跟踪标志：fetch_page/download_file 发起网络请求时置 True
        # 调用方（如 download_pet_sprites）通过此标志判断是否需要反爬延迟：
        #   - 标志为 False 表示本次操作完全走缓存，无需延迟
        #   - 标志为 True 表示发起了网络请求，需要反爬延迟
        # 调用方在每轮处理前应调用 reset_network_tracker() 重置
        self.network_used = False

    def reset_network_tracker(self):
        """重置 network_used 标志。

        在每条记录处理前调用，处理完成后通过 was_network_used() 检测，
        决定是否跳过反爬延迟（缓存命中时无需延迟）。
        """
        self.network_used = False

    def was_network_used(self) -> bool:
        """检测自上次 reset 后是否发起了网络请求。"""
        return self.network_used

    # ── 缓存生命周期 ──

    def ensure_dirs(self):
        """创建缓存目录结构（如不存在）。

        在 put_page / put_raw / save_parsed / put_asset 等写入操作前调用，
        确保目标目录存在。
        """
        for d in [self.cache_dir, self.pages_dir, self.parsed_dir, self.assets_dir]:
            os.makedirs(d, exist_ok=True)

    def is_valid(self) -> bool:
        """检查缓存是否有效。

        有效条件：
        1. meta.json 存在且可读
        2. 缓存版本与当前 CACHE_VERSION 一致
        3. 核心数据文件存在（bwiki_pets.json + bwiki_skills.json）

        Returns:
            True=缓存可用，False=缓存失效需重新抓取
        """
        if not os.path.exists(self.meta_path):
            return False
        try:
            with open(self.meta_path, 'r', encoding='utf-8') as f:
                meta = json.load(f)
            if meta.get('version') != CACHE_VERSION:
                self.logger.warning(
                    f'缓存版本不匹配({meta.get("version")} != {CACHE_VERSION}),缓存失效'
                )
                return False
            # 检查核心数据文件
            for name in ['bwiki_pets', 'bwiki_skills']:
                if not os.path.exists(os.path.join(self.parsed_dir, f'{name}.json')):
                    self.logger.warning(f'缓存数据文件缺失: {name}.json')
                    return False
            return True
        except (json.JSONDecodeError, OSError) as e:
            self.logger.warning(f'读取缓存元数据失败: {e}')
            return False

    def invalidate(self):
        """清空缓存目录（删除整个 cache/bwiki/）。

        用于缓存损坏或用户主动清除时。
        """
        if os.path.exists(self.cache_dir):
            shutil.rmtree(self.cache_dir)
            self.logger.info(f'已清空缓存目录: {self.cache_dir}')

    # ── 页面缓存 ──

    @staticmethod
    def _sanitize(name: str) -> str:
        """移除文件系统非法字符。"""
        return ''.join(c for c in name if c not in r'<>:"/\|?*')

    def _url_to_page_path(self, url: str, suffix: str = '.html') -> str:
        """将 URL 转为缓存文件路径。

        策略：以「站点段 + 页名」作为缓存键（`{site}__{basename}{suffix}`），
        其中站点段 = URL 路径的倒数第二段（如 nrc / rocom）。

        ★ 为什么必须带站点段（不能只取最后一段）：
            nrc 与 rocom 站存在**同名但内容不同**的页面（如
            「棋契陛下（白棋棋齐垒分支）」）。若只按页名做键，先抓取的站点会
            占位，后续另一站点的同页名 URL 会命中该文件而**不联网、不覆盖**，
            导致权威页被永久遮蔽（evo 链解析为空）。故键必须含站点段以区分。

        示例：
            'https://wiki.biligame.com/nrc/%E8%BF%AA%E8%8E%AB'
            → pages/pets/nrc__迪莫.html

            'https://wiki.biligame.com/nrc/%E8%BF%AA%E8%8E%AB?action=raw'
            → pages/pets/nrc__迪莫.raw.txt

        无站点段（非 wiki 页 URL）时退化为仅页名，保持兼容。
        """
        # 去除查询参数（如 ?action=raw）
        clean_url = url.split('?')[0]
        segments = clean_url.rstrip('/').split('/')
        # 页名 = 最后一段（URL 编码状态 → 解码为中文）
        basename = self._sanitize(unquote(segments[-1]))
        # 站点段 = 倒数第二段（host 之后的第一级路径，如 nrc / rocom）
        site = self._sanitize(unquote(segments[-2])) if len(segments) >= 2 else ''
        # 站点段含 '.' 视为域名（说明 URL 无路径层级），不作为站点前缀
        prefix = f'{site}__' if site and '.' not in site else ''
        return os.path.join(self.pages_dir, prefix + basename + suffix)

    def get_page(self, url: str) -> Optional[str]:
        """从缓存读取页面 HTML。

        Args:
            url: 页面 URL（含或不含查询参数均可，内部会去除参数）

        Returns:
            HTML 文本，未命中返回 None
        """
        path = self._url_to_page_path(url, '.html')
        if os.path.exists(path):
            try:
                with open(path, 'r', encoding='utf-8') as f:
                    return f.read()
            except OSError as e:
                self.logger.warning(f'读取缓存页面失败: {path} - {e}')
                return None
        return None

    def put_page(self, url: str, content: str):
        """写入页面 HTML 到缓存。

        Args:
            url: 页面 URL
            content: HTML 文本
        """
        self.ensure_dirs()
        path = self._url_to_page_path(url, '.html')
        try:
            with open(path, 'w', encoding='utf-8') as f:
                f.write(content)
        except OSError as e:
            self.logger.warning(f'写入缓存页面失败: {path} - {e}')

    def get_raw(self, url: str) -> Optional[str]:
        """从缓存读取 ?action=raw 模板文本。

        Args:
            url: URL（含或不含 ?action=raw 均可，内部会去除参数取文件名）

        Returns:
            模板文本，未命中返回 None
        """
        path = self._url_to_page_path(url, '.raw.txt')
        if os.path.exists(path):
            try:
                with open(path, 'r', encoding='utf-8') as f:
                    return f.read()
            except OSError as e:
                self.logger.warning(f'读取缓存 raw 失败: {path} - {e}')
                return None
        return None

    def put_raw(self, url: str, content: str):
        """写入 ?action=raw 模板文本到缓存。

        Args:
            url: URL（含或不含 ?action=raw 均可）
            content: 模板文本
        """
        self.ensure_dirs()
        path = self._url_to_page_path(url, '.raw.txt')
        try:
            with open(path, 'w', encoding='utf-8') as f:
                f.write(content)
        except OSError as e:
            self.logger.warning(f'写入缓存 raw 失败: {path} - {e}')

    # ── 解析后数据缓存 ──

    def save_parsed(self, name: str, data):
        """保存解析后数据为 JSON。

        对于 tuple-keyed dict（bwiki_pets / bwiki_pet_skills），
        调用方需先使用 serialize_tuple_dict() 转换为 JSON 兼容格式。
        普通 dict（bwiki_skills）可直接保存。

        Args:
            name: 数据名称（如 'bwiki_pets', 'bwiki_skills', 'bwiki_pet_skills'）
            data: JSON 可序列化的数据
        """
        self.ensure_dirs()
        path = os.path.join(self.parsed_dir, f'{name}.json')
        try:
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            self.logger.debug(f'已保存缓存: {name}.json')
        except (OSError, TypeError) as e:
            self.logger.warning(f'保存缓存失败: {name}.json - {e}')

    def load_parsed(self, name: str, default=None):
        """加载解析后数据。

        对于 tuple-keyed dict，调用方需使用 deserialize_tuple_dict() 还原。
        普通 dict 可直接使用返回值。

        Args:
            name: 数据名称
            default: 文件不存在或解析失败时返回的默认值

        Returns:
            反序列化后的数据，或 default
        """
        path = os.path.join(self.parsed_dir, f'{name}.json')
        if not os.path.exists(path):
            return default
        try:
            with open(path, 'r', encoding='utf-8') as f:
                return json.load(f)
        except (OSError, json.JSONDecodeError) as e:
            self.logger.warning(f'加载缓存失败: {name}.json - {e}')
            return default

    # ── 资源文件缓存 ──

    def _asset_cache_path(self, rel_path: str) -> str:
        """将相对路径转为缓存绝对路径。

        rel_path 可能使用正斜杠（来自 DB 的 sprite_local_path 等字段），
        需要转为系统路径分隔符后拼接。

        Args:
            rel_path: 相对于 assets/ 的路径（如 'sprites/pets/迪莫.png'）

        Returns:
            缓存文件绝对路径
        """
        # 统一路径分隔符（正斜杠 → 系统分隔符）
        rel_path = rel_path.replace('/', os.sep)
        return os.path.join(self.assets_dir, rel_path)

    def has_asset(self, rel_path: str) -> bool:
        """检查资源是否已缓存。

        Args:
            rel_path: 相对于 assets/ 的路径

        Returns:
            True=缓存存在且大小>0，False=未缓存或大小为0
        """
        cache_path = self._asset_cache_path(rel_path)
        return os.path.exists(cache_path) and os.path.getsize(cache_path) > 0

    def put_asset(self, rel_path: str, src_path: str):
        """复制资源文件到缓存。

        用于下载完成后将文件复制到缓存，供后续 --assets 阶段使用。

        Args:
            rel_path: 相对于 assets/ 的路径
            src_path: 源文件路径（通常是最终目标路径 assets/...）
        """
        if not os.path.exists(src_path):
            return
        cache_path = self._asset_cache_path(rel_path)
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        try:
            shutil.copy2(src_path, cache_path)
        except OSError as e:
            self.logger.warning(f'写入资源缓存失败: {rel_path} - {e}')

    def put_asset_bytes(self, rel_path: str, content: bytes):
        """从字节内容写入资源缓存。

        用于下载后直接写入缓存，避免先写目标再复制的双重 IO。
        当前 download_file 采用"先写目标再复制到缓存"的简单策略，
        此方法保留供未来优化使用。

        Args:
            rel_path: 相对于 assets/ 的路径
            content: 文件字节内容
        """
        cache_path = self._asset_cache_path(rel_path)
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        try:
            with open(cache_path, 'wb') as f:
                f.write(content)
        except OSError as e:
            self.logger.warning(f'写入资源缓存失败: {rel_path} - {e}')

    def copy_asset_to(self, rel_path: str, dest: str) -> bool:
        """从缓存复制资源到目标位置。

        用于 --assets 阶段，从缓存复制到最终的 assets/ 目录。

        Args:
            rel_path: 相对于 assets/ 的路径
            dest: 最终目标路径（如 assets/sprites/pets/迪莫.png）

        Returns:
            True=复制成功，False=缓存不存在或复制失败
        """
        cache_path = self._asset_cache_path(rel_path)
        if not (os.path.exists(cache_path) and os.path.getsize(cache_path) > 0):
            return False
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        try:
            shutil.copy2(cache_path, dest)
            return True
        except OSError as e:
            self.logger.warning(f'从缓存复制资源失败: {rel_path} -> {dest} - {e}')
            return False

    def get_asset_path(self, rel_path: str) -> Optional[str]:
        """获取资源缓存路径。

        用于调用方直接读取缓存文件（如需要校验内容或做特殊处理）。

        Args:
            rel_path: 相对于 assets/ 的路径

        Returns:
            缓存文件绝对路径，未缓存返回 None
        """
        cache_path = self._asset_cache_path(rel_path)
        if os.path.exists(cache_path) and os.path.getsize(cache_path) > 0:
            return cache_path
        return None

    # ── 元数据 ──

    def save_meta(self, **kwargs):
        """保存缓存元数据。

        常用字段：
        - created_at: 创建时间（自动生成）
        - version: 缓存版本（自动生成）
        - pet_count: 精灵数量
        - skill_count: 技能数量
        - asset_count: 资源数量
        - pokedex_filter: 过滤范围（None 表示全量）

        自定义字段可通过 kwargs 传入。
        """
        self.ensure_dirs()
        meta = {
            'created_at': datetime.now().isoformat(timespec='seconds'),
            'version': CACHE_VERSION,
            **kwargs,
        }
        try:
            with open(self.meta_path, 'w', encoding='utf-8') as f:
                json.dump(meta, f, ensure_ascii=False, indent=2)
        except OSError as e:
            self.logger.warning(f'保存元数据失败: {e}')

    def load_meta(self) -> dict:
        """加载缓存元数据。

        Returns:
            元数据 dict，文件不存在或解析失败时返回空 dict
        """
        if not os.path.exists(self.meta_path):
            return {}
        try:
            with open(self.meta_path, 'r', encoding='utf-8') as f:
                return json.load(f)
        except (OSError, json.JSONDecodeError):
            return {}
