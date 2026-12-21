Option Explicit

Dim shell, fso, repo, electron
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(WScript.ScriptFullName)
electron = repo & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(electron) Then
  MsgBox "Khong tim thay Electron tai:" & vbCrLf & electron, vbCritical, "Comic Story Veo 3 Studio"
  WScript.Quit 1
End If

Dim env
Set env = shell.Environment("PROCESS")
env.Remove "ELECTRON_RUN_AS_NODE"
shell.CurrentDirectory = repo
shell.Run """" & electron & """ electron\main.mjs", 1, False
