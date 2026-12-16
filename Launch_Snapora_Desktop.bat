@echo off
cd /d "%~dp0"
where pythonw >nul 2>nul
if %ERRORLEVEL%==0 (
  start "" pythonw "%~dp0desktop_app\snapora_desktop.py"
) else (
  python "%~dp0desktop_app\snapora_desktop.py"
)
