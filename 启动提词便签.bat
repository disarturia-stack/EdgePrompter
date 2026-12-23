@echo off
rem 启动 EdgePrompter 提词便签（便携版，无需安装）
cd /d "%~dp0"
if exist "%~dp0dist\EdgePrompter\EdgePrompter.exe" (
  start "" "%~dp0dist\EdgePrompter\EdgePrompter.exe"
) else (
  start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0"
)
