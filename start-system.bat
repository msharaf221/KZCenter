@echo off
chcp 65001 >nul
title EduCenter Pro Launcher
cd /d "%~dp0"

:: المنتج = بناء ثابت (dist) يخدمه vite preview على 127.0.0.1 فقط.
:: ممنوع تشغيل Vite dev server كمنتج أو فتحه على الشبكة المحلية.
if not exist "dist\index.html" (
  echo جارٍ بناء النسخة الثابتة لأول مرة...
  call npm run build
  if errorlevel 1 (
    echo فشل البناء. راجع الأخطاء أعلاه.
    pause
    exit /b 1
  )
)

:: تشغيل خادم المعاينة المحلي في الخلفية بصمت (loopback فقط، بلا أي endpoint كتابة)
powershell -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -FilePath 'cmd.exe' -ArgumentList '/c npx vite preview --host 127.0.0.1 --port 4173 --strictPort'"

:: الانتظار حتى يستجيب الخادم المحلي (بحد أقصى ~15 ثانية)
powershell -Command "$deadline=(Get-Date).AddSeconds(15); while((Get-Date) -lt $deadline){ try{ Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:4173' -TimeoutSec 1 | Out-Null; break }catch{ Start-Sleep -Milliseconds 500 } }"

:: فتح النظام في نافذة تطبيق مستقلة
start msedge --app=http://127.0.0.1:4173 2>nul || start chrome --app=http://127.0.0.1:4173 2>nul || start http://127.0.0.1:4173

exit
