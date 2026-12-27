@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\ai-town.ps1" status
set "EXITCODE=%ERRORLEVEL%"
if not "%EXITCODE%"=="0" if "%AI_TOWN_NOPAUSE%"=="" pause
exit /b %EXITCODE%
