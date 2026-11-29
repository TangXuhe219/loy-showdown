#!/usr/bin/env python3
"""
将 Android strings.xml 转换为 i18next JSON 格式。
用法：python convert_strings_to_json.py <input_xml> <output_json>
"""
import xml.etree.ElementTree as ET
import json
import sys
import re

def parse_strings_xml(filepath):
    """解析 strings.xml，返回 {name: value} 字典"""
    tree = ET.parse(filepath)
    root = tree.getroot()
    result = {}
    for string_elem in root.findall('string'):
        name = string_elem.get('name')
        # 处理内嵌 HTML 标签（如 <b>、<br/>）
        value = ET.tostring(string_elem, encoding='unicode', method='xml')
        # 去掉外层 <string> 标签
        value = re.sub(r'^<string[^>]*>', '', value)
        value = re.sub(r'</string>$', '', value)
        # 处理 &amp; 等 XML 转义
        value = value.replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>')
        # 处理 \n 换行
        value = value.replace('\\n', '\n')
        if name:
            result[name] = value.strip()
    return result

def nested_to_flat(data):
    """将扁平字典保持原样（i18next 支持扁平 key）"""
    return data

if __name__ == '__main__':
    if len(sys.argv) != 3:
        print(f"Usage: {sys.argv[0]} <input_xml> <output_json>")
        sys.exit(1)
    
    input_file = sys.argv[1]
    output_file = sys.argv[2]
    
    data = parse_strings_xml(input_file)
    with open(output_file, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    
    print(f"Converted {len(data)} strings from {input_file} to {output_file}")
