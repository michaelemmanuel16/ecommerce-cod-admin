#!/bin/bash
# Blue-green deploy helpers, shared by deploy-github-actions.sh (prod) and deploy-staging.sh.
# Source this file; do not run it.
#
# The edge is the HOST nginx. It proxies to an upstream file per environment
# (/etc/nginx/conf.d/codadmin-upstream-<env>.conf). A deploy starts the new
# version in the idle slot, waits for it to be healthy, points that file at it,
# reloads nginx, then removes the old slot. Users never hit a closed port.
#
# The caller sets these before calling any function:
#   BG_ENV                  prod | staging
#   BG_PROJECT              docker-compose project name (production | staging)
#   BG_COMPOSE_FILE         compose file with the backend-green / frontend-green services
#   BG_BACKEND_BASE         blue backend container name (the green one adds "-green")
#   BG_FRONTEND_BASE        blue frontend container name
#   BG_BLUE_BACKEND_PORT / BG_GREEN_BACKEND_PORT / BG_BLUE_FRONTEND_PORT / BG_GREEN_FRONTEND_PORT
#   BG_HEALTH_HOST          Host name used for the health check through nginx
#
# Test hooks (all default to the real server paths): BG_NGINX_CONF_DIR, BG_NGINX_SITES_DIR,
# BG_UPDATING_DIR, BG_STATE_DIR, BG_NOW_MINUTES.

BG_NGINX_CONF_DIR="${BG_NGINX_CONF_DIR:-/etc/nginx/conf.d}"
BG_NGINX_SITES_DIR="${BG_NGINX_SITES_DIR:-/etc/nginx/sites-enabled}"
BG_UPDATING_DIR="${BG_UPDATING_DIR:-/etc/nginx/codadmin}"
BG_STATE_DIR="${BG_STATE_DIR:-/var/lib/codadmin}"
BG_HEALTH_TIMEOUT="${BG_HEALTH_TIMEOUT:-240}"   # seconds to wait for the new slot to be healthy
BG_DRAIN_SECONDS="${BG_DRAIN_SECONDS:-10}"      # seconds both slots run after the nginx reload
# node-cron jobs fire at 01:00, 02:00 and 03:00 server time (backend/src/server.ts,
# whatsappTokenRefreshService.ts). Two backends would both run them, so no overlap
# may span these minutes: the window is [time - BEFORE, time + AFTER] minutes.
BG_CRON_MINUTES="${BG_CRON_MINUTES:-60 120 180}"
BG_CRON_BEFORE="${BG_CRON_BEFORE:-3}"
BG_CRON_AFTER="${BG_CRON_AFTER:-2}"

_bg_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

bg_other() { [ "$1" = "blue" ] && echo green || echo blue; }

bg_backend_name()  { [ "$1" = "blue" ] && echo "$BG_BACKEND_BASE"  || echo "$BG_BACKEND_BASE-green"; }
bg_frontend_name() { [ "$1" = "blue" ] && echo "$BG_FRONTEND_BASE" || echo "$BG_FRONTEND_BASE-green"; }
bg_services()      { [ "$1" = "blue" ] && echo "backend frontend" || echo "backend-green frontend-green"; }
bg_backend_port()  { [ "$1" = "blue" ] && echo "$BG_BLUE_BACKEND_PORT"  || echo "$BG_GREEN_BACKEND_PORT"; }
bg_frontend_port() { [ "$1" = "blue" ] && echo "$BG_BLUE_FRONTEND_PORT" || echo "$BG_GREEN_FRONTEND_PORT"; }

bg_upstream_file() { echo "$BG_NGINX_CONF_DIR/codadmin-upstream-$BG_ENV.conf"; }
bg_state_file()    { echo "$BG_STATE_DIR/active-slot-$BG_ENV"; }

