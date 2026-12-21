' EduCenter Pro - Silent Launcher
' المنتج = بناء ثابت (dist) يخدمه vite preview على 127.0.0.1 فقط.
' ممنوع تشغيل Vite dev server كمنتج أو فتحه على الشبكة المحلية.
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
currentDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = currentDir

' بناء النسخة الثابتة أول مرة فقط إن لم توجد
If Not fso.FileExists(currentDir & "\dist\index.html") Then
    WshShell.Run "cmd /c npm run build", 0, True
End If

' تشغيل خادم المعاينة المحلي في الخلفية (loopback فقط، بلا أي endpoint كتابة)
WshShell.Run "cmd /c npx vite preview --host 127.0.0.1 --port 4173 --strictPort", 0, False

' الانتظار حتى يعمل الخادم المحلي
WScript.Sleep 3000

' فتح النظام كنافذة تطبيق مستقلة ونظيفة
On Error Resume Next
WshShell.Run "msedge --app=http://127.0.0.1:4173", 1, False
If Err.Number <> 0 Then
    Err.Clear
    WshShell.Run "chrome --app=http://127.0.0.1:4173", 1, False
    If Err.Number <> 0 Then
        Err.Clear
        WshShell.Run "http://127.0.0.1:4173", 1, False
    End If
End If
