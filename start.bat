@echo off
rem JungleFlasherWeb on Windows: installs what the app needs (the first time only),
rem then starts its local web server and opens the app in the browser.
setlocal
cd /d "%~dp0"
title JungleFlasherWeb

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22.18 or later ^(the LTS version^)
  echo from https://nodejs.org/ and run this again.
  echo.
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
if errorlevel 1 (
  echo JungleFlasherWeb needs Node.js 22.18 or later. This computer has:
  node --version
  echo Install the LTS version from https://nodejs.org/ and run this again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\.package-lock.json" (
  echo Installing what the app needs ^(the first time only, a minute or two^)...
  echo.
  call npm ci
  if errorlevel 1 (
    echo.
    echo The install failed: see the messages above.
    pause
    exit /b 1
  )
)

echo.
echo Starting JungleFlasherWeb. The app opens in your web browser: it needs Chrome or
echo Edge ^(Firefox can't use USB devices^). If another browser opens, copy the
echo "Local" address below into Chrome or Edge.
echo To try it without hardware, add ?mock=liteon-phat to the address.
echo Leave this window open while you use the app; close it to stop the app.
echo.
call npm run dev -- --open
if errorlevel 1 pause
