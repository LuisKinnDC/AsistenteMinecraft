@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Abre el panel de control de Luna AI (sin consola).
where py >nul 2>nul || (echo [X] Falta Python 3.13 ^(lanzador "py"^). & pause & exit /b 1)
where node >nul 2>nul || (echo [X] Falta Node.js 22.12 o superior. & pause & exit /b 1)
if not exist "bot-minecraft\node_modules" (
  echo [i] Primera vez: instalando dependencias de Node...
  pushd bot-minecraft & call pnpm install & popd
)
py -3.13 -c "import psutil" 2>nul || (
  echo [i] Instalando dependencias de Python...
  py -3.13 -m pip install -r sentidos-voz\requirements.txt
)
if not exist ".env" copy ".env.example" ".env" >nul
start "" pyw -3.13 "%~dp0panel_luna.py"
