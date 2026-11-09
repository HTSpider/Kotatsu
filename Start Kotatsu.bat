@echo off
rem Opens Kotatsu. (VS Code sets ELECTRON_RUN_AS_NODE, which would stop the window opening, so it's cleared here.)
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if exist "app\Kotatsu.exe" (
  start "" "app\Kotatsu.exe"
) else (
  start "" "node_modules\electron\dist\electron.exe" .
)
