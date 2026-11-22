@echo off
chcp 65001 >nul
title PrintUp Conector
where node >nul 2>nul
if errorlevel 1 (
  echo O Node.js nao foi encontrado neste computador.
  echo Instale a versao LTS em https://nodejs.org e de dois cliques neste arquivo de novo.
  pause
  exit /b 1
)
node "%~dp0printup-conector.mjs" %*
echo.
pause
