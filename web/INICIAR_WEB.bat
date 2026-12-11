@echo off
rem Abre la web del brazo 24G6 con el puente para DroidCam y el asistente de IA (necesita Python 3).
rem Usa "py" (el lanzador oficial de Python): en este PC "python" apunta a un programa vacío de
rem C:\Windows\system32 que no hace nada.
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py -3 servidor.py
) else (
  python servidor.py
)
if errorlevel 1 pause
