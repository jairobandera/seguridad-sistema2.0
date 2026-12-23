@echo off
rem GuardiEl - Instalacion de camaras (doble clic). La PC tiene que estar en el WiFi del cliente.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar-camaras.ps1" %*
