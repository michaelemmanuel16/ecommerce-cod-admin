#!/bin/bash
# One-time HOST nginx setup for blue-green deploys (run once on the server, as root).
#
# What it does:
#   1. Backs up every site file it changes (to /etc/nginx/backups-zero-downtime/<timestamp>/,
#      outside sites-enabled because nginx loads every file in that folder).
#   2. Creates /etc/nginx/conf.d/codadmin-upstream-{prod,staging}.conf pointing at the CURRENT
#      blue ports (prod 3000/8080, staging 3001/5174), so nothing changes for users.
#   3. Creates /etc/nginx/conf.d/codadmin-updating.conf (decides which requests get the HTML page).
#   4. In the site files, changes proxy_pass http://localhost:<port> (and 127.0.0.1) to the upstream
#      names, and adds to each HTTPS server block: proxy_next_upstream and the 502/503/504
#      "updating" page rules.
#   5. Copies deploy/nginx/updating.html to /etc/nginx/codadmin/updating.html.
#   6. Runs nginx -t. On failure it restores the backups and exits non-zero. On success it reloads nginx.
#
# Safe to run twice. --dry-run prints the diff and changes nothing.
# --revert puts the ORIGINAL site files back (oldest backup), removes the codadmin-*.conf files from
# conf.d and reloads nginx. Deploys then use the old stop-then-start update again. It refuses while
# a green slot is serving, because the original files point at the blue ports.
#
# Usage: sudo bash scripts/setup-zero-downtime-nginx.sh [--dry-run | --revert]
# Test overrides: NGINX_SITES_DIR, NGINX_CONF_DIR, UPDATING_DIR, BACKUP_ROOT, STATE_DIR

set -euo pipefail

DRY_RUN=false
REVERT=false
case "${1:-}" in
    --dry-run) DRY_RUN=true ;;
    --revert) REVERT=true ;;
    "") ;;
    *) echo "Usage: $0 [--dry-run | --revert]" >&2; exit 2 ;;
esac

SITES_DIR="${NGINX_SITES_DIR:-/etc/nginx/sites-enabled}"
CONF_DIR="${NGINX_CONF_DIR:-/etc/nginx/conf.d}"
UPDATING_DIR="${UPDATING_DIR:-/etc/nginx/codadmin}"
BACKUP_ROOT="${BACKUP_ROOT:-/etc/nginx/backups-zero-downtime}"
STATE_DIR="${STATE_DIR:-/var/lib/codadmin}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UPDATING_SRC="$REPO_DIR/deploy/nginx/updating.html"

# Slot ports: blue = current ports, green = the idle slot (3001 is the staging backend).
PROD_BLUE="3000 8080";    PROD_GREEN="3002 8081"
STAGING_BLUE="3001 5174"; STAGING_GREEN="3003 5175"

[ -d "$SITES_DIR" ] || { echo "Missing $SITES_DIR" >&2; exit 1; }

