@echo off
title Aegis - Enterprise Knowledge Assistant
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed.
  echo  Download the LTS version from https://nodejs.org , install it, then double-click this file again.
  echo.
  pause
  exit /b 1
)
if not exist node_modules (
  echo  First run: installing dependencies. This takes about a minute...
  call npm install
  if errorlevel 1 ( echo  npm install failed. Check your internet connection and try again. & pause & exit /b 1 )
)
start "" cmd /c "timeout /t 3 >nul & start http://localhost:3000"
call npm start
pause
