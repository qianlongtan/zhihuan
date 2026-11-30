@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 一键打包：双击本文件即可，不用记 PowerShell 的 .\ 前缀。
call "%~dp0start.bat" --build
