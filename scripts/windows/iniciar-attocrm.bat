@echo off
setlocal
chcp 65001 >nul
title AttoCRM 2.1 DEV — Escritório Integrado

cls
echo ===============================================================
echo   AttoCRM 2.1 DEV — INICIALIZANDO ESCRITÓRIO INTEGRADO
echo ===============================================================
echo.
echo Verificando integridade do ambiente e iniciando servidores locais...
echo.

call "%~dp0..\..\AttoCRM.bat" %*
exit /b %ERRORLEVEL%