# --- revert: back to the original files ---------------------------------------------------------
if [ "$REVERT" = true ]; then
    for env in prod staging; do
        if [ "$(cat "$STATE_DIR/active-slot-$env" 2>/dev/null || true)" = "green" ]; then
            echo "The $env green slot is serving. The original nginx files point at the blue ports." >&2
            echo "Make blue active first (see docs/deployment/AUTOMATED_DEPLOYMENT_SETUP.md, Zero-downtime deploy), then run --revert again." >&2
            exit 1
        fi
    done
    FIRST="$(ls -1 "$BACKUP_ROOT" 2>/dev/null | sort | head -1)"
    [ -n "$FIRST" ] || { echo "No backups in $BACKUP_ROOT. Nothing to revert." >&2; exit 1; }
    echo "Restoring the original site files from $BACKUP_ROOT/$FIRST"
    for b in "$BACKUP_ROOT/$FIRST"/*; do
        n="$(basename "$b")"
        case "$n" in conf.d-*) cp -p "$b" "$CONF_DIR/${n#conf.d-}" ;; *) cp -p "$b" "$SITES_DIR/$n" ;; esac
    done
    # Files this setup created (not restored from a backup) go away.
    for n in codadmin-upstream-prod.conf codadmin-upstream-staging.conf codadmin-updating.conf; do
        [ -f "$BACKUP_ROOT/$FIRST/conf.d-$n" ] || rm -f "$CONF_DIR/$n"
    done
    nginx -t || { echo "nginx -t FAILED after the revert. Check /etc/nginx by hand." >&2; exit 1; }
    systemctl reload nginx
    echo "Reverted. nginx reloaded. Deploys use the old stop-then-start update again."
    exit 0
fi

[ -f "$UPDATING_SRC" ] || { echo "Missing $UPDATING_SRC" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/new" "$WORK/conf"

# --- the snippet added to every HTTPS server block ---------------------------------------
cat > "$WORK/snippet.txt" <<'SNIP'
    # BEGIN codadmin-zero-downtime (managed by scripts/setup-zero-downtime-nginx.sh)
    proxy_next_upstream error timeout http_502;
    # While the backend or frontend restarts: HTML page requests get the "updating" page,
    # everything else (api, socket.io, mcp, health, assets) gets a small JSON 503.
    error_page 502 503 504 =503 /codadmin-updating;
    location = /codadmin-updating {
        internal;
        default_type application/json;
        root /etc/nginx/codadmin;
        if ($codadmin_updating_html = 0) {
            return 503 '{"error":"updating","message":"CodAdmin is updating. Try again in a few seconds."}';
        }
        rewrite ^ /updating.html break;
        add_header Retry-After 10 always;
        add_header Cache-Control "no-store" always;
    }
    # END codadmin-zero-downtime
SNIP

# --- 1. transform each site file ----------------------------------------------------------
for f in "$SITES_DIR"/*; do
    [ -f "$f" ] || continue
    name="$(basename "$f")"
    sed -E \
        -e 's#proxy_pass http://(localhost|127\.0\.0\.1):3000([/;])#proxy_pass http://codadmin_prod_backend\2#' \
        -e 's#proxy_pass http://(localhost|127\.0\.0\.1):8080([/;])#proxy_pass http://codadmin_prod_frontend\2#' \
        -e 's#proxy_pass http://(localhost|127\.0\.0\.1):3001([/;])#proxy_pass http://codadmin_staging_backend\2#' \
        -e 's#proxy_pass http://(localhost|127\.0\.0\.1):5174([/;])#proxy_pass http://codadmin_staging_frontend\2#' \
        "$f" |
    awk -v snip="$WORK/snippet.txt" '
        function flush(   i, text, at, done) {
            text = ""
            for (i = 1; i <= n; i++) text = text buf[i] "\n"
            at = 0
            if (text ~ /listen[ \t]+443/ && text ~ /codadmin_(prod|staging)_/ && text !~ /BEGIN codadmin-zero-downtime/) {
                for (i = 1; i <= n; i++) if (buf[i] ~ /^[ \t]*server_name[ \t]/) { at = i; break }
                if (at == 0) at = 1
            }
            for (i = 1; i <= n; i++) {
                print buf[i]
                if (i == at) { while ((getline s < snip) > 0) print s; close(snip) }
            }
            n = 0
        }
        {
            t = $0; sub(/#.*/, "", t)
            o = gsub(/\{/, "{", t); c = gsub(/\}/, "}", t)
            if (depth == 0 && $0 ~ /^[ \t]*server[ \t]*\{/) { inblock = 1 }
            if (inblock) {
                buf[++n] = $0
                depth += o - c
                if (depth == 0) { flush(); inblock = 0 }
            } else {
                print $0
                depth += o - c
            }
        }
        END { if (n > 0) flush() }
    ' > "$WORK/new/$name"
done

# --- 2. which environments are now wired, and the conf.d files they need ------------------
slot_ports() { # env -> "backend frontend" of the active slot (blue unless the state file says green)
    local env="$1" slot=blue
    [ "$(cat "$STATE_DIR/active-slot-$env" 2>/dev/null || true)" = "green" ] && slot=green
    if [ "$env" = "prod" ]; then
        [ "$slot" = "green" ] && echo "$PROD_GREEN" || echo "$PROD_BLUE"
    else
        [ "$slot" = "green" ] && echo "$STAGING_GREEN" || echo "$STAGING_BLUE"
    fi
}

