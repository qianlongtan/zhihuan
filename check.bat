@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set FAIL=0
echo ==================================================
echo   知幻 - 文件版本自检（检查 Windows 上的副本是否最新）
echo ==================================================
echo.
call :chk "static\app.js"     "retranslate"                      "新版：切换服务商后自动重译"
call :chk "static\app.js"     "ChatPane"                         "新版：接入了问答面板"
call :chk "static\common.js"  "APP_VERSION"                      "新版：前端带版本号"
call :chk "static\panel.js"   "PANEL_VERSION"                    "新版：译文面板带版本号"
call :chk "static\panel.js"   "streamSSE"                        "新版：翻译走公共流式模块"
call :chk "static\chat.js"    "streamSSE"                        "新版：问答走公共流式模块"
call :chk "static\index.html" "data-tab=\"chat\""               "新版：有「问答」标签"
call :chk "static\index.html" "id=\"chatPane\""                 "新版：有问答容器"
call :chk "static\style.css"  ".chat-pane"                       "新版：问答样式"
call :chk "backend\main.py"   "no_cache_assets"                  "新版：静态资源禁用缓存"
call :chk "backend\main.py"   "api/chat/stream"                  "新版：问答接口"
echo.
echo ==================================================
if "%FAIL%"=="0" (
  echo   结果：全部通过，代码是最新的。
  echo   如果界面还是旧的，请按 Ctrl+F5 强制刷新，或关掉黑窗口重启 start.bat。
) else (
  echo   结果：有 %FAIL% 项不通过 - 这些文件还是旧版。
  echo   请重新复制：先把 Windows 上的旧 zhihuan 文件夹整个删掉，
  echo   再把本机最新文件夹整个复制过去（复制时选「全部替换」）。
)
echo ==================================================
pause
goto :eof

:chk
if not exist "%~1" (
  echo [缺失] %~1
  set /a FAIL+=1
  goto :eof
)
findstr /C:"%~2" "%~1" >nul
if errorlevel 1 (
  echo [旧版] %~1  - 缺少标记: %~2
  set /a FAIL+=1
) else (
  echo [OK]   %~1  - %~3
)
goto :eof
