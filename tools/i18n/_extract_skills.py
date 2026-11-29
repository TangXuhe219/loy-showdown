#!/usr/bin/env python3
"""Extract all skills data from skills.json to a CSV-like file for translation."""
import json, csv, sys

data = json.load(open(r'd:\VScodeWorkspace\loy_showdown\assets\seed_data\skills.json', 'r', encoding='utf-8'))
skills = data['skills']

with open(r'd:\VScodeWorkspace\loy_showdown\tools\i18n\_skills_raw.csv', 'w', encoding='utf-8', newline='') as f:
    writer = csv.writer(f)
    writer.writerow(['idx', 'id', 'name', 'type', 'category', 'description'])
    for i, s in enumerate(skills):
        desc = s.get('description', '')
        writer.writerow([i, s['id'], s['name'], s['type'], s['category'], desc])

print(f"Exported {len(skills)} skills to _skills_raw.csv")
