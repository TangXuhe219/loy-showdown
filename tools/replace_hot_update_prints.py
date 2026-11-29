"""
P0-7 hot_update_service.dart print 替换脚本
将 26 处 print 替换为结构化日志（_log.warning / _log.info / _log.severe）
"""
from pathlib import Path

FILE = Path(r"D:\VScodeWorkspace\loy_showdown\lib\services\hot_update_service.dart")
content = FILE.read_text(encoding='utf-8')

# (old, new) 替换映射。old 必须精确匹配（含缩进、换行）
REPLACEMENTS = [
    # 1. L878-879: manifest 包含资源但 asset_base_url 为 null
    (
        "      print('[HotUpdateService] 警告：manifest 包含 ${serverAssets.length} 个资源'\n"
        "          '但 asset_base_url 为 null，跳过 asset 下载（不影响 data 增量）');",
        "      _log.warning({\n"
        "        'event': 'manifest_missing_asset_base_url',\n"
        "        'msg': 'manifest 包含资源但 asset_base_url 为 null，跳过 asset 下载（不影响 data 增量）',\n"
        "        'asset_count': serverAssets.length,\n"
        "      });"
    ),
    # 2. L911: 本地 asset 清单损坏
    (
        "          print('[HotUpdateService] 本地 asset 清单损坏，视为全部新增: $e');",
        "          _log.warning({\n"
        "            'event': 'local_asset_manifest_corrupted',\n"
        "            'msg': '本地 asset 清单损坏，视为全部新增',\n"
        "            'error': '$e',\n"
        "          });"
    ),
    # 3. L925-926: 首次 schema 6.0 增量
    (
        "        print('[HotUpdateService] 首次 schema 6.0 增量，无本地 asset 清单，'\n"
        "            '跳过 asset 下载（仅持久化新清单）');",
        "        _log.info({\n"
        "          'event': 'first_schema_6_incremental',\n"
        "          'msg': '首次 schema 6.0 增量，无本地 asset 清单，跳过 asset 下载（仅持久化新清单）',\n"
        "        });"
    ),
    # 4. L1058-1059: asset 下载失败
    (
        "          print('[HotUpdateService] asset 下载失败（跳过）: '\n"
        "              '${assetEntry.path} - $e');",
        "          _log.warning({\n"
        "            'event': 'asset_download_failed',\n"
        "            'msg': 'asset 下载失败（跳过）',\n"
        "            'path': assetEntry.path,\n"
        "            'error': '$e',\n"
        "          });"
    ),
    # 5. L1062-1063: asset 下载完成
    (
        "      print('[HotUpdateService] asset 下载完成: '\n"
        "          '$assetSuccessCount/${assetDiff.toDownload.length} 成功');",
        "      _log.info({\n"
        "        'event': 'asset_download_completed',\n"
        "        'msg': 'asset 下载完成',\n"
        "        'success_count': assetSuccessCount,\n"
        "        'total_count': assetDiff.toDownload.length,\n"
        "      });"
    ),
    # 6. L1133-1134: asset 写入目标目录失败
    (
        "          print('[HotUpdateService] asset 写入目标目录失败（跳过）: '\n"
        "              '${entry.key} - $e');",
        "          _log.warning({\n"
        "            'event': 'asset_write_failed',\n"
        "            'msg': 'asset 写入目标目录失败（跳过）',\n"
        "            'path': entry.key,\n"
        "            'error': '$e',\n"
        "          });"
    ),
    # 7. L1232: health_flag 文件损坏
    (
        "      print('[HotUpdateService] health_flag 文件损坏，无法回滚: $e');",
        "      _log.warning({\n"
        "        'event': 'health_flag_corrupted',\n"
        "        'msg': 'health_flag 文件损坏，无法回滚',\n"
        "        'error': '$e',\n"
        "      });"
    ),
    # 8. L1326: 数据库备份不存在
    (
        "      print('[HotUpdateService] 数据库备份不存在，无法回滚');",
        "      _log.severe({\n"
        "        'event': 'db_backup_not_found',\n"
        "        'msg': '数据库备份不存在，无法回滚',\n"
        "        'backup_path': flag.backupDbPath,\n"
        "      });"
    ),
    # 9. L1356: 资源目录回滚预留
    (
        "      print('[HotUpdateService] 资源目录回滚预留（backupResourceDirPath 非空但未实现）');",
        "      _log.info({\n"
        "        'event': 'resource_dir_rollback_unimplemented',\n"
        "        'msg': '资源目录回滚预留（backupResourceDirPath 非空但未实现）',\n"
        "        'backup_resource_dir': flag.backupResourceDirPath,\n"
        "      });"
    ),
    # 10. L1374-1376: 回滚成功
    (
        "    print('[HotUpdateService] 回滚成功：${flag.oldVersion} → ${flag.newVersion} 已撤销'\n"
        "        '${flag.oldFileManifest.isNotEmpty ? \"（旧清单已随 DB 恢复）\" : \"\"}'\n"
        "        '（同启动回滚次数: ${updatedFlag.rollbackCountInCycle}）');",
        "    _log.info({\n"
        "      'event': 'rollback_succeeded',\n"
        "      'msg': '回滚成功',\n"
        "      'old_version': flag.oldVersion,\n"
        "      'new_version': flag.newVersion,\n"
        "      'has_old_manifest': flag.oldFileManifest.isNotEmpty,\n"
        "      'same_launch_count': updatedFlag.rollbackCountInCycle,\n"
        "    });"
    ),
    # 11. L1394-1395: 防线1 触发
    (
        "      print('[HotUpdateService] 防线1 触发：同启动回滚 ${flag.rollbackCountInCycle} 次'\n"
        "          '（阈值 $_maxSameLaunchRollbacks）');",
        "      _log.warning({\n"
        "        'event': 'defense_line_1_triggered',\n"
        "        'msg': '防线1 触发：同启动回滚次数超阈值',\n"
        "        'rollback_count': flag.rollbackCountInCycle,\n"
        "        'threshold': _maxSameLaunchRollbacks,\n"
        "      });"
    ),
    # 12. L1406-1407: 防线2 触发
    (
        "      print('[HotUpdateService] 防线2 触发：回滚目标 ${flag.oldVersion} 在已知不可用列表中'\n"
        "          '（共 ${knownUnhealthy.length} 个不可用版本）');",
        "      _log.warning({\n"
        "        'event': 'defense_line_2_triggered',\n"
        "        'msg': '防线2 触发：回滚目标在已知不可用列表中',\n"
        "        'old_version': flag.oldVersion,\n"
        "        'unhealthy_count': knownUnhealthy.length,\n"
        "      });"
    ),
    # 13. L1418-1419: 防线3 触发
    (
        "      print('[HotUpdateService] 防线3 触发：24h 内跨启动回滚 ${recentTimestamps.length} 次'\n"
        "          '（阈值 $_maxCrossLaunchRollbacks）');",
        "      _log.warning({\n"
        "        'event': 'defense_line_3_triggered',\n"
        "        'msg': '防线3 触发：24h 内跨启动回滚次数超阈值',\n"
        "        'recent_count': recentTimestamps.length,\n"
        "        'threshold': _maxCrossLaunchRollbacks,\n"
        "      });"
    ),
    # 14. L1447-1448: 标记版本为已知不可用
    (
        "      print('[HotUpdateService] 标记版本 $version 为已知不可用'\n"
        "          '（当前共 ${known.length} 个不可用版本）');",
        "      _log.info({\n"
        "        'event': 'version_marked_unhealthy',\n"
        "        'msg': '标记版本为已知不可用',\n"
        "        'version': version,\n"
        "        'unhealthy_count': known.length,\n"
        "      });"
    ),
    # 15. L1465: 退出安全模式
    (
        "    print('[HotUpdateService] 退出安全模式：清除所有防御状态');",
        "    _log.info({\n"
        "      'event': 'exit_safe_mode',\n"
        "      'msg': '退出安全模式：清除所有防御状态',\n"
        "    });"
    ),
    # 16. L1481: exitSafeMode 读取 health_flag 失败
    (
        "      print('[HotUpdateService] exitSafeMode: 读取 health_flag 失败: $e');",
        "      _log.warning({\n"
        "        'event': 'exit_safe_mode_read_flag_failed',\n"
        "        'msg': 'exitSafeMode: 读取 health_flag 失败',\n"
        "        'error': '$e',\n"
        "      });"
    ),
    # 17. L1496: 安全模式状态已清除
    (
        "    print('[HotUpdateService] 安全模式状态已清除');",
        "    _log.info({\n"
        "      'event': 'safe_mode_state_cleared',\n"
        "      'msg': '安全模式状态已清除',\n"
        "    });"
    ),
    # 18. L1519: confirmHealth health_flag 损坏
    (
        "      print('[HotUpdateService] confirmHealth: health_flag 损坏，直接删除');",
        "      _log.warning({\n"
        "        'event': 'confirm_health_flag_corrupted',\n"
        "        'msg': 'confirmHealth: health_flag 损坏，直接删除',\n"
        "      });"
    ),
    # 19. L1537: 健康确认完成
    (
        "    print('[HotUpdateService] 健康确认完成，已清理 health_flag 和备份');",
        "    _log.info({\n"
        "      'event': 'health_confirmed',\n"
        "      'msg': '健康确认完成，已清理 health_flag 和备份',\n"
        "    });"
    ),
    # 20. L1620-1622: DB 健康检测结果
    (
        "    print('[HotUpdateService] DB 健康检测: ${result.isHealthy ? \"健康\" : \"异常\"}'\n"
        "        '（pet_forms=$petFormCount, skills=$skillCount, '\n"
        "        'orphans=$orphanCount, dangling=$danglingCount）');",
        "    _log.info({\n"
        "      'event': 'db_health_check_result',\n"
        "      'msg': 'DB 健康检测',\n"
        "      'is_healthy': result.isHealthy,\n"
        "      'pet_form_count': petFormCount,\n"
        "      'skill_count': skillCount,\n"
        "      'orphan_count': orphanCount,\n"
        "      'dangling_count': danglingCount,\n"
        "    });"
    ),
    # 21. L1651: 读取防御状态文件失败
    (
        "      print('[HotUpdateService] 读取防御状态文件失败（视为空状态）: $e');",
        "      _log.warning({\n"
        "        'event': 'read_defense_state_failed',\n"
        "        'msg': '读取防御状态文件失败（视为空状态）',\n"
        "        'error': '$e',\n"
        "      });"
    ),
    # 22. L1664: 写入防御状态文件失败
    (
        "      print('[HotUpdateService] 写入防御状态文件失败: $e');",
        "      _log.warning({\n"
        "        'event': 'write_defense_state_failed',\n"
        "        'msg': '写入防御状态文件失败',\n"
        "        'error': '$e',\n"
        "      });"
    ),
    # 23. L1841: 删除文件失败
    (
        "      print('[HotUpdateService] 删除文件失败: ${entity.path} - $e');",
        "      _log.warning({\n"
        "        'event': 'delete_file_failed',\n"
        "        'msg': '删除文件失败',\n"
        "        'path': entity.path,\n"
        "        'error': '$e',\n"
        "      });"
    ),
    # 24. L1963: 读取 asset 清单缓存失败
    (
        "      print('[HotUpdateService] 读取 asset 清单缓存失败，将跳过 asset diff: $e');",
        "      _log.warning({\n"
        "        'event': 'read_asset_manifest_cache_failed',\n"
        "        'msg': '读取 asset 清单缓存失败，将跳过 asset diff',\n"
        "        'error': '$e',\n"
        "      });"
    ),
    # 25. L1984: 写入 asset 清单缓存失败
    (
        "      print('[HotUpdateService] 写入 asset 清单缓存失败（不影响本次更新）: $e');",
        "      _log.warning({\n"
        "        'event': 'write_asset_manifest_cache_failed',\n"
        "        'msg': '写入 asset 清单缓存失败（不影响本次更新）',\n"
        "        'error': '$e',\n"
        "      });"
    ),
]

# 执行替换
success_count = 0
fail_count = 0
for i, (old, new) in enumerate(REPLACEMENTS, 1):
    if old in content:
        content = content.replace(old, new, 1)
        success_count += 1
        print(f"OK #{i}: 替换成功")
    else:
        fail_count += 1
        print(f"FAIL #{i}: 未找到匹配")
        # 打印 old 的前 80 字符便于调试
        print(f"  old 前80字符: {repr(old[:80])}")

# 写回文件
content = content.replace('\r\n', '\n').replace('\r', '\n')
FILE.write_text(content, encoding='utf-8', newline='\n')

print(f"\n总计: {success_count} 成功, {fail_count} 失败")
print(f"剩余 print 数量: {content.count('print(')}")
