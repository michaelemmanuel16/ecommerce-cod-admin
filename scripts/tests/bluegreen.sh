#!/bin/bash
# Blue-green deploy tests. Runs the real deploy scripts and helper with fake
# docker, docker-compose, nginx, systemctl, curl and sleep on PATH.
# Nothing touches a real server. Exit 0 only if every check passes.

SCRIPTS_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ROOT_DIR="$(cd "$SCRIPTS_DIR/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fail=0
ok()  { echo "PASS $1"; }
bad() { echo "FAIL $1"; fail=1; }
check() { # check "name" command...
    local name="$1"; shift
    if "$@"; then ok "$name"; else bad "$name"; fi
}

# ---------- fakes ----------
mkdir -p "$WORK/bin"
cat > "$WORK/bin/docker" <<'FAKE'
#!/bin/bash
echo "docker $*" >> "$FAKE_LOG"
last="${*: -1}"
case "$*" in
  *"inspect"*"State.Running"*) grep -qx "$last" "$FAKE_RUNNING" 2>/dev/null && echo true || echo false ;;
  *"inspect"*"State.Status"*)  echo "${FAKE_HEALTH:-running healthy}" ;;
  *"inspect"*"Health.Status"*) echo healthy ;;
  *"inspect"*"Image"*)         echo sha256:abc ;;
  "ps "*) echo ecommerce-cod-postgres ecommerce-cod-postgres-staging ;;
  "stop "*|"rm "*) for a in "$@"; do grep -vx "$a" "$FAKE_RUNNING" > "$FAKE_RUNNING.t" 2>/dev/null; mv "$FAKE_RUNNING.t" "$FAKE_RUNNING" 2>/dev/null; done ;;
esac
exit 0
FAKE
cat > "$WORK/bin/docker-compose" <<'FAKE'
#!/bin/bash
echo "docker-compose $*" >> "$FAKE_LOG"
case "$*" in
  *" up -d"*)
    for a in "$@"; do case "$a" in
      backend) echo "$FAKE_BACKEND" >> "$FAKE_RUNNING" ;;
      frontend) echo "$FAKE_FRONTEND" >> "$FAKE_RUNNING" ;;
      backend-green) echo "$FAKE_BACKEND-green" >> "$FAKE_RUNNING" ;;
      frontend-green) echo "$FAKE_FRONTEND-green" >> "$FAKE_RUNNING" ;;
    esac; done ;;
esac
exit 0
FAKE
cat > "$WORK/bin/nginx" <<'FAKE'
#!/bin/bash
echo "nginx $*" >> "$FAKE_LOG"
[ -f "$FAKE_NGINX_FAIL" ] && { echo "nginx: [emerg] fake failure" >&2; exit 1; }
exit 0
FAKE
cat > "$WORK/bin/systemctl" <<'FAKE'
#!/bin/bash
echo "systemctl $*" >> "$FAKE_LOG"
exit 0
FAKE
cat > "$WORK/bin/sleep" <<'FAKE'
#!/bin/bash
echo "sleep $*" >> "$FAKE_LOG"
exit 0
FAKE
cat > "$WORK/bin/curl" <<'FAKE'
#!/bin/bash
echo "curl $*" >> "$FAKE_LOG"
exit 0
FAKE
chmod +x "$WORK/bin/"*

