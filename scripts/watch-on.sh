#!/usr/bin/env bash
#
# Switches the regulator watch on, unlisted: it can be bought at its address and nothing names it.
# Run on the Mac signed in to Cloudflare, from the repo root, after the code is live:
#
#   bash scripts/watch-on.sh
#
# In order, stopping at the first thing that is wrong:
#   1. the live service has the watch code, and its payments are on
#   2. the watch tables are added (safe to run again)
#   3. a signing key is made, if there is none, and stored as the secret WATCH_SIGNING_KEY
#   4. /health says the watch is on
#
# Off again at any time: npx wrangler secret delete WATCH_SIGNING_KEY
# Listing it is a separate, reviewed change: WATCH_LISTED in wrangler.toml.

set -euo pipefail
trap 'echo "Stopped at line $LINENO. The watch may not be on. Fix the message above and run this again." >&2' ERR

cd "$(dirname "$0")/.."
ORIGIN="https://bellwether.dap.solutions"

# Prints one field of /health, or an empty line. curl -4: IPv6 fails from at least one Mac (CLAUDE.md).
health() {
  curl -4 -fsS -H 'Cache-Control: no-cache' "$ORIGIN/health" |
    node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const h=JSON.parse(t);console.log(((h[process.argv[1]]||{}).status)||"")})' "$1"
}

echo "1. The live service"
if [ -z "$(health watch)" ]; then echo "The live version has no watch code yet. Merge and deploy it first." >&2; false; fi
if [ "$(health payments)" != "on" ]; then echo "Payments are not on, so a watch could not be sold." >&2; false; fi

echo "2. The tables"
npx wrangler d1 execute bellwether --file=./schema.sql --remote --yes

echo "3. The signing key"
KEY_FILE="$(node scripts/watch-key.mjs)"
npx wrangler secret put WATCH_SIGNING_KEY < "$KEY_FILE"

echo "4. Waiting for the service to say it is on"
for _ in $(seq 1 18); do
  STATUS="$(health watch || true)"
  if [ "$STATUS" = "on" ]; then
    echo "The watch is on, and unlisted. A regulator checked in the last three hours is on sale within ten minutes, the rest after the next collection, on the hour."
    echo "Keep a copy of $KEY_FILE in the password manager: every receipt verifies only against it."
    exit 0
  fi
  sleep 10
done
echo "The service still says \"$STATUS\". See $ORIGIN/health for the reason." >&2
false
