@echo off
rem GuardiEl - Solo busca las camaras de la red (no pide ni cambia nada)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar-camaras.ps1" -SoloBuscar
