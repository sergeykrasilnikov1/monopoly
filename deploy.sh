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
            secure_cookies=0
            ;;
        *)
            site_address=$site_host
            site_origin=https://$site_host
            secure_cookies=1
            ;;
    esac
    secret=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
    if [ ${#secret} -ne 64 ]; then
        echo "Failed to generate the Django secret." >&2
        exit 1
    fi
    umask 077
    cat > .env <<EOF
DJANGO_SECRET_KEY=$secret
SITE_ADDRESS=$site_address
DJANGO_ALLOWED_HOSTS=$site_host
DJANGO_CSRF_TRUSTED_ORIGINS=$site_origin
DJANGO_SECURE_COOKIES=$secure_cookies
EOF
    echo "Created .env. Keep this file when updating the server."
elif [ "$#" -gt 0 ]; then
    echo ".env already exists. Edit its hostname settings to change the domain." >&2
    exit 1
fi

docker compose config --quiet
docker compose up --build -d --wait --wait-timeout 180
docker compose ps