# Blue-green runs only when the one-time host setup is done: the upstream file exists AND
# a site file proxies to it. Otherwise (or with ZERO_DOWNTIME_DEPLOY=0) the caller keeps
# the old stop-then-start update.
bg_enabled() {
    [ "${ZERO_DOWNTIME_DEPLOY:-auto}" = "0" ] && return 1
    [ -f "$(bg_upstream_file)" ] || return 1
    grep -qs "codadmin_${BG_ENV}_backend" "$BG_NGINX_SITES_DIR"/* 2>/dev/null
}

_bg_running() { [ "$(docker inspect --format '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ]; }

# Active slot from the state file (default blue). If the file names a slot whose backend is
# not running while the other slot's is, trust Docker over the file.
bg_read_active() {
    local slot
    slot="$(cat "$(bg_state_file)" 2>/dev/null || true)"
    case "$slot" in blue|green) ;; *) slot=blue ;; esac
    if ! _bg_running "$(bg_backend_name "$slot")" && _bg_running "$(bg_backend_name "$(bg_other "$slot")")"; then
        slot="$(bg_other "$slot")"
    fi
    echo "$slot"
}

bg_save_active() {
    mkdir -p "$BG_STATE_DIR" && echo "$1" > "$(bg_state_file)"
}

# Seconds to wait so the overlap does not span a cron minute. 0 = safe to start now.
bg_cron_wait_seconds() {
    local now t lo hi
    now="${BG_NOW_MINUTES:-$((10#$(date +%H) * 60 + 10#$(date +%M)))}"
    for t in $BG_CRON_MINUTES; do
        lo=$((t - BG_CRON_BEFORE)); hi=$((t + BG_CRON_AFTER))
        if [ "$now" -ge "$lo" ] && [ "$now" -le "$hi" ]; then
            echo $(((hi + 1 - now) * 60))
            return 0
        fi
    done
    echo 0
}

bg_cron_guard() {
    local wait
    wait="$(bg_cron_wait_seconds)"
    if [ "$wait" -gt 0 ]; then
        echo "A scheduled job time (01:00, 02:00 or 03:00 server time) is close. Two backends would both run it."
        echo "Waiting ${wait}s before starting the new slot..."
        sleep "$wait"
    fi
}

_bg_compose() { docker-compose -p "$BG_PROJECT" -f "$BG_COMPOSE_FILE" "$@"; }

# Start the slot's backend + frontend from the images that are now tagged for the compose file.
bg_start_slot() {
    local slot="$1"
    # Leftovers of an earlier failed deploy would block the container names.
    docker rm -f "$(bg_backend_name "$slot")" "$(bg_frontend_name "$slot")" >/dev/null 2>&1 || true
    # shellcheck disable=SC2046
    _bg_compose up -d --no-deps $(bg_services "$slot")
}

bg_remove_slot() {
    local slot="$1"
    docker stop -t 20 "$(bg_backend_name "$slot")" "$(bg_frontend_name "$slot")" >/dev/null 2>&1 || true
    docker rm -f "$(bg_backend_name "$slot")" "$(bg_frontend_name "$slot")" >/dev/null 2>&1 || true
}

# Wait until both containers of the slot report healthy. Fails fast if one exits or turns unhealthy.
bg_wait_healthy() {
    local slot="$1" end st b f
    end=$((SECONDS + BG_HEALTH_TIMEOUT))
    while [ "$SECONDS" -lt "$end" ]; do
        b="$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$(bg_backend_name "$slot")" 2>/dev/null || echo "missing missing")"
        f="$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$(bg_frontend_name "$slot")" 2>/dev/null || echo "missing missing")"
        if [ "$b" = "running healthy" ] && [ "$f" = "running healthy" ]; then
            return 0
        fi
        for st in "$b" "$f"; do
            case "$st" in exited*|dead*|missing*|*unhealthy) echo "Container problem in the $slot slot: '$st'"; return 1 ;; esac
        done
        sleep 3
    done
    echo "Timed out after ${BG_HEALTH_TIMEOUT}s waiting for the $slot slot to be healthy (backend '$b', frontend '$f')"
    return 1
}

_bg_upstream_content() {
    local slot="$1"
    printf '# Managed by scripts/lib/bluegreen.sh. Active slot: %s\n' "$slot"
    printf 'upstream codadmin_%s_backend { server 127.0.0.1:%s; }\n' "$BG_ENV" "$(bg_backend_port "$slot")"
    printf 'upstream codadmin_%s_frontend { server 127.0.0.1:%s; }\n' "$BG_ENV" "$(bg_frontend_port "$slot")"
}

# Point nginx at the slot. nginx -t must pass; if it does not, the previous file is put back
# and the old slot keeps serving.
bg_switch_upstream() {
    local slot="$1" f prev
    f="$(bg_upstream_file)"; prev="$f.prev"
    cp -p "$f" "$prev" || return 1
    _bg_upstream_content "$slot" > "$f.new" && mv "$f.new" "$f"
    if ! nginx -t; then
        echo "nginx -t failed. Restoring the previous upstream file."
        mv "$prev" "$f"
        return 1
    fi
    if ! systemctl reload nginx; then
        echo "nginx reload failed. Restoring the previous upstream file."
        mv "$prev" "$f"
        nginx -t && systemctl reload nginx || true
        return 1
    fi
    return 0
}

# Copy the "updating" page to the host path nginx serves it from. Not fatal if it fails.
bg_install_updating_page() {
    local src="$_bg_dir/../../deploy/nginx/updating.html"
    if mkdir -p "$BG_UPDATING_DIR" && cp "$src" "$BG_UPDATING_DIR/updating.html"; then
        echo "Updating page installed at $BG_UPDATING_DIR/updating.html"
    else
        echo "Warning: could not install the updating page (502s would show the plain nginx error)."
    fi
}

# Health check through nginx (same path users take).
bg_check_through_nginx() {
    local _
    for _ in 1 2 3 4 5 6; do
        if curl -fsSk --max-time 10 --resolve "$BG_HEALTH_HOST:443:127.0.0.1" "https://$BG_HEALTH_HOST/health" >/dev/null; then
            return 0
        fi
        sleep 3
    done
    return 1
}

# Undo a finished switch: bring the old slot back, point nginx at it, remove the new slot.
# The caller has already tagged the :rollback images back to the compose tag.
bg_rollback_to() {
    local old="$1" new="$2"
    bg_start_slot "$old" && bg_wait_healthy "$old" && bg_switch_upstream "$old" || return 1
    bg_remove_slot "$new"
    bg_save_active "$old"
}