NEW_CONF=()   # file names to create in CONF_DIR (content staged in $WORK/conf)
for env in prod staging; do
    if cat "$WORK"/new/* 2>/dev/null | grep -q "codadmin_${env}_backend"; then
        up="codadmin-upstream-$env.conf"
        # Never rewrite an existing upstream file: a deploy owns it once it exists.
        if [ ! -f "$CONF_DIR/$up" ]; then
            read -r bp fp <<< "$(slot_ports "$env")"
            {
                echo "# Managed by scripts/lib/bluegreen.sh. Active slot: blue"
                echo "upstream codadmin_${env}_backend { server 127.0.0.1:$bp; }"
                echo "upstream codadmin_${env}_frontend { server 127.0.0.1:$fp; }"
            } > "$WORK/conf/$up"
            NEW_CONF+=("$up")
        fi
    fi
done
if cat "$WORK"/new/* 2>/dev/null | grep -q "codadmin_updating_html"; then
    cat > "$WORK/conf/codadmin-updating.conf" <<'MAP'
# Managed by scripts/setup-zero-downtime-nginx.sh
# 1 = the request is a page load (Accept has text/html) and not under /api, /socket.io, /mcp or /health. Checkout pages (/form) get the page too.
map "$request_uri|$http_accept" $codadmin_updating_html {
    default 0;
    "~^/(api|socket\.io|mcp|health)([/?]|\|)" 0;
    "~\|.*text/html" 1;
}
MAP
    if ! cmp -s "$WORK/conf/codadmin-updating.conf" "$CONF_DIR/codadmin-updating.conf" 2>/dev/null; then
        NEW_CONF+=("codadmin-updating.conf")
    fi
fi

CHANGED=()
for f in "$WORK"/new/*; do
    name="$(basename "$f")"
    cmp -s "$f" "$SITES_DIR/$name" || CHANGED+=("$name")
done

# --- 3. dry run: show the diff, change nothing ----------------------------------------------
if [ "$DRY_RUN" = true ]; then
    echo "DRY RUN: nothing is written, nginx is not touched."
    for c in "${CHANGED[@]+"${CHANGED[@]}"}"; do
        echo
        echo "=== $SITES_DIR/$c ==="
        diff -u -L "a/$c" -L "b/$c" "$SITES_DIR/$c" "$WORK/new/$c" || true
    done
    for c in "${NEW_CONF[@]+"${NEW_CONF[@]}"}"; do
        echo
        echo "=== new file $CONF_DIR/$c ==="
        cat "$WORK/conf/$c"
    done
    echo
    echo "=== updating page ==="
    echo "would copy deploy/nginx/updating.html to $UPDATING_DIR/updating.html"
    [ ${#CHANGED[@]} -eq 0 ] && [ ${#NEW_CONF[@]} -eq 0 ] && echo "Sites and conf.d files are already set up."
    exit 0
fi

# --- 4. apply -------------------------------------------------------------------------------
mkdir -p "$UPDATING_DIR"
cp "$UPDATING_SRC" "$UPDATING_DIR/updating.html"

if [ ${#CHANGED[@]} -eq 0 ] && [ ${#NEW_CONF[@]} -eq 0 ]; then
    echo "Already set up. Nothing to change (updating page refreshed)."
    exit 0
fi

BACKUP_DIR="$BACKUP_ROOT/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP_DIR"
for c in "${CHANGED[@]+"${CHANGED[@]}"}"; do
    cp -p "$SITES_DIR/$c" "$BACKUP_DIR/$c"
done
for c in "${NEW_CONF[@]+"${NEW_CONF[@]}"}"; do
    [ -f "$CONF_DIR/$c" ] && cp -p "$CONF_DIR/$c" "$BACKUP_DIR/conf.d-$c"
done
echo "Backups saved in $BACKUP_DIR"

restore() {
    echo "Restoring the backups..."
    for c in "${CHANGED[@]+"${CHANGED[@]}"}"; do
        cp -p "$BACKUP_DIR/$c" "$SITES_DIR/$c"
    done
    for c in "${NEW_CONF[@]+"${NEW_CONF[@]}"}"; do
        if [ -f "$BACKUP_DIR/conf.d-$c" ]; then cp -p "$BACKUP_DIR/conf.d-$c" "$CONF_DIR/$c"; else rm -f "$CONF_DIR/$c"; fi
    done
}

# conf.d files first: the site files refer to the upstream names.
for c in "${NEW_CONF[@]+"${NEW_CONF[@]}"}"; do
    cp "$WORK/conf/$c" "$CONF_DIR/$c"
done
for c in "${CHANGED[@]+"${CHANGED[@]}"}"; do
    cat "$WORK/new/$c" > "$SITES_DIR/$c"   # keeps the file's owner and mode
done

if ! nginx -t; then
    echo "nginx -t FAILED." >&2
    restore
    nginx -t || echo "WARNING: nginx -t still fails after the restore. Check /etc/nginx by hand." >&2
    exit 1
fi

systemctl reload nginx
echo "Done. nginx reloaded. Blue slot (current ports) still serves; the next deploy uses blue-green."
