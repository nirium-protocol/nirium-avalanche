#!/usr/bin/env bash
# Runs every fixture against the real June 2026 C-Chain transaction, prints each check,
# and compares each exit code with the expected one. Exits 1 if any case is unexpected.
# Also the post-quantum receipts of 4 Dec 2026 on Fuji and 5 Dec 2026 on C-Chain mainnet (--require-pq),
# and the payments from a Safe of 22 Dec 2026 on Fuji and C-Chain mainnet.
cd "$(dirname "$0")"
total=0; ok=0
run() { # fixture, label, expected exit, extra flag
  total=$((total + 1))
  echo; echo "### $1 ($2), expect exit $3"
  node verify-evm-receipt.mjs "fixtures/$1.json" $4
  local code=$?
  if [ "$code" = "$3" ]; then ok=$((ok + 1)); echo "OK exit=$code"; else echo "UNEXPECTED exit=$code"; fi
}
run june-ok "--no-sig" 0 --no-sig
for f in june-bad-index june-bad-amount june-bad-to june-bad-nonce june-bad-content-sha256; do run $f "--no-sig" 1 --no-sig; done
for f in june-ok june-sig-ephemeral june-sig-tampered june-sig-forged-payer; do run $f "signature required" 1; done
pq() { # evidence file, label, expected exit
  total=$((total + 1))
  echo; echo "### $1 ($2), expect exit $3"
  node verify-evm-receipt.mjs "../evidence/$1.json" --require-pq
  local code=$?
  if [ "$code" = "$3" ]; then ok=$((ok + 1)); echo "OK exit=$code"; else echo "UNEXPECTED exit=$code"; fi
}
pq 2026-12-04/fuji-pq-binding "pq, key registered before the payment" 0
pq 2026-12-04/fuji-pq-tampered-signature "pq signature byte flipped" 1
pq 2026-12-04/fuji-pq-other-key "pq from a key the payer never registered" 1
pq 2026-12-04/fuji-pq-registered-after "registered key, payment older than the registration" 1
pq 2026-12-05/cchain-mainnet-pq-binding "C-Chain mainnet: pq, key registered before the payment" 0
pq 2026-12-05/cchain-mainnet-pq-registered-after "C-Chain mainnet: registered key, payment older than the registration" 1
safe() { # evidence file, label, expected exit
  total=$((total + 1))
  echo; echo "### $1 ($2), expect exit $3"
  node verify-evm-receipt.mjs "../evidence/$1.json"
  local code=$?
  if [ "$code" = "$3" ]; then ok=$((ok + 1)); echo "OK exit=$code"; else echo "UNEXPECTED exit=$code"; fi
}
safe 2026-12-22/fuji-safe-binding "payment from a Safe; one of the owners that signed has since been replaced" 0
safe 2026-12-22/fuji-safe-tampered-record "purpose edited after signing" 1
safe 2026-12-22/fuji-safe-one-owner "one owner's signature, the Safe needs two" 1
safe 2026-12-22/fuji-safe-later-owner "signed by an owner added after the payment" 1
safe 2026-12-22/cchain-mainnet-safe-binding "C-Chain mainnet: payment from a Safe" 0
safe 2026-12-22/cchain-mainnet-safe-tampered-record "C-Chain mainnet: purpose edited after signing" 1
safe 2026-12-22/cchain-mainnet-safe-one-owner "C-Chain mainnet: one owner's signature, the Safe needs two" 1
echo; echo "$ok/$total as expected"
[ "$ok" = "$total" ]
