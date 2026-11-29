@echo off
rem ADR-093 scheduled freshness pipeline entry (2026-10-28).
rem Keep this file ASCII-only: cmd.exe parses batch files in the system
rem codepage (GBK on zh-CN Windows); UTF-8 Chinese comments get mojibake'd.
rem Fetcher exit codes: 0=updated (do targeted checkpoint) / 3=unchanged skip / 1=error.
rem Targeted add only (snapshot + mapping report), never `git add -A`
rem (parallel sessions keep WIP in this worktree).
cd /d D:\VScodeWorkspace\loy_showdown
python tools\fetch_bwiki_training_reference.py --if-changed >> tools\bwiki_update.log 2>&1
if errorlevel 3 exit /b 0
if errorlevel 1 exit /b %errorlevel%
git add assets/seed_data/training_reference.json docs/data/bwiki_training_reference_mapping.json >> tools\bwiki_update.log 2>&1
git commit -m "chore(ADR-093): BWIKI training reference scheduled snapshot update" >> tools\bwiki_update.log 2>&1
exit /b %errorlevel%