# ---------- one scenario = one fresh server layout ----------
# new_env <name> <env: prod|staging>
new_env() {
    E="$WORK/$1"; mkdir -p "$E/repo/scripts/lib" "$E/repo/deploy/nginx" "$E/conf.d" "$E/sites" "$E/state" "$E/updating"
    touch "$E/repo/.env.production" "$E/repo/docker-compose.prod.yml" "$E/repo/docker-compose.staging.yml"
    cp "$SCRIPTS_DIR/deploy-github-actions.sh" "$SCRIPTS_DIR/deploy-staging.sh" "$E/repo/scripts/"
    cp "$SCRIPTS_DIR/lib/bluegreen.sh" "$E/repo/scripts/lib/"
    cp "$ROOT_DIR/deploy/nginx/updating.html" "$E/repo/deploy/nginx/"
    cat > "$E/repo/scripts/backup-database.sh" <<'B'
#!/bin/bash
mkdir -p ./backups && echo "fake dump" > "./backups/postgres_backup_fake.sql.gz"
B
    : > "$E/log"; : > "$E/running"; rm -f "$E/nginx-fail"
}
# setup_hostnginx <env>: the state after the one-time host setup (blue ports)
setup_hostnginx() {
    local env="$1" bp fp
    [ "$env" = prod ] && { bp=3000; fp=8080; } || { bp=3001; fp=5174; }
    printf 'upstream codadmin_%s_backend { server 127.0.0.1:%s; }\nupstream codadmin_%s_frontend { server 127.0.0.1:%s; }\n' "$env" "$bp" "$env" "$fp" > "$E/conf.d/codadmin-upstream-$env.conf"
    echo "proxy_pass http://codadmin_${env}_backend;" > "$E/sites/site"
}
# run_deploy <script> <env> [extra env assignments...]; returns the script's exit code
run_deploy() {
    local script="$1" env="$2"; shift 2
    local be=ecommerce-cod-backend fe=ecommerce-cod-frontend
    [ "$env" = staging ] && { be=ecommerce-cod-backend-staging; fe=ecommerce-cod-frontend-staging; }
    (cd "$E/repo" && echo yes | env PATH="$WORK/bin:$PATH" FAKE_LOG="$E/log" FAKE_RUNNING="$E/running" \
        FAKE_NGINX_FAIL="$E/nginx-fail" FAKE_BACKEND="$be" FAKE_FRONTEND="$fe" \
        BG_NGINX_CONF_DIR="$E/conf.d" BG_NGINX_SITES_DIR="$E/sites" BG_STATE_DIR="$E/state" \
        BG_UPDATING_DIR="$E/updating" BG_HEALTH_TIMEOUT=1 BG_NOW_MINUTES=600 "$@" \
        timeout 60 bash "scripts/$script" > "$E/out" 2>&1)
}
line_of() { grep -n "$1" "$E/log" | head -1 | cut -d: -f1; }   # first log line matching
upstream_has() { grep -q "127.0.0.1:$1;" "$E/conf.d/codadmin-upstream-$2.conf"; }

# ---------- unit checks of helper functions ----------
(
    BG_ENV=prod BG_PROJECT=production BG_COMPOSE_FILE=x BG_BACKEND_BASE=b BG_FRONTEND_BASE=f
    BG_BLUE_BACKEND_PORT=3000 BG_GREEN_BACKEND_PORT=3002 BG_BLUE_FRONTEND_PORT=8080 BG_GREEN_FRONTEND_PORT=8081
    source "$SCRIPTS_DIR/lib/bluegreen.sh"
    [ "$(bg_other blue)" = green ] && [ "$(bg_other green)" = blue ] || exit 1
    [ "$(bg_backend_name green)" = b-green ] && [ "$(bg_backend_port green)" = 3002 ] || exit 2
    for case in "59:240" "60:180" "62:60" "63:0" "56:0" "57:360" "117:360" "180:180" "184:0" "600:0"; do
        BG_NOW_MINUTES="${case%%:*}"
        [ "$(bg_cron_wait_seconds)" = "${case##*:}" ] || { echo "cron case $case got $(bg_cron_wait_seconds)"; exit 3; }
    done
) && ok "helper: slot names, ports and cron-window maths" || bad "helper: slot names, ports and cron-window maths"

