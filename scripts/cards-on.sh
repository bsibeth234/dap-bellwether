#!/usr/bin/env bash
#
# Lets the regulator watch take cards, for real money. Run on the Mac signed in to Cloudflare, from the repo
# root, after scripts/watch-on.sh and after scripts/cards-try.sh has passed:
#
#   bash scripts/cards-on.sh
#
# In order, stopping at the first thing that is wrong:
#   1. the live service sells the watch, and its version can take cards
#   2. Stripe says the key can charge, and you say it is the right account
#   3. the key and the profile are stored as the secrets STRIPE_SECRET_KEY and STRIPE_PROFILE_ID
#   4. /health says cards are on
#
# Use a restricted key made for this. Off again at any time: npx wrangler secret delete STRIPE_SECRET_KEY,
# then the same for STRIPE_PROFILE_ID. The watch goes on selling with x402.

set -euo pipefail
trap 'echo "Stopped at line $LINENO. Cards may not be on. Fix the message above and run this again." >&2' ERR

cd "$(dirname "$0")/.."
ORIGIN="https://bellwether.dap.solutions"

# Prints one value of /health's watch, or an empty line. curl -4: IPv6 fails from at least one Mac (CLAUDE.md).
watch_health() {
  curl -4 -fsS -H 'Cache-Control: no-cache' "$ORIGIN/health" |
    node -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{const w=JSON.parse(t).watch||{};console.log((process.argv[1]==="cards"?(w.cards||{}).status:w.status)||"")})' "$1"
}

echo "1. The live service"
if [ "$(watch_health status)" != "on" ]; then echo "The watch is not on. Run scripts/watch-on.sh first." >&2; false; fi
if [ -z "$(watch_health cards)" ]; then echo "The live version cannot take cards yet. Merge and deploy it first." >&2; false; fi

echo "2. The Stripe key"
printf 'Paste the live key (rk_live_ is best), then press return. Nothing will show: '
read -rs STRIPE_SECRET_KEY
echo
export STRIPE_SECRET_KEY
PROFILE="$(node scripts/card-check.mjs live)"
printf 'Is that the right account? Type yes: '
read -r ANSWER
if [ "$ANSWER" != "yes" ]; then echo "Nothing was changed." >&2; false; fi

echo "3. The secrets"
printf '%s' "$STRIPE_SECRET_KEY" | npx wrangler secret put STRIPE_SECRET_KEY
printf '%s' "$PROFILE" | npx wrangler secret put STRIPE_PROFILE_ID

echo "4. Waiting for the service to say cards are on"
STATUS=""
for _ in $(seq 1 18); do
  STATUS="$(watch_health cards || true)"
  if [ "$STATUS" = "on" ]; then
    echo "Cards are on. The watch now asks one dollar by card or in USDC, at the same addresses."
    exit 0
  fi
  sleep 10
done
echo "The service still says \"$STATUS\". See $ORIGIN/health for the reason." >&2
false
