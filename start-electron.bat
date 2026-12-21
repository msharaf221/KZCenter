@echo off
chcp 65001 >nul
title EduCenter Pro Desktop
cd /d "%~dp0"

:: بناء الواجهة وعملية Electron الرئيسية إن لم يكونا موجودين، ثم التشغيل
if not exist "dist\index.html" goto build
if not exist "dist-electron\main.js" goto build
goto run

:build
echo جارٍ بناء نسخة سطح المكتب...
call npm run build:electron
if errorlevel 1 (
  echo فشل البناء. راجع الأخطاء أعلاه.
  pause
  exit /b 1
)

:run
start "" npx electron .
exit
