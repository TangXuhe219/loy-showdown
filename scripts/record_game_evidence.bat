@echo off
rem -- Evidence recorder for region calibration (30fps, high quality for dense text panels) --
rem Double-click to start. Click THIS window and press Q to stop.
rem Output: %TEMP%\loy_evidence_<timestamp>.mp4 (whole desktop, mouse cursor drawn)
rem NOTE: keep this file ASCII-only. cmd.exe parses .bat in GBK codepage;
rem       non-ASCII comments break parsing (mojibake incident, 2026-10-04).
setlocal enabledelayedexpansion
set TS=%date:~0,4%%date:~5,2%%date:~8,2%_%time:~0,2%%time:~3,2%%time:~6,2%
set TS=%TS: =0%
set OUT=%TEMP%\loy_evidence_%TS%.mp4
echo Recording to: %OUT%
echo.
echo Recording started (whole desktop). Go do the moves in the game.
echo When done: click THIS black window, then press Q to stop.
ffmpeg -f gdigrab -framerate 30 -draw_mouse 1 -i desktop -c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p -movflags +faststart "%OUT%"
if exist "%OUT%" (
  echo.
  echo Saved: %OUT%
) else (
  echo FAILED: no output file. Is ffmpeg on PATH?
)
pause
