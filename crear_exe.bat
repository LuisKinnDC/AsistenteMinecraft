@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Vuelve a crear "Luna AI.exe" (solo hace falta si cambias panel_luna.py; el resto lo lee de la carpeta).
py -3.13 -m pip install -q pyinstaller psutil websockets pillow truststore
py -3.13 -m PyInstaller --noconfirm --onefile --windowed --name "Luna AI" ^
  --icon "%~dp0recursos\luna.ico" --add-data "%~dp0recursos\luna.ico;recursos" --add-data "%~dp0recursos\luna.png;recursos" ^
  --hidden-import websockets.sync.client ^
  --distpath "%~dp0." --workpath "%TEMP%\luna_exe\build" --specpath "%TEMP%\luna_exe" panel_luna.py
if exist "Luna AI.exe" (echo. & echo Listo: "Luna AI.exe") else (echo. & echo [X] No se pudo crear el .exe)
pause
