@echo off
setlocal
cd /d "%~dp0"
title Daybook

if not exist ".venv\Scripts\python.exe" (
  echo Setting up Daybook for the first time...
  where py >nul 2>nul && (py -3 -m venv .venv) || (python -m venv .venv)
)
if not exist ".venv\Scripts\python.exe" (
  echo.
  echo Python was not found on this computer.
  echo Install it from https://www.python.org/downloads/
  echo and tick "Add python.exe to PATH" during setup, then run start.bat again.
  echo.
  pause
  exit /b 1
)

".venv\Scripts\python.exe" -c "import anthropic, tzdata, qrcode, PIL, pillow_heif, recurring_ical_events" 2>nul || (
  echo Installing the libraries Daybook needs - this only happens once...
  ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r requirements.txt
)

".venv\Scripts\python.exe" server.py
pause
