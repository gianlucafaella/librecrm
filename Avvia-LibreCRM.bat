@echo off
rem Avvio rapido di LibreCRM Server dal codice sorgente (per l'uso quotidiano installare "release\LibreCRM-Server-Setup-<versione>.exe").
cd /d "%~dp0"
if not exist node_modules (
  echo Installazione dipendenze in corso...
  call npm install || goto :err
)
call npm start || goto :err
exit /b 0
:err
echo.
echo Avvio non riuscito. Verificare che Node.js 22+ sia installato.
pause
exit /b 1
