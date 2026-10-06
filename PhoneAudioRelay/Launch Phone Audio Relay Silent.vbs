Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")
Dim dir  : dir  = fso.GetParentFolderName(WScript.ScriptFullName)
Dim py   : py   = "C:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe"
Dim tray : tray = dir & "\tray.py"
sh.Run """" & py & """ """ & tray & """", 0, False
