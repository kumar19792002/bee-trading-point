@echo off
rem Double-click after putting new histdata zips in the "zips" folder.
cd /d "%~dp0"
where py >nul 2>nul && (py -3 tools\convert.py) || (python tools\convert.py)
if errorlevel 1 echo Python 3 is needed. Get it from https://www.python.org/downloads/ and run this again.
pause
