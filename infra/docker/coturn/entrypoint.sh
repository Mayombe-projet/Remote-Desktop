#!/bin/sh
# Démarrage de coturn en production : secrets et IP publique depuis l'environnement ; TLS (5349)
# activé uniquement si un certificat est fourni dans /certs (turn.crt + turn.key).
set -eu
: "${TURN_STATIC_AUTH_SECRET:?}" "${TURN_EXTERNAL_IP:?}" "${TURN_REALM:?}"

set -- -c /etc/coturn/turnserver.conf \
  --static-auth-secret="$TURN_STATIC_AUTH_SECRET" \
  --realm="$TURN_REALM" \
  --external-ip="$TURN_EXTERNAL_IP" \
  --min-port="${TURN_MIN_PORT:-49160}" \
  --max-port="${TURN_MAX_PORT:-49960}"

if [ -f /certs/turn.crt ] && [ -f /certs/turn.key ]; then
  set -- "$@" --tls-listening-port=5349 --cert=/certs/turn.crt --pkey=/certs/turn.key
  echo "coturn : TURN sur TLS activé (5349)."
else
  set -- "$@" --no-tls
  echo "coturn : aucun certificat dans /certs, TURN sur TLS désactivé."
fi

exec turnserver "$@"
