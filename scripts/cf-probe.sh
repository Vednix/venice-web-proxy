#!/bin/sh
# Which curl settings still get through Cloudflare to Venice's inference route?
# Sends an empty POST with NO cookie and no account data (like `preflight`).
#   ok      = JSON answer from Venice's API (the route is reachable)
#   BLOCKED = 403 HTML or cf-mitigated (Cloudflare blocks this client)
#
# Usage:  sh cf-probe.sh
#         BROWSER_UA='<paste navigator.userAgent from your browser>' sh cf-probe.sh
URL="https://outerface.venice.ai/api/inference/chat"
OLD_UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'
UA=$(printf '%s' "${BROWSER_UA:-$OLD_UA}" | tr -d '\r\n')

echo "curl: $(curl --version | head -1)"
echo "user agent: $UA"
echo

probe() {
  label="$1"; shift
  head=$(curl -sS --http1.1 --proto =https --max-time 20 "$@" -o /dev/null -D - \
    -X POST -H 'content-type: application/json' -H 'Expect:' --data '{}' "$URL" 2>&1)
  code=$(printf '%s\n' "$head" | awk 'toupper($1) ~ /^HTTP\// {c=$2} END {print c}')
  type=$(printf '%s\n' "$head" | tr -d '\r' | awk -F': ' 'tolower($1)=="content-type" {print $2}' | tail -1)
  mit=$(printf '%s\n' "$head" | tr -d '\r' | awk -F': ' 'tolower($1)=="cf-mitigated" {print $2}' | tail -1)
  if [ -n "$mit" ] || { [ "$code" = 403 ] && printf '%s' "$type" | grep -q html; }; then verdict=BLOCKED
  elif printf '%s' "$type" | grep -q json; then verdict=ok
  else verdict="?"; fi
  [ -z "$code" ] && code="curl error: $(printf '%s' "$head" | tail -1)"
  printf '%-8s %-48s HTTP %s %s %s\n' "$verdict" "$label" "$code" "$type" "${mit:+cf-mitigated=$mit}"
}

probe "current proxy (tlsv1.3 + X25519)"    -A "$UA" --tlsv1.3 --curves X25519
probe "previous (tlsv1.3 + 3 curves)"      -A "$UA" --tlsv1.3 --curves X25519:P-256:P-384
probe "no TLS flags"                       -A "$UA"
probe "tlsv1.3 only"                       -A "$UA" --tlsv1.3
probe "tlsv1.3 + X25519:P-256"             -A "$UA" --tlsv1.3 --curves X25519:P-256
probe "tlsv1.3 + MLKEM hybrid (new curl)"  -A "$UA" --tlsv1.3 --curves X25519MLKEM768:X25519:P-256:P-384
probe "tls 1.2 max"                        -A "$UA" --tls-max 1.2
probe "tlsv1.3 + curves + chrome ciphers"  -A "$UA" --tlsv1.3 --curves X25519:P-256:P-384 \
  --tls13-ciphers TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256
probe "current flags, old Chrome/142 UA"   -A "$OLD_UA" --tlsv1.3 --curves X25519:P-256:P-384
probe "current flags, curl's own UA"       --tlsv1.3 --curves X25519:P-256:P-384

echo
echo "Other Venice hosts (GET, no cookie):"
for u in https://outerface.venice.ai/api/app/models https://venice.ai/ https://clerk.venice.ai/v1/environment; do
  printf '  %-45s HTTP %s\n' "$u" "$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -A "$UA" "$u")"
done
