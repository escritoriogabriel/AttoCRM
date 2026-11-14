@echo off
setlocal
chcp 65001 >nul
title AttoCRM 2.1.1 — Escritório Integrado

pushd "%~dp0" >nul
set "AttoCRM_MODE="

if /I "%~1"=="--doctor" set "AttoCRM_MODE=-Doctor"
if /I "%~1"=="--install-only" set "AttoCRM_MODE=-InstallOnly"
if not "%~1"=="" if not defined AttoCRM_MODE (
  echo [ERRO] Opção desconhecida: %~1
  echo Use AttoCRM.bat, AttoCRM.bat --doctor ou AttoCRM.bat --install-only.
  popd >nul
  exit /b 2
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\attocrm-bootstrap.ps1" %AttoCRM_MODE%
set "AttoCRM_EXIT=%ERRORLEVEL%"

if not "%AttoCRM_EXIT%"=="0" (
  echo.
  echo [ERRO] O AttoCRM não pôde concluir a operação. Revise a mensagem acima.
  pause
)

popd >nul
exit /b %AttoCRM_EXIT%
