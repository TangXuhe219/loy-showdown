#!/usr/bin/env python3
"""公开面材料闸（防漏总闸：未分类 = 不放行）。

为什么存在（2026-11-30 事故链）：识别标定真值（tools/calib_frames）随基线进入公开仓历史，
`.json`/`.tar` 形态绕过禁入扩展名名单；扫面又发现 recognition_eval 人工标注、游戏数值表
CSV、队伍数据池等同类存量。病根 = 导出**默认放行**（CODE_DIRS 全量减去已知坏名单）+ 新材料
进库时没有任何分类仪式。本闸把「默认放行」反转成「默认拒绝」：**导出根下 core/、tools/ 的
每个二级目录必须登记分类，未登记 = 不放行**。

单一真相源 = 本文件的注册表（L2_REGISTRY / STRIP_OK / PUBLIC_KEEP / SEMANTIC / 豁免表）。
四处消费同一份代码（公开仓经同步字节级获得本文件）：
  - 入库闸（run_gates `public_material_gate`）：`--staged <files...>`
  - 出口闸（tools/opensource/sync_public.py）：classify()==strip 即不出；
    逐文件 `check_export_path()` 过形态/语义闸
  - 尽头闸（公开仓 CI）与月度巡检（leak_audit）：`--check [--tree DIR]`

判定口径：
  1. 命中 STRIP_OK（私有专用面）→ 私有可存、公开树**出现即违规**；
     PUBLIC_KEEP 例外（公开仓专属占位件，如 placeholder_skill_names.json）；
  2. core/、tools/ 的二级目录必须在 L2_REGISTRY 登记 export/strip；未登记 = 违规
     （新目录逼你当场表态 L1 还是受限）；
  3. 登记 export 的还要过形态闸：归档永不导出、二进制须豁免、数据类超 256KB 须豁免；
  4. 语义名闸：数据类文件命中材料语义名（calib/shot/corpus/…）须豁免。

用法：
    python -I tools/opensource/public_tree_gate.py --staged
    python -I tools/opensource/public_tree_gate.py --check [--tree DIR]

退出码：0 通过 / 1 违规 / 2 用法错误。
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from fnmatch import fnmatch
from pathlib import Path

TAG = "[material-gate]"
ROOT = Path(__file__).resolve().parents[2]

# ── 形态口径 ────────────────────────────────────────────────────────────────
ARCHIVE_EXTS = {".tar", ".tgz", ".gz", ".zip", ".7z", ".bz2", ".xz", ".rar"}
DATA_EXTS = {
    ".json", ".jsonl", ".ndjson", ".txt", ".csv", ".bin", ".dat", ".npz",
    ".pkl", ".pt", ".onnx", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".mp4",
    ".wav", ".sqlite", ".db",
}
MAX_BYTES = 256 * 1024

# ── 语义名闸（数据类文件命中须豁免；代码后缀不受限，防 *_dump.rs 误伤）────────
SEMANTIC_RE = (
    r"(^|[^a-z])(calib|calibration|shot|screenshot|corpus|ground[_-]?truth"
    r"|labeled|training|weights|pcap|recog_verify)([^a-z]|$)"
)
SEMANTIC_ALLOW = {
    # 公开代码 include_str! 编译依赖（core/ffi、protocol-wire identity_verdict）：
    # 角标 ROI 属标定参数而非标定真值样本，登记豁免后放行。
    "tools/badge_calibration/badge_roi.json",
    # ADR-466 S3 批2 意图层骨架域校准报告（合成域统计数字 + 复跑命令）：
    # 是「校准报告」不是标定真值/训练语料，同名 .md 一并入库（ADR-466 D6-补③ E-1 重标定交付物）。
    "docs/ml/intent_calibration_gamescript_s3_20261212.json",
    # ADR-534（2026-12-25）：培养参考使用率契约（第三方聚合使用率快照，非训练语料/
    # 标定真值；`training_reference` 文件名被语义名正则误伤）及其换源转换报告。
    "assets/seed_data/training_reference.json",
    "docs/data/candymo_training_reference_conversion.json",
}

# ── 二进制/体积豁免（编译必需或公开内容资产，逐个登记）──────────────────────
BINARY_ALLOW = {
    "desktop/src-tauri/icons/icon.icns",
    "desktop/src-tauri/icons/icon.ico",
    "desktop/src-tauri/icons/icon.png",
    # 编译必需资产（PRUNE 口径：字体/图标/jar 不随删除传播清退）
    "android/app/libs/PaddlePredictor.jar",
    "android/app/src/main/res/font/hud_tangyuan.ttf",
    "android/core/ui/src/main/res/font/noto_sans_sc.otf",
    # 公开内容资产（OFL 字体）与已登记测试样本（见 check_test_fixtures 清单）
    "assets/fonts/猫啃网糖圆体(测试版)0.11.ttf",
    "fonts/NotoSansSC-Regular.otf",
    # 网页版捐赠页收款码（2026-12-26）：**仅私有仓入库需要**（生产 web 由私有仓构建）。
    # 公开仓不带这两张图——支付类资产进公开树 = 换图 PR 风险（diff 只有字节数），
    # 公开树由 check_tree 的 deny_extensions + PUBLIC_BINARY_ALLOW 拒收（见那两处注）。
    # 原 docs/assets/donation/{alipay.jpg,donation-qr.png,wechat-pay.png} 三条豁免
    # 已随之移除：仓库里从未落地这些图，文档也不再引用。
    "desktop/web/packages/web-app/public/assets/images/support/alipay_qr.jpg",
    "desktop/web/packages/web-app/public/assets/images/support/wechat_pay_qr.jpg",
    "core/battle-ai/tests/fixtures/hp_330_330.raw",
    "core/battle-ai/tests/fixtures/synthetic_330330.raw",
    # b_panel_v2_sample 交互样品图标（ADR-436）：web-app public/assets 同字节副本
    # （公开包既有资产，非新增游戏素材；样品背景 jpg 为游戏画面，不入库——.gitignore）
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_bianzhishou.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_dici.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_dizhen.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_guanghezuoyong.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_liliangzengxiao.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_mingshaxianjing.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_nijiangkaijia.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_shenglongpaoxiao.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_tanlan.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_xianfazhiren.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_youxiaoyufang.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/JN_yuanlichongji_ground.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_caidiesha.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_daermaodou.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_dianqie.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_dimo.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_huajianchentieshou.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_huoshen.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_jushizhenyan.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_luoyin.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_minggulong.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_papasika.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_shuiling.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_xingyunlvzhe.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_yaoyaoxiaozi.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_yejiangbuding.webp",
    "docs/reviews/assets/b_panel_v2_sample/assets/headicon_zhenyexunlin.webp",
    # 1.112.0.174 新精灵/形态公开内容资产（2026-12-11 入库，与既有 6800+ 同类
    # public/assets 图鉴资产同口径：立绘/头像/缩略图/特性图标，非受限材料）
    "desktop/web/packages/web-app/public/assets/sprites/pets/JL_lianyibaifalulu.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/JL_diandian_paomodeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/JL_poeryou_paomodeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/JL_fenglingsha_chonglangdeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/JL_landiesha_chonglangdeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/JL_caidiesha_chonglangdeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/thumb/JL_lianyibaifalulu.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/thumb/JL_diandian_paomodeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/thumb/JL_poeryou_paomodeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/thumb/JL_fenglingsha_chonglangdeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/thumb/JL_landiesha_chonglangdeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/sprites/pets/thumb/JL_caidiesha_chonglangdeyangzi.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3831.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3907.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3908.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3909.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3910.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3911.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3831.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3907.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3908.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3909.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3910.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3911.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/traits/trait_jiushengyuan.webp",
    # 2026-12-14 出包批：conf 头像批量重生成（tools/rebuild_conf_head_icons.py，同 conf
    # 换源图重渲），与既有图鉴头像同类公开内容资产；原文件入库早于本闸（2026-11-30），
    # 首次触碰补登记。
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3308.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3431.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3432.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3433.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3458.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3459.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3460.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3461.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3463.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3465.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3478.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3479.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3582.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3583.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3584.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3585.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3663.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3664.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3759.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3760.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_3761.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_4064.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_4078.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head/headicon_conf_5055.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3431.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3432.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3433.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3458.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3459.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3460.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3461.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3463.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3465.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3478.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3479.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3582.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3583.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3584.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3585.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3663.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3664.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3759.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3760.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_3761.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_4064.webp",
    "desktop/web/packages/web-app/public/assets/images/icons/pets/head_big/headicon_256_conf_5055.webp",
    # ADR-493（2026-12-16）：Windows 桌面候选车前端口径 smoke 截图（docs/verify/evidence 内部台账，永不导出）
    "docs/verify/evidence/ADR-493/detail.png",
    "docs/verify/evidence/ADR-493/settings.png",
    "docs/verify/evidence/ADR-493/share_modal.png",
    "docs/verify/evidence/ADR-493/adr493_detail.png",
    "docs/verify/evidence/ADR-493/adr493_settings.png",
    "docs/verify/evidence/ADR-493/adr493_share_modal.png",
    "docs/verify/evidence/ADR-493/adr493_review.png",
    "docs/verify/evidence/ADR-493/adr493_ask_modal.png",
    # ADR-463 S3（2026-12-11）：本地联调截图（docs/verify/evidence 内部台账，永不导出；
    # 与既有 ADR-368/383 等 41 张已跟踪证据同口径，新增需逐个登记）。
    "docs/verify/evidence/ADR-463-s3/pet-tags.png",
    "docs/verify/evidence/ADR-463-s3/pet-quote-card.png",
    "docs/verify/evidence/ADR-463-s3/pet-comments-page.png",
    "docs/verify/evidence/ADR-463-s3/trait-popup-quote.png",
    # ADR-523（2026-12-23）：反馈可读性与官方消息直达 UI 预览实拍（内部台账，永不导出）。
    "docs/verify/evidence/ADR-523/preview_after.png",
    # ADR-587（2026-12-29）：盒子页中继卡 UI 预览截图（内部台账，永不导出；同 ADR-493 口径）。
    "docs/verify/evidence/ADR-587/preview-box-ui-relay-card.png",
}
SIZE_ALLOW = {
    "android/app/libs/PaddlePredictor.jar",
    "android/app/src/main/res/font/hud_tangyuan.ttf",
    "android/core/ui/src/main/res/font/noto_sans_sc.otf",
    "assets/fonts/猫啃网糖圆体(测试版)0.11.ttf",
    "fonts/NotoSansSC-Regular.otf",
    "desktop/src-tauri/icons/icon.icns",
    # 语言包与代码内嵌数据（编译依赖 include_str!）
    "desktop/web/packages/web-app/src/i18n/locales/en-US.json",
    "desktop/web/packages/web-app/src/i18n/locales/zh-CN.json",
    "core/battle-ai/src/data/usage_priors.json",
    "core/battle-ai/src/data/wiki_build_priors.json",  # 公开仓既有豁免（Table2 批 2026-12-27 对齐两侧口径：私有表此前漏登，PR 合并回灌即同步）
    "core/lineup-analysis/data/bloodline_moves.json",
    # ADR-224 P2（2026-10-29）：状态编码器位级黄金基线（合成种子对局，f64::to_bits 逐位，
    # 兼作口径守门；非真实对局数据）——Table2 对齐批触碰后随批公开化（2026-12-27）。
    "core/battle-core/tests/golden/state_encoder_v8_golden.json",
    # 待裁决（游戏数据派生但工具输入，见交付说明裁决清单）
    "tools/lineup_stress/cloud_sync_pool.json",
    # 图鉴技能表（存量，游戏数据派生；引擎/工具输入，公开包既有文件）——PF-008 改两行时
    # 被本闸拦下，按闸提示登记；assets/seed_data 其余超限存量文件未动，触碰时再逐个登记
    "assets/seed_data/skills.json",
    # ADR-441/A（2026-12-01）：图鉴主表同源存量（学习面唯一化后触碰；7.06MB→5.21MB），
    # 与 skills.json 同类：游戏数据派生的运行时图鉴，公开包既有文件。
    "assets/seed_data/pets.json",
    # ADR-462/D7（2026-12-10）：评分产物同源存量（pet_rating_gen 重算触碰；skill_scores
    # 补 formula_version/formula_meta）。与 skills.json/pets.json 同类：游戏数据派生的
    # 生成产物，data-pipeline 单源产出，公开包既有文件。
    "assets/seed_data/skill_scores.json",
    "assets/seed_data/pet_dimension_scores.json",
    "assets/seed_data/evaluation_engine_ranking.json",
    # ADR-534（2026-12-25）：培养参考使用率契约（2.4MB，四端消费的运行时参考数据）+
    # AI 使用率先验表（~0.9MB）+ 完整使用率先验包 prior_bundle/v2（~0.8MB）+ 上游平行
    # 快照（4.9MB，换源溯源留痕）。与 skills/pets 同类：游戏数据派生的运行时参考/先验，
    # 公开包既有文件（candymo_pet_stat 存量为既有跟踪）。
    "assets/seed_data/training_reference.json",
    "assets/seed_data/usage_priors.json",
    "assets/seed_data/prior_bundle.json",
    "assets/seed_data/candymo_pet_stat.json",
    # ADR-463 S3：特性浮窗截图 341KB（内部台账，永不导出；见 BINARY_ALLOW 同路径注）。
    "docs/verify/evidence/ADR-463-s3/trait-popup-quote.png",
    # ADR-498 D1（2026-12-17）：hp 回跳回放回归 fixture（panel_replay 局 2 账本 ticks 切片，
    # 前 18 tick，约 530KB；真实账本 ticks 无法压到 256KB 内；仅测试输入，非产品资源）。
    "desktop/web/packages/desktop-app/tests/fixtures/hpFlipReplay/ledger_1797453246781_228720_2.jsonl",
}

# ── 公开仓专属占位件（strip 命中也放行；PUBLIC_ONLY_KEEP 同源）──────────────
PUBLIC_KEEP = {
    "core/protocol-wire/tests/fixtures/placeholder_skill_names.json",
}

# ── 公开树禁入扩展名的例外（只减不增）──────────────────────────────────────
# 为什么单独收一份（2026-12-26 支付收款码事件）：public_manifest.yaml 的
# deny.deny_extensions 早就声明「位图 / 字体 / 数据库等任一命中即整体失败」，但它的
# 公开侧执行件 scripts/check_public_tree.sh 从未落地（ADR-248 §5 P1），公开 CI 只跑
# 本闸的 check_tree —— 而 check_tree 对二进制只认 BINARY_ALLOW。于是「把收款码登记进
# BINARY_ALLOW」就足以让换图 PR 全绿：diff 只显示 `Bin 158625 → 160000 bytes`，
# 评审看不见内容，CI 也不报。支付类资产被替换 = 资金风险，故公开树收口到本表。
# 口径：BINARY_ALLOW = 「私有仓可入库」（私有专属 webp/png/截图都登记在那里）；
#       PUBLIC_BINARY_ALLOW = 「公开树允许出现」（仅编译必需字体，只减不增）。
PUBLIC_BINARY_ALLOW = {
    "android/app/src/main/res/font/hud_tangyuan.ttf",
    "android/core/ui/src/main/res/font/noto_sans_sc.otf",
    "fonts/NotoSansSC-Regular.otf",
}


def public_deny_extensions() -> frozenset[str]:
    """公开仓禁入扩展名 —— 唯一真相源 = public_manifest.yaml 的 deny.deny_extensions。

    manifest 早有这条规则但没有执行者，这里按文本机械解析（不引 YAML 依赖）让 CI
    真正吃到它，避免第二份手抄清单（L1-016）。解析失败即抛错：闸自己坏了必须红，
    不能静默放行（fail-closed）。
    """
    manifest = Path(__file__).resolve().parent / "public_manifest.yaml"
    text = manifest.read_text(encoding="utf-8")
    m = re.search(r"deny_extensions:\s*\[([^\]]*)\]", text, re.S)
    if not m:
        raise RuntimeError(f"{TAG} public_manifest.yaml 缺 deny_extensions 块（fail-closed）")
    exts = {t.strip().lower() for t in m.group(1).replace("\n", " ").split(",") if t.strip()}
    if not exts:
        raise RuntimeError(f"{TAG} deny_extensions 解析为空（fail-closed）")
    return frozenset(exts)

# ── 内容禁入（与 public_manifest deny.content_patterns 同源镜像）─────────────
# 携带正则的两个文件（本文件与 sync_public.py）扫自身时跳过——它们的职责就是内嵌这些正则。
CONTENT_SCAN_SKIP = {
    "tools/opensource/public_tree_gate.py",
    "tools/opensource/sync_public.py",
    "tools/opensource/public_manifest.yaml",  # 职责即内嵌禁词正则（与 sync SKIP_SCRUB 同源）
    "tools/opensource/public_tree_content_baseline.txt",  # 存量登记本体
}
# 内部验证台账（docs/verify/**）**永不进公开树**（sync_public 不导出该目录），
# 其内容天然含协议号（V 条目判据写 0x1xxx）且 queue.json 随时间增长——
# 2026-12-11 显式豁免内容/体积闸，避免「账本越写越红」逼人绕过闸。
# 仅豁免该目录，公开面（core/tools/android/desktop/docs 其余）判定强度不变。
# 2026-12-12 同型追加：docs/evals/ai-bench/（RM-AI-007 对手池基准工件）——池配置
# 与基线报告的语料溯源注天然引用协议帧号（0x1316 等），基线随刷新累积，
# 属内部评估台账同款形态；豁免范围仍限该子目录。
_INTERNAL_LEDGER_PREFIXES = (
    "docs/verify/generated/",
    # 用户纠正记录（F14 内部台账）：永不进公开树（sync_public 不导出 docs/），
    # 其中会原样引用用户原话与历史事故措辞（含外部源/采集类词），
    # 2026-12-12 显式豁免内容扫描，避免「改一条纠正记录就被禁词闸拦」。
    "docs/corrections/",
    "docs/evals/ai-bench/",
)
_INTERNAL_LEDGER_FILES = {
    "docs/verify/plan.yaml",
    # ADR-463 S3（2026-12-11）：判读账本 append-only，条目判据自然引用协议帧号，
    # 与 plan.yaml 同属内部台账（docs/verify/** 永不进公开树，见上注）。
    "docs/verify/results.jsonl",
}


def _is_internal_ledger(rel: str) -> bool:
    rel = _norm(rel)
    if rel in _INTERNAL_LEDGER_FILES:
        return True
    return any(rel.startswith(prefix) for prefix in _INTERNAL_LEDGER_PREFIXES)


# 禁词字面量一律拆成相邻字符串拼接：sync_public.py 的 SCRUB 会按字面改写被导出
# 文件，若此处写整词，公开副本的正则会被脱敏成占位词（external-source 等），
# 反过来把「洗词标记」当禁词误报（2026-12-01 实事故：23 项全为占位词）。
# 拆开后文件字节不出现整词，脱敏不再改写本闸，检测能力不变。
_BANNED_TERMS = (
    "candy" "mo",
    "roco-" "stable",
    "pak" "info",
    "head_" "masked",
    "evaluation_" "results",
    "nrc_" "pak",
    "key_" "material",
    "key" "Material",
)
CONTENT_BAN = [
    (re.compile(r"0x1[0-9a-fA-F]{3}"), "协议型号字面量"),
    (re.compile(r"(?i)" + "|".join(_BANNED_TERMS)), "禁词"),
    (re.compile(r"(?i)BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|LOY_SSH_PASSWORD|LOY_ADMIN_TOKEN"), "凭据"),
]
SECRET_FILENAMES = re.compile(
    r"(^|/)(\.env|\.env\.local|id_rsa|id_ed25519|temp_deploy_key)$|\.(pem|key|p12|pfx)$"
)
REQUIRED_FILES = (
    "LICENSE", "NOTICE", "README.md", "CONTRIBUTING.md",
    "CODE_OF_CONDUCT.md", "SECURITY.md", "ROADMAP.md", "package.json",
)

# ── 内容存量基线（只减不增，L1-019 显式登记）──────────────────────────────────
# 2026-12-01 首批登记 ≈300 项：①消费侧代码/注释里的协议号（0x132c 等；BSL 源码可见
# 口径下待用户裁决是否收紧）②受保护的真实 crypto/be21（T3 协议 stub 未落地，见
# opensource 决策待办）③evaluation_results 一族措辞 ④脚本里的环境变量名引用
# （LOY_SSH_PASSWORD 读取名，非内嵌密钥）。**新增命中不进基线即红**；基线条目
# 清零后请从文件删除，禁止反向添加。
BASELINE_PATH = Path(__file__).resolve().parent / "public_tree_content_baseline.txt"


def content_baseline() -> set[str]:
    if not BASELINE_PATH.is_file():
        return set()
    return {
        line.strip()
        for line in BASELINE_PATH.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    }


def check_content(rel: str, data: bytes) -> list[str]:
    """内容禁入：协议字面量/禁词/凭据（文本面扫描；二进制另归形态闸）。"""
    if rel in CONTENT_SCAN_SKIP or _is_internal_ledger(rel):
        return []
    if SECRET_FILENAMES.search(rel):
        return [f"凭据文件名：{rel}"]
    if b"\x00" in data[:4096]:
        return []  # 二进制：形态闸管
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return []
    bad = []
    for pat, what in CONTENT_BAN:
        if pat.search(text):
            bad.append(f"{what}：{rel}")
    return bad

# ── 私有专用面（私有可存；公开树出现即违规）─────────────────────────────────
# 路径规则：以 / 结尾=目录前缀；以 _ 结尾=前缀族；以 * 开头=后缀；其余=精确/带边界。
# 与 sync_public.py 的剥离清单同源对齐（那里管「不出去」，这里管「出去了就是漏」）。
STRIP_OK = [
    # 既有受限面（协议/服务端/数据链/标定）
    "core/battle-server/",
    "core/data-pipeline/",
    "core/protocol-wire/src/bin/",
    "core/protocol-wire/tests/",
    # L3 种子数据库（2026-12-03 DBT-DATA-086）：私有数据源，公开面永不导出。
    # 此前未登记 ⇒ 触碰这两个二进制时入库闸按「export+二进制」误拦（assets 不在
    # sync_public CODE_DIRS，本就不会导出）。登记 strip 后语义正确：私有可存、公开树出现即违规。
    "assets/seed_data/seed.db",
    "assets/seed_data/seed_rust.db",
    "*/tests/fixtures/",
    "*/tests/golden/",
    "tools/protocol/",
    "tools/report",
    "tools/reports/",
    "tools/ml/models/",
    "tools/calib_frames/",
    # 采集器文件名本身带外部源标识（ADR-248 L3）：私有运维保留，公开面不导出
    "*/fetch_*_pet_stat.py",
    "*/import_*_pak_assets.py",
    # 服务端映射/私有数据运维工具（与 sync_public STRIP_GLOBS 同源，2026-12-03）
    "tools/export_server_",
    "tools/fix_skill_id_space.py",
    "deploy/",
    "admin_web/",
    # scratch 约定：下划线目录/文件不导出
    "tools/_",
    "*/_*.txt",
    # 识别标定/训练/数据集派生（2026-12-01 审计裁决）
    "tools/recognition_eval/labels/",
    "tools/recognition_eval/out/",
    "tools/csv_export/",
    "tools/data/head_icon_by_conf.json",
    "tools/data/head_map_corrections.json",
    "tools/dataset.csv",
    "tools/lineup_stress/cloud_sync_pool.json",
    "tools/lineup_stress/calibration_cases_v1.json",
    "tools/lineup_stress/calibration_report.json",
    "tools/qiyu/shell_calibration.json",
    # 转储/输出物（不导出）
    "tools/consistency/_",
    "tools/consistency/reports/",
    "tools/capture_stress/out_",
    "tools/diff_history/",
    "tools/docs_gen/_",
    "tools/ui_compare/p1geo_settings.txt",
    "core/data/m2c/server.err",
    # 真机识别标定样本（androidTest 基准素材；shot.png 早已剥，json 元数据同批）
    "*/bench_samples/",
    "*.err",
    # 训练权重/模型/流量采集（后缀族）
    "*.pt", "*.onnx", "*.onnx.data", "*.pkl", "*.npz", "*.safetensors",
    "*.gguf", "*.pcap",
    # 调试/构建转储（与 sync_public 剥离清单对齐）
    "*/build_output*.txt", "*/compile_log.txt", "*/install_log.txt",
    "*logcat*.txt", "*/loglen.txt", "*/apk_check.txt", "*/cpu2.txt",
    "*/test_all_result.txt", "*/test_debug.txt", "*/test_result.txt",
    "*/test_full.txt", "*/test_pb.txt", "*/check_p*.txt",
    "*/android_build_err.txt", "*_raw.txt",
]

# ── 二级目录注册表（core/、tools/ 必须逐目录登记；未登记 = 不放行）──────────
# kind: export = 可导出（仍过形态/语义闸）；strip = 私有专用。
L2_REGISTRY: dict[str, str] = {
    # core/
    "core/.cargo": "export",
    "core/ai-trust": "export",
    "core/android-capture": "export",
    "core/battle-ai": "export",
    "core/battle-core": "export",
    "core/battle-protocol": "export",
    "core/battle-record": "export",
    "core/battle-server": "strip",
    "core/boundary-common": "export",
    "core/capture-agent": "export",
    "core/content-render": "export",
    "core/damage-core": "export",
    "core/data": "export",
    "core/data-pipeline": "strip",
    "core/ffi": "export",
    "core/lineup-analysis": "export",
    "core/lineup-code": "export",
    "core/protocol-wire": "export",
    "core/self-play": "export",
    "core/team-advisor": "export",
    "core/voice-terms": "export",
    "core/wasm": "export",
    # tools/
    "tools/ai_eval": "export",
    "tools/archive": "export",
    "tools/asset_pack": "export",
    "tools/asr": "export",
    "tools/audit": "export",
    "tools/badge_calibration": "export",
    "tools/box": "export",
    "tools/capture_stress": "export",
    "tools/collab": "export",
    "tools/consistency": "export",
    "tools/csv_export": "export",
    "tools/data": "export",
    "tools/debug": "export",
    "tools/dev": "export",
    "tools/diff_history": "strip",
    "tools/docs_gen": "export",
    "tools/errors": "export",
    "tools/evaluator": "export",
    "tools/export": "export",
    "tools/font_compare": "export",
    "tools/formula_oracle": "export",
    "tools/gallery": "export",
    "tools/gamescript": "export",
    "tools/guards": "export",
    "tools/hooks": "export",
    "tools/hud": "export",
    "tools/i18n": "export",
    "tools/kb": "export",
    "tools/lineup": "export",
    "tools/lineup_stress": "export",
    "tools/llm_harness": "export",
    "tools/mcp": "export",
    "tools/ml": "export",
    "tools/net_diag": "export",
    "tools/ocr": "export",
    "tools/opensource": "export",
    "tools/playbook": "export",
    "tools/probe": "export",
    "tools/proofs": "export",
    "tools/protocol": "strip",
    "tools/protocol_verify": "export",
    "tools/qiyu": "export",
    "tools/recognition_eval": "export",
    "tools/recognition_train": "export",
    "tools/region_layout": "export",
    "tools/release": "export",
    "tools/report": "strip",
    "tools/reports": "strip",
    "tools/roadmap": "export",
    "tools/seed": "strip",
    "tools/spectate": "export",
    "tools/support": "export",
    "tools/test_support": "export",
    "tools/tests": "export",
    "tools/truth": "export",
    "tools/ui_compare": "export",
    "tools/verify": "export",
    "tools/vision": "export",
    "tools/vision_dataset": "export",
    "tools/visual_event_chain_pc": "export",
    "tools/walkthrough": "export",
    "tools/window_capture": "export",
}

# 其余导出根：纯代码树，二级目录按 export 放行（形态/语义闸仍生效）。
WILDCARD_ROOTS = {"android", "desktop", "packages", "scripts"}
EXPORT_ROOTS = {"android", "desktop", "core", "packages", "tools", "scripts"}


def _norm(p: str) -> str:
    p = p.replace("\\", "/")
    while p.startswith("./"):
        p = p[2:]
    return p


def _hit_strip(path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    for pat in STRIP_OK:
        if pat.startswith("*"):
            # 后缀/通配族（*logcat*.txt 这类内嵌星号走 fnmatch，不能字面 endswith）
            if fnmatch(path, pat) or fnmatch(name, pat):
                return True
        elif pat.endswith("/"):
            if path.startswith(pat) or f"/{pat}" in f"/{path}":
                return True
        elif pat.endswith("_"):
            # 前缀族（如 tools/_ = 全部下划线 scratch）
            if path.startswith(pat) or f"/{pat}" in f"/{path}":
                return True
        else:
            if path == pat or path.startswith(pat + ".") or path.startswith(pat + "/"):
                return True
    return False


def classify(path: str) -> str:
    """返回 strip / export / unclassified。"""
    path = _norm(path)
    if path in PUBLIC_KEEP:
        return "export"
    if _hit_strip(path):
        return "strip"
    parts = path.split("/")
    if parts[0] not in EXPORT_ROOTS:
        # 导出根之外 = 公开侧内容（LICENSE/.github/docs 等）：不归注册表管，
        # 仍受形态/语义闸兜底。
        return "export"
    if len(parts) == 1:
        return "export"  # ROOT_FILES
    key = f"{parts[0]}/{parts[1]}"
    is_dir_nested = len(parts) >= 3 or "." not in parts[1]
    if parts[0] in ("core", "tools") and is_dir_nested:
        return L2_REGISTRY.get(key, "unclassified")
    return "export"


def check_export_path(path: str, size: int, is_binary: bool) -> list[str]:
    """出口闸：一条路径能否进入公开树。返回违规说明（空 = 放行）。"""
    path = _norm(path)
    bad: list[str] = []
    cls = classify(path)
    if cls == "strip":
        bad.append(f"strip 类材料不得导出：{path}")
        return bad
    if cls == "unclassified":
        bad.append(
            f"未分类路径：{path}（core/tools 二级目录须在 public_tree_gate.py L2_REGISTRY 登记）"
        )
        return bad
    ext = Path(path).suffix.lower()
    if ext in ARCHIVE_EXTS:
        bad.append(f"归档永不导出（内容扫描盲区）：{path}")
    if is_binary and path not in BINARY_ALLOW:
        bad.append(f"二进制未豁免：{path}（登记 BINARY_ALLOW 或移出导出面）")
    # 体积闸只管数据/资产类：代码大文件（生成绑定、大 ViewModel）是常态，
    # 素材混入的担心集中在数据/二进制面。
    if (ext in DATA_EXTS or is_binary) and not _is_internal_ledger(path):
        if size > MAX_BYTES and path not in SIZE_ALLOW:
            bad.append(f"超 {MAX_BYTES // 1024}KB 未豁免：{path}（登记 SIZE_ALLOW 或拆分）")
    if ext in DATA_EXTS and path not in SEMANTIC_ALLOW:
        if re.search(SEMANTIC_RE, path.lower()):
            bad.append(f"材料语义名未豁免：{path}（登记 SEMANTIC_ALLOW 或移出导出面）")
    return bad


def check_tree(root: Path) -> list[str]:
    """尽头闸/巡检：公开树里不该有的东西。"""
    bad: list[str] = []
    baseline = content_baseline()
    deny_exts = public_deny_extensions()
    for f in sorted(root.rglob("*")):
        if not f.is_file():
            continue
        rel = f.relative_to(root).as_posix()
        if rel.startswith(".git/") or "/.git/" in rel:
            continue
        if rel.startswith("node_modules/") or "/node_modules/" in rel:
            continue
        if _hit_strip(rel) and rel not in PUBLIC_KEEP:
            bad.append(f"{TAG} FAIL strip 类材料出现在公开树：{rel}")
            continue
        # 公开仓禁入扩展名（manifest deny.deny_extensions）：例外只认 PUBLIC_BINARY_ALLOW。
        # BINARY_ALLOW 管不到这里——它是「私有仓可入库」，公开树另收一份只减不增的例外表
        # （2026-12-26 支付收款码换图风险，见 PUBLIC_BINARY_ALLOW 注）。
        ext = f.suffix.lower()
        if ext in deny_exts and rel not in PUBLIC_BINARY_ALLOW:
            bad.append(
                f"{TAG} FAIL 公开仓禁入扩展名 {ext}：{rel}"
                f"（唯一真相源 public_manifest deny.deny_extensions；"
                f"确属公开内容资产才登记 PUBLIC_BINARY_ALLOW）"
            )
            continue
        try:
            data = f.read_bytes()
        except OSError:
            continue
        bad.extend(
            f"{TAG} FAIL {m}"
            for m in check_export_path(rel, len(data), b"\x00" in data[:4096])
        )
        for m in check_content(rel, data):
            # 内容存量走基线（只减不增）：登记过的只告警，新增命中即红
            if rel in baseline:
                print(f"{TAG} WARN 存量基线：{m}")
            else:
                bad.append(f"{TAG} FAIL {m}")
    for req in REQUIRED_FILES:
        if not (root / req).is_file():
            bad.append(f"{TAG} FAIL 缺必备文件：{req}")
    return bad


def staged_files() -> list[str]:
    """暂存索引里的新增/修改文件（删除项不查——已离场）。"""
    out = subprocess.run(
        ["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR"],
        capture_output=True, text=True, cwd=ROOT, check=False,
    )
    return [line for line in out.stdout.splitlines() if line.strip()]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--staged", action="store_true", help="入库闸：自查 git 暂存区")
    ap.add_argument("--check", action="store_true", help="全树体检（CI / 巡检）")
    ap.add_argument("--tree", default=".", help="体检树根（默认当前目录）")
    args = ap.parse_args()

    if args.staged:
        files = staged_files()
        bad = []
        for rel in files:
            rel = _norm(rel)
            if classify(rel) == "strip":
                continue  # 私有专用面：允许进库，出口/尽头闸负责拦
            p = ROOT / rel
            size = p.stat().st_size if p.is_file() else 0
            is_binary = False
            data = b""
            if p.is_file():
                data = p.read_bytes()
                is_binary = b"\x00" in data[:4096]
            bad.extend(
                f"{TAG} FAIL {m}" for m in check_export_path(rel, size, is_binary)
            )
            if data:
                baseline = content_baseline()
                for m in check_content(rel, data):
                    if rel in baseline:
                        print(f"{TAG} WARN 存量基线：{m}")
                    else:
                        bad.append(f"{TAG} FAIL {m}")
        for line in bad:
            print(line)
        if bad:
            print(
                f"{TAG} FAIL 共 {len(bad)} 项（未分类的新目录请到 public_tree_gate.py L2_REGISTRY 登记）"
            )
            return 1
        print(f"{TAG} OK 入库 {len(files)} 个文件已分类且形态合规")
        return 0

    if args.check:
        bad = check_tree(Path(args.tree).resolve())
        for line in bad:
            print(line)
        if bad:
            print(f"{TAG} FAIL 共 {len(bad)} 项")
            return 1
        print(f"{TAG} OK 公开树无未分类路径/越界材料")
        return 0

    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
