' Download Song - hidden server watchdog
' Keeps song-server.py running without a console window.
' The Python path is stored in pythonw.path next to this file.
Option Explicit
Dim fso, sh, base, srv, pyFile, py
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
base = fso.GetParentFolderName(WScript.ScriptFullName)
srv = base & "\song-server.py"
pyFile = base & "\pythonw.path"

On Error Resume Next
Do
  py = ""
  If fso.FileExists(pyFile) Then py = Trim(fso.OpenTextFile(pyFile, 1).ReadLine)
  If py = "" Or Not fso.FileExists(py) Then py = "pythonw.exe"
  sh.Run Chr(34) & py & Chr(34) & " " & Chr(34) & srv & Chr(34), 0, True
  If Err.Number <> 0 Then
    Err.Clear
    sh.Run Chr(34) & "python.exe" & Chr(34) & " " & Chr(34) & srv & Chr(34), 0, True
    Err.Clear
  End If
  WScript.Sleep 5000
Loop
