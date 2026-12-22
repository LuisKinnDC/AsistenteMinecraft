@echo off
chcp 65001 >nul
title Luna AI - Detener
echo Cerrando Luna AI...
powershell -NoProfile -Command ^
  "$p = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'bot\.js|sentidos\.py|voice_orb\.py|tiktok_luna\.py' -and $_.CommandLine -match 'Minecraft Amigo ESP-32|bot\.js' };" ^
  "if (-not $p) { Write-Host 'No habia nada abierto.' } else { $p | ForEach-Object { Write-Host ('  cerrando ' + $_.Name + ' (' + $_.ProcessId + ')'); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }"
taskkill /FI "WINDOWTITLE eq Luna - *" /T /F >nul 2>nul
echo Hecho.
timeout /t 3 >nul
