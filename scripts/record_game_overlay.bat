@echo off
rem -- Overlay verification recorder (game + overlay in one track) --
rem Double-click to start. Press Q in THIS window to stop.
rem Output: %TEMP%\loy_rec_<timestamp>.mp4 (15fps, debug quality)
rem NOTE: keep this file ASCII-only. cmd.exe parses .bat in GBK codepage;
rem       non-ASCII comments break parsing (mojibake incident, 2026-10-04).
setlocal enabledelayedexpansion
set TS=%date:~0,4%%date:~5,2%%date:~8,2%_%time:~0,2%%time:~3,2%%time:~6,2%
set TS=%TS: =0%
set OUT=%TEMP%\loy_rec_%TS%.mp4
echo Recording to: %OUT%
echo Press Q in this window to stop...
ffmpeg -f gdigrab -framerate 15 -draw_mouse 1 -i desktop -c:v libx264 -preset veryfast -crf 28 -pix_fmt yuv420p -movflags +faststart "%OUT%"
if exist "%OUT%" (
  echo Saved: %OUT%
) else (
  echo FAILED: no output file. Is ffmpeg on PATH?
)
pause
