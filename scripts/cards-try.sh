#!/usr/bin/env bash
#
# Tries card payments in Stripe's sandbox. No real card, no money, and nothing live is touched.
# Run on the Mac, from the repo root, after npm ci:
#
#   bash scripts/cards-try.sh
#
# It asks for a sandbox key (dashboard.stripe.com, in a sandbox, Developers, API keys). Nothing shows
# while it is pasted, and it is not kept.

set -euo pipefail
cd "$(dirname "$0")/.."

printf 'Paste the sandbox key (rk_test_ or sk_test_), then press return. Nothing will show: ' >&2
read -rs STRIPE_SECRET_KEY
echo >&2
export STRIPE_SECRET_KEY
STRIPE_PROFILE_ID="$(node scripts/card-check.mjs test)"
export STRIPE_PROFILE_ID
echo
exec node --disable-warning=ExperimentalWarning --import ./test/register-ts.mjs scripts/card-sandbox.mjs