# ---------- prod: happy path, blue -> green ----------
new_env prod-a prod; setup_hostnginx prod
run_deploy deploy-github-actions.sh prod; rc=$?
check "prod blue->green: exit 0" [ $rc -eq 0 ]
check "prod blue->green: new slot started" grep -q "up -d --no-deps backend-green frontend-green" "$E/log"
check "prod blue->green: upstream points at green ports" bash -c "$(declare -f upstream_has); E='$E'; upstream_has 3002 prod && upstream_has 8081 prod"
check "prod blue->green: nginx -t then reload" bash -c "[ -n \"$(line_of 'nginx -t')\" ] && [ \"$(line_of 'nginx -t')\" -lt \"$(line_of 'systemctl reload nginx')\" ]"
check "prod blue->green: old slot removed AFTER the reload" bash -c "[ \"$(line_of 'systemctl reload nginx')\" -lt \"$(line_of 'docker stop -t 20 ecommerce-cod-backend ')\" ]"
check "prod blue->green: state saved as green" [ "$(cat "$E/state/active-slot-prod")" = green ]
check "prod blue->green: no stop-then-start of blue before the switch" bash -c "! grep -q 'up -d --no-deps backend$' '$E/log'"
check "prod blue->green: updating page installed" [ -f "$E/updating/updating.html" ]

# ---------- prod: second deploy flips back to blue ----------
run_deploy deploy-github-actions.sh prod; rc=$?
check "prod green->blue: exit 0, state blue, upstream blue ports" bash -c "[ $rc -eq 0 ] && [ \"\$(cat '$E/state/active-slot-prod')\" = blue ] && grep -q '127.0.0.1:3000;' '$E/conf.d/codadmin-upstream-prod.conf'"

# ---------- prod: new slot never becomes healthy ----------
new_env prod-b prod; setup_hostnginx prod; echo ecommerce-cod-backend > "$E/running"; echo ecommerce-cod-frontend >> "$E/running"
run_deploy deploy-github-actions.sh prod FAKE_HEALTH="running starting"; rc=$?
check "prod unhealthy: exits non-zero" [ $rc -ne 0 ]
check "prod unhealthy: upstream still blue" bash -c "grep -q '127.0.0.1:3000;' '$E/conf.d/codadmin-upstream-prod.conf'"
check "prod unhealthy: no reload, no state change" bash -c "! grep -q 'systemctl reload' '$E/log' && [ ! -f '$E/state/active-slot-prod' ]"
check "prod unhealthy: blue never stopped, green removed" bash -c "! grep -q 'docker stop -t 20 ecommerce-cod-backend ecommerce-cod-frontend' '$E/log' && grep -q 'docker rm -f ecommerce-cod-backend-green' '$E/log'"

# ---------- prod: nginx -t fails ----------
new_env prod-c prod; setup_hostnginx prod; echo ecommerce-cod-backend > "$E/running"; echo ecommerce-cod-frontend >> "$E/running"
before="$(cat "$E/conf.d/codadmin-upstream-prod.conf")"; touch "$E/nginx-fail"
run_deploy deploy-github-actions.sh prod; rc=$?
check "prod nginx -t fails: exits non-zero" [ $rc -ne 0 ]
check "prod nginx -t fails: upstream file restored byte for byte" [ "$(cat "$E/conf.d/codadmin-upstream-prod.conf")" = "$before" ]
check "prod nginx -t fails: no reload, old slot not stopped" bash -c "! grep -q 'systemctl reload' '$E/log' && ! grep -q 'docker stop -t 20 ecommerce-cod-backend ecommerce-cod-frontend' '$E/log'"

# ---------- prod: close to 01:00 the deploy waits before starting the new slot ----------
new_env prod-d prod; setup_hostnginx prod
run_deploy deploy-github-actions.sh prod BG_NOW_MINUTES=59; rc=$?
check "prod cron guard: waits 240s, then still deploys" bash -c "[ $rc -eq 0 ] && grep -q '^sleep 240' '$E/log' && [ \"$(line_of 'sleep 240')\" -lt \"$(line_of 'up -d --no-deps backend-green')\" ]"

