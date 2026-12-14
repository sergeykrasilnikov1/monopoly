#!/bin/sh
set -eu
cd "$(dirname "$0")"

if ! docker compose version >/dev/null 2>&1; then
    echo "Install Docker Engine and the Docker Compose v2 plugin first." >&2
    exit 1
fi

if [ ! -f .env ]; then
    site_host=${1:-localhost}
    case "$site_host" in
        ""|*[!a-zA-Z0-9.-]*)
            echo "Pass a hostname, for example: sh deploy.sh game.example.com" >&2
            exit 1
            ;;
    esac
    case "$site_host" in
        localhost|127.0.0.1)
            site_address=:80
            site_origin=http://$site_host
            ;;
        *)
            site_address=$site_host
            site_origin=https://$site_host
            ;;
    esac
    umask 077
    cat > .env <<EOF
SITE_ADDRESS=$site_address
PUBLIC_ORIGIN=$site_origin
EOF
    echo "Created .env. Keep this file when updating the server."
elif [ "$#" -gt 0 ]; then
    echo ".env already exists. Edit its hostname settings to change the domain." >&2
    exit 1
fi

export COMPOSE_PROFILES=proxy
docker compose config --quiet
docker compose up --build -d --wait --wait-timeout 180
docker compose ps
