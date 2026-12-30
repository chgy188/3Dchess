@echo off
rem Local static server: locate node.exe dynamically.
rem After a reboot the Doubao sandbox "bases" folder may not exist yet, so retry for up to 40 s.
rem If port 8081 is already listening, do nothing (the watchdog task runs every 5 minutes).
setlocal EnableDelayedExpansion
set "LAD=%LOCALAPPDATA%"
if not defined LAD set "LAD=%USERPROFILE%\AppData\Local"
set "LOG=%~dp0serve.log"
set "ERR=%~dp0serve.err.log"

for /f "tokens=*" %%l in ('netstat -ano ^| findstr /c:":8081" ^| findstr /i /c:"LISTEN"') do (
  echo [%date% %time%] 8081 already listening, skip >> "%LOG%"
  exit /b 0
)

set "NODE="
for /l %%i in (1,1,10) do (
  if not defined NODE call :findnode
  if defined NODE goto :run
  ping -n 5 127.0.0.1 > nul
)

echo [%date% %time%] node.exe not found after 40s >> "%ERR%"
exit /b 1

:findnode
for /d %%d in ("%LAD%\Doubao\User Data\sandbox_runtime\bases\*") do (
  if exist "%%d\node\node.exe" set "NODE=%%d\node\node.exe"
)
rem running as SYSTEM: %LOCALAPPDATA% points at systemprofile, so scan real user profiles too
if not defined NODE for /d %%u in ("C:\Users\*") do (
  if exist "%%u\AppData\Local\Doubao\User Data\sandbox_runtime\bases" for /d %%d in ("%%u\AppData\Local\Doubao\User Data\sandbox_runtime\bases\*") do (
    if exist "%%d\node\node.exe" set "NODE=%%d\node\node.exe"
  )
)
if not defined NODE if exist "%LAD%\Doubao\User Data\sandbox_runtime\current\node\node.exe" set "NODE=%LAD%\Doubao\User Data\sandbox_runtime\current\node\node.exe"
if not defined NODE if exist "%LAD%\Programs\nodejs\node.exe" set "NODE=%LAD%\Programs\nodejs\node.exe"
if not defined NODE if exist "D:\TeleAgent\data\runtimes\node\node.exe" set "NODE=D:\TeleAgent\data\runtimes\node\node.exe"
if not defined NODE if exist "C:\Program Files\nodejs\node.exe" set "NODE=C:\Program Files\nodejs\node.exe"
if not defined NODE (
  for /f "tokens=*" %%p in ('where node 2^>nul') do if not defined NODE set "NODE=%%p"
)
exit /b 0

:run
echo [%date% %time%] start via "!NODE!" >> "%LOG%"
"!NODE!" "%~dp0serve.js" 8081 >> "%LOG%" 2>> "%ERR%"
echo [%date% %time%] serve exited code %ERRORLEVEL% >> "%LOG%"
exit /b 0