# ---------- prod: host not set up -> old stop-then-start path ----------
new_env prod-e prod
run_deploy deploy-github-actions.sh prod; rc=$?
check "prod not set up: legacy path runs, green never touched" bash -c "[ $rc -eq 0 ] && grep -q 'up -d --no-deps backend' '$E/log' && ! grep -q green '$E/log'"
new_env prod-f prod; setup_hostnginx prod
run_deploy deploy-github-actions.sh prod ZERO_DOWNTIME_DEPLOY=0; rc=$?
check "prod ZERO_DOWNTIME_DEPLOY=0: legacy path runs" bash -c "[ $rc -eq 0 ] && ! grep -q green '$E/log'"

# ---------- staging: blue -> green ----------
new_env stg-a staging; setup_hostnginx staging
run_deploy deploy-staging.sh staging; rc=$?
check "staging blue->green: exit 0, green ports, state green" bash -c "[ $rc -eq 0 ] && grep -q '127.0.0.1:3003;' '$E/conf.d/codadmin-upstream-staging.conf' && grep -q '127.0.0.1:5175;' '$E/conf.d/codadmin-upstream-staging.conf' && [ \"\$(cat '$E/state/active-slot-staging')\" = green ]"
check "staging blue->green: no separate migrate exec (runs in the entrypoint)" bash -c "! grep -q 'prisma migrate deploy' '$E/log'"

# ---------- host setup script: idempotent, restores on nginx -t failure, --revert ----------
new_env setup prod
cat > "$E/sites/app" <<'SITE'
server {
    listen 80;
    server_name app.example.com;
    return 301 https://$host$request_uri;
}
server {
    listen 443 ssl;
    server_name app.example.com;
    location /api/ { proxy_pass http://localhost:3000/api/; }
    location / { proxy_pass http://127.0.0.1:8080; }
}
SITE
cp "$E/sites/app" "$E/original"
rm -f "$E/sites/site"
setup() { env PATH="$WORK/bin:$PATH" FAKE_LOG="$E/log" FAKE_NGINX_FAIL="$E/nginx-fail" NGINX_SITES_DIR="$E/sites" NGINX_CONF_DIR="$E/conf.d" \
    UPDATING_DIR="$E/updating" BACKUP_ROOT="$E/bk" STATE_DIR="$E/state" bash "$SCRIPTS_DIR/setup-zero-downtime-nginx.sh" "$@" > "$E/setup.out" 2>&1; }
setup --dry-run
check "setup --dry-run changes nothing" bash -c "cmp -s '$E/original' '$E/sites/app' && [ -z \"\$(ls '$E/conf.d')\" ]"
touch "$E/nginx-fail"; setup
check "setup: nginx -t failure restores the site file and removes new conf files" bash -c "cmp -s '$E/original' '$E/sites/app' && [ -z \"\$(ls '$E/conf.d')\" ]"
rm -f "$E/nginx-fail"; setup; rc=$?
check "setup: applies, reloads, blue ports" bash -c "[ $rc -eq 0 ] && grep -q 'proxy_pass http://codadmin_prod_backend/api/' '$E/sites/app' && grep -q 'proxy_pass http://codadmin_prod_frontend;' '$E/sites/app' && grep -q '127.0.0.1:3000;' '$E/conf.d/codadmin-upstream-prod.conf' && grep -q 'systemctl reload' '$E/log'"
check "setup: only the HTTPS block gets the updating rules" bash -c "[ \$(grep -c 'BEGIN codadmin-zero-downtime' '$E/sites/app') -eq 1 ]"
cp "$E/sites/app" "$E/after-1"; setup
check "setup: second run changes nothing" cmp -s "$E/after-1" "$E/sites/app"
setup --revert
check "setup --revert: original file back, conf.d files gone" bash -c "cmp -s '$E/original' '$E/sites/app' && [ -z \"\$(ls '$E/conf.d')\" ]"

exit $fail
