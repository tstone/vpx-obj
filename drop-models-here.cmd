@echo off
setlocal
rem Drop STL or 3MF files on this file to convert them to OBJ for VPX, with a preview image beside each.
rem Needs Node.js 20 or newer, and "npm install" then "npm run build" in this folder first.
if "%~1"=="" (
  echo Drag STL or 3MF files onto this file to convert them.
  pause
  exit /b
)

rem Node from the PATH, or else one that nvm installed
set "NODE=node"
where node >nul 2>nul && goto run
set "NODE="
for /d %%D in ("%USERPROFILE%\.nvm\versions\node\v2*") do if exist "%%D\bin\node.exe" set "NODE=%%D\bin\node.exe"
if defined NODE goto run
echo Node.js was not found. Install it from https://nodejs.org and try again.
pause
exit /b 1

:run
"%NODE%" "%~dp0packages\cli\dist\cli.js" %* --preview
pause
