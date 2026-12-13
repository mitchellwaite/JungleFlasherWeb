#!/bin/sh
# JungleFlasherWeb on macOS and Linux: installs what the app needs (the first time only),
# then starts its local web server and opens the app in the browser.
# Run it from a terminal: sh start.sh
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Install Node.js 22.18 or later (the LTS version)"
  echo "from https://nodejs.org/ and run this again."
  exit 1
fi

if ! node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"; then
  echo "JungleFlasherWeb needs Node.js 22.18 or later. This computer has $(node --version)."
  echo "Install the LTS version from https://nodejs.org/ and run this again."
  exit 1
fi

if [ ! -f node_modules/.package-lock.json ]; then
  echo "Installing what the app needs (the first time only, a minute or two)..."
  echo
  if ! npm ci; then
    echo
    echo "The install failed: see the messages above."
    exit 1
  fi
fi

echo
echo "Starting JungleFlasherWeb. The app opens in your web browser: it needs Chrome or"
echo "Edge (Firefox and Safari can't use USB devices). If another browser opens, copy the"
echo "\"Local\" address below into Chrome or Edge."
echo "To try it without hardware, add ?mock=liteon-phat to the address."
echo "Leave this terminal open while you use the app; press Ctrl+C to stop it."
echo
exec npm run dev -- --open
