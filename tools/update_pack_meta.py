#!/usr/bin/env python3
"""
更新客户端数据库中的数据包元信息（pack_family_id 和 pack_version）。

用于修复旧数据包格式导致的匹配失败问题：
- 旧格式: roco11@roco1.0
- 新格式: com.loyshowdown.roco11@1.0.0

使用方法：
    python tools/update_pack_meta.py [db_path]
    
默认数据库路径: d:/VScodeWorkspace/loy_showdown/.dev_data/loy_showdown.sqlite
"""

import sqlite3
import sys
from pathlib import Path

def update_pack_meta(db_path: str):
    """更新 app_meta 表中的 pack_family_id 和 pack_version"""
    
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()
    
    try:
        # 检查当前值
        print("📋 当前 app_meta 表内容:")
        cursor.execute("SELECT key, value FROM app_meta WHERE key LIKE 'active_pack%' OR key LIKE 'pack_%version'")
        rows = cursor.fetchall()
        for key, value in rows:
            print(f"   {key}: {value}")
        
        # 更新 pack_family_id
        print("\n🔄 更新 pack_family_id...")
        cursor.execute("""
            INSERT OR REPLACE INTO app_meta (key, value) 
            VALUES ('active_pack_family_id', 'com.loyshowdown.roco11')
        """)
        
        # 更新 pack_version
        print("Updating pack_version...")
        cursor.execute("""
            INSERT OR REPLACE INTO app_meta (key, value) 
            VALUES ('active_pack_version', '1.0.0')
        """)
        
        conn.commit()
        
        # 验证更新结果
        print("\nUpdated app_meta table content:")
        cursor.execute("SELECT key, value FROM app_meta WHERE key LIKE 'active_pack%' OR key LIKE 'pack_%version'")
        rows = cursor.fetchall()
        for key, value in rows:
            print(f"   {key}: {value}")
        
        print("\nDone! Please restart the client and try matching again.")
        
    except Exception as e:
        print(f"\nError: {e}")
        conn.rollback()
        sys.exit(1)
    finally:
        conn.close()

if __name__ == "__main__":
    db_path = sys.argv[1] if len(sys.argv) > 1 else "d:/VScodeWorkspace/loy_showdown/.dev_data/loy_showdown.sqlite"
    
    if not Path(db_path).exists():
        print(f"Database file not found: {db_path}")
        sys.exit(1)
    
    print(f"Database path: {db_path}\n")
    update_pack_meta(db_path)
