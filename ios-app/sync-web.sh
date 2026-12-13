#!/bin/sh
# Copies the live web app (repo root) into the iOS app before each build.
set -e
cd "$(dirname "$0")"
for f in index.html sb.js privacy.html terms.html icon-192.png icon-512.png apple-touch-icon.png manifest.webmanifest; do cp "../$f" "www/$f"; done
# In the app, account-confirmation emails should send people to the website, not the app's internal address.
mkdir -p www/vendor && cp -r ../vendor/leaflet www/vendor/
rm -rf www/voice www/demo && cp -r ../voice www/voice && cp -r ../demo www/demo
sed -i.bak "s#emailRedirectTo: location.origin + location.pathname#emailRedirectTo: (location.protocol.startsWith('http') ? location.origin + location.pathname : 'https://auratuned.com/')#" www/sb.js && rm -f www/sb.js.bak
