@echo off
setlocal
powershell.exe -NoLogo -NoProfile -MTA -ExecutionPolicy Bypass -File "%~dp0dsh-companion.ps1" %*
