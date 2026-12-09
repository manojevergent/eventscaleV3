#!/usr/bin/env bash
# prod-install.sh — EventScale production installer for Ubuntu 22.04/24.04 on AWS EC2.
# Non-Docker: installs ClickHouse, Redis, Node.js and Nginx natively via apt.
#
# Usage (on the EC2 server as ubuntu or ec2-user):
#   sudo bash prod-install.sh
#
# Required files in $HOME before running:
#   ~/prod-data-dump-*.tar.gz   — from scripts/prod-dump-local.sh (optional, skipped if absent)
#   ~/eventscale.env            — your .env.local (rename to this for the installer to pick it up)
#
# After install the app runs at http://<server-ip> (Nginx → localhost:3000).
# Tail logs:  journalctl -u eventscale -f

set -euo pipefail

# ── Configuration ──────────────────────────────────────────────────────────────
APP_USER="eventscale"
APP_DIR="/opt/eventscale"
APP_PORT=3000

# GitHub repository (adjust if private — add deploy key or token)
GITHUB_REPO="${GITHUB_REPO:-https://github.com/manojevergent/eventscaleV3.git}"
GITHUB_BRANCH="${GITHUB_BRANCH:-master}"

# Node version
NODE_MAJOR=24

# Service passwords — override via env vars before running, or the script will
# generate secure random values and print them at the end.
CH_PASSWORD="${CH_PASSWORD:-$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 32)}"
REDIS_PASSWORD="${REDIS_PASSWORD:-$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 32)}"

# Internal ports (not exposed to the internet — Nginx and app connect locally)
CH_HTTP_PORT=8123
CH_NATIVE_PORT=9000
REDIS_PORT=6379

# ── Helpers ────────────────────────────────────────────────────────────────────
log()  { echo "[install] $*"; }
die()  { echo "[install] ERROR: $*" >&2; exit 1; }
step() { echo ""; echo "══════════════════════════════════════════"; echo "  $*"; echo "══════════════════════════════════════════"; }

[[ $EUID -eq 0 ]] || die "Run as root: sudo bash prod-install.sh"

step "1/9  System packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  curl gnupg lsb-release ca-certificates \
  nginx certbot python3-certbot-nginx \
  git openssl ufw \
  > /dev/null

step "2/9  Node.js $NODE_MAJOR"
if ! command -v node &>/dev/null || [[ "$(node -e 'process.stdout.write(process.version.split(".")[0].slice(1))')" -lt "$NODE_MAJOR" ]]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - > /dev/null
  apt-get install -y -qq nodejs > /dev/null
fi
node --version
npm --version

step "3/9  ClickHouse (native)"
# Check if port 9000 is already in use and attempt to free it
if ss -tuln 2>/dev/null | grep -q ":9000 " || netstat -tuln 2>/dev/null | grep -q ":9000 "; then
  log "Port 9000 is in use. Attempting to free it..."
  # Try to stop common services that might occupy port 9000
  for svc in minio minio-server; do
    if systemctl is-active --quiet "$svc" 2>/dev/null; then
      log "  Stopping service: $svc"
      systemctl stop "$svc" 2>/dev/null || true
    fi
  done
  sleep 1
fi

if ! command -v clickhouse-server &>/dev/null; then
  curl -fsSL https://packages.clickhouse.com/rpm/lts/repodata/repomd.xml.key | \
    gpg --dearmor -o /usr/share/keyrings/clickhouse-keyring.gpg
  echo "deb [signed-by=/usr/share/keyrings/clickhouse-keyring.gpg] https://packages.clickhouse.com/deb stable main" \
    > /etc/apt/sources.list.d/clickhouse.list
  apt-get update -qq
  CLICKHOUSE_PASSWORD="$CH_PASSWORD" apt-get install -y -qq \
    clickhouse-server clickhouse-client > /dev/null
fi

# Bind ClickHouse to localhost only
CH_CONFIG="/etc/clickhouse-server/config.d/eventscale-network.xml"
if [[ ! -f "$CH_CONFIG" ]]; then
  cat > "$CH_CONFIG" <<EOF
<clickhouse>
  <listen_host>127.0.0.1</listen_host>
  <http_port>$CH_HTTP_PORT</http_port>
  <tcp_port>$CH_NATIVE_PORT</tcp_port>
</clickhouse>
EOF
fi

# Set ClickHouse password (idempotent)
CH_USERS_DIR="/etc/clickhouse-server/users.d"
mkdir -p "$CH_USERS_DIR"
CH_PASS_HASH=$(echo -n "$CH_PASSWORD" | sha256sum | awk '{print $1}')
cat > "$CH_USERS_DIR/eventscale-user.xml" <<EOF
<clickhouse>
  <users>
    <default>
      <password remove="1"></password>
      <password_sha256_hex>$CH_PASS_HASH</password_sha256_hex>
      <networks replace="1"><ip>127.0.0.1</ip></networks>
    </default>
  </users>
</clickhouse>
EOF

systemctl enable --now clickhouse-server
# Wait for ClickHouse to be ready
for i in $(seq 1 30); do
  if clickhouse-client --host=127.0.0.1 --port=$CH_NATIVE_PORT \
       --user=default --password="$CH_PASSWORD" \
       --query="SELECT 1" &>/dev/null; then
    log "ClickHouse ready after ${i}s"; break
  fi
  sleep 1
done

# Create database
clickhouse-client --host=127.0.0.1 --port=$CH_NATIVE_PORT \
  --user=default --password="$CH_PASSWORD" \
  --query="CREATE DATABASE IF NOT EXISTS eventscale"

step "4/9  Redis (native)"
if ! command -v redis-server &>/dev/null; then
  apt-get install -y -qq redis-server > /dev/null
fi

# Find or create Redis config
REDIS_CONF="/etc/redis/redis.conf"
if [[ ! -f "$REDIS_CONF" ]]; then
  # Try alternate location
  if [[ -f "/etc/redis/default.conf" ]]; then
    REDIS_CONF="/etc/redis/default.conf"
  else
    # Create minimal config if neither exists
    mkdir -p /etc/redis
    cat > "$REDIS_CONF" <<'EOF'
port 6379
bind 127.0.0.1
timeout 0
tcp-backlog 511
daemonize no
EOF
  fi
fi

# Configure Redis: localhost-only + password
sed -i 's/^bind .*/bind 127.0.0.1/' "$REDIS_CONF"
# Set/replace requirepass
if grep -q '^requirepass ' "$REDIS_CONF"; then
  sed -i "s/^requirepass .*/requirepass $REDIS_PASSWORD/" "$REDIS_CONF"
else
  echo "requirepass $REDIS_PASSWORD" >> "$REDIS_CONF"
fi

# Restart Redis to load the new config
systemctl restart redis-server
sleep 2  # Wait for Redis to fully start with new config

# Test Redis connectivity
if ! redis-cli -a "$REDIS_PASSWORD" ping 2>/dev/null | grep -q PONG; then
  log "ERROR: Redis test failed. Checking config..."
  tail -5 "$REDIS_CONF" | grep -i requirepass || echo "(no requirepass found)"
  die "Redis not responding to auth. Check $REDIS_CONF"
fi
log "✓ Redis ready with password auth"

step "5/9  App user and directory"
if ! id "$APP_USER" &>/dev/null; then
  useradd --system --shell /bin/bash --home "$APP_DIR" --create-home "$APP_USER"
fi
mkdir -p "$APP_DIR"

step "6/9  Application code"
# Prefer a pre-uploaded tarball; fall back to git clone.
APP_TAR=$(ls /home/*/*.tar.gz 2>/dev/null | head -1 || ls /root/*.tar.gz 2>/dev/null | head -1 || true)
if [[ -n "$APP_TAR" ]]; then
  log "Installing from tarball: $APP_TAR"
  # Extract to a temp dir, then move to APP_DIR
  TMP_SRC=$(mktemp -d)
  tar -xzf "$APP_TAR" -C "$TMP_SRC"
  # Find the innermost directory with package.json
  SRC_DIR=$(find "$TMP_SRC" -name "package.json" -not -path "*/node_modules/*" -maxdepth 4 | head -1 | xargs dirname)
  rsync -a --delete "$SRC_DIR/" "$APP_DIR/"
  rm -rf "$TMP_SRC"
else
  log "Cloning from GitHub: $GITHUB_REPO (branch: $GITHUB_BRANCH)"
  if [[ -d "$APP_DIR/.git" ]]; then
    git -C "$APP_DIR" pull origin "$GITHUB_BRANCH"
  else
    git clone --branch "$GITHUB_BRANCH" --depth=1 "$GITHUB_REPO" "$APP_DIR"
  fi
fi

step "7/9  Environment file"
# Preference: ~/eventscale.env uploaded by user
ENV_SRC=$(ls /home/*/eventscale.env 2>/dev/null | head -1 || \
          ls /root/eventscale.env 2>/dev/null | true)

if [[ -n "$ENV_SRC" ]]; then
  log "Using uploaded env file: $ENV_SRC"
  cp "$ENV_SRC" "$APP_DIR/.env.local"
  # Patch service credentials to match what we just configured
  sed -i "s|^CLICKHOUSE_URL=.*|CLICKHOUSE_URL=http://127.0.0.1:$CH_HTTP_PORT|" "$APP_DIR/.env.local"
  sed -i "s|^CLICKHOUSE_PASSWORD=.*|CLICKHOUSE_PASSWORD=$CH_PASSWORD|" "$APP_DIR/.env.local"
  sed -i "s|^REDIS_HOST=.*|REDIS_HOST=127.0.0.1|" "$APP_DIR/.env.local"
  sed -i "s|^REDIS_PORT=.*|REDIS_PORT=$REDIS_PORT|" "$APP_DIR/.env.local"
  sed -i "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$REDIS_PASSWORD|" "$APP_DIR/.env.local"
else
  log "No ~/eventscale.env found — generating minimal .env.local"
  NEXTAUTH_SECRET=$(openssl rand -base64 32)
  SERVER_IP=$(curl -fsS --max-time 5 http://169.254.169.254/latest/meta-data/public-ipv4 2>/dev/null || hostname -I | awk '{print $1}')
  cat > "$APP_DIR/.env.local" <<EOF
NEXTAUTH_SECRET=$NEXTAUTH_SECRET
NEXTAUTH_URL=http://$SERVER_IP

CLICKHOUSE_URL=http://127.0.0.1:$CH_HTTP_PORT
CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD=$CH_PASSWORD

REDIS_HOST=127.0.0.1
REDIS_PORT=$REDIS_PORT
REDIS_PASSWORD=$REDIS_PASSWORD
REDIS_TLS=false

ALLOW_DEMO_ACCOUNTS=false
NEXT_PUBLIC_DEMO_ACCOUNTS=false
EOF
  log "WARNING: .env.local has no AWS credentials — scraping will be unavailable."
  log "         Add AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY to $APP_DIR/.env.local"
fi

chmod 600 "$APP_DIR/.env.local"

step "7b/9  Build application"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
cd "$APP_DIR"
sudo -u "$APP_USER" npm ci --prefer-offline
sudo -u "$APP_USER" npm run build

step "8/9  Systemd services"

# Web service
cat > /etc/systemd/system/eventscale.service <<EOF
[Unit]
Description=EventScale — Next.js web app
After=network.target clickhouse-server.service redis-server.service
Wants=clickhouse-server.service redis-server.service

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/node_modules/.bin/next start -p $APP_PORT
# Fallback if next is not in node_modules/.bin directly
ExecStart=/usr/bin/env npx next start -p $APP_PORT
Restart=always
RestartSec=5
Environment=NODE_ENV=production
EnvironmentFile=$APP_DIR/.env.local
StandardOutput=journal
StandardError=journal
SyslogIdentifier=eventscale

[Install]
WantedBy=multi-user.target
EOF

# Fix ExecStart: systemd doesn't allow two ExecStart for simple; use a wrapper
cat > /etc/systemd/system/eventscale.service <<EOF
[Unit]
Description=EventScale — Next.js web app
After=network.target clickhouse-server.service redis-server.service
Wants=clickhouse-server.service redis-server.service

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$(which node) $(npm root -g 2>/dev/null || echo "/usr/lib/node_modules")/../bin/next start -p $APP_PORT
Restart=always
RestartSec=5
Environment=NODE_ENV=production
EnvironmentFile=$APP_DIR/.env.local
StandardOutput=journal
StandardError=journal
SyslogIdentifier=eventscale

[Install]
WantedBy=multi-user.target
EOF

# Simpler: use a small wrapper script
cat > /usr/local/bin/eventscale-start <<'WRAPPER'
#!/bin/bash
cd /opt/eventscale
exec npx next start -p 3000
WRAPPER
chmod +x /usr/local/bin/eventscale-start

cat > /etc/systemd/system/eventscale.service <<EOF
[Unit]
Description=EventScale — Next.js web app
After=network.target clickhouse-server.service redis-server.service
Wants=clickhouse-server.service redis-server.service

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/local/bin/eventscale-start
Restart=always
RestartSec=5
Environment=NODE_ENV=production
EnvironmentFile=$APP_DIR/.env.local
StandardOutput=journal
StandardError=journal
SyslogIdentifier=eventscale

[Install]
WantedBy=multi-user.target
EOF

# Worker service (BullMQ ingest worker)
cat > /etc/systemd/system/eventscale-worker.service <<EOF
[Unit]
Description=EventScale — ingest worker
After=network.target redis-server.service clickhouse-server.service
Wants=redis-server.service clickhouse-server.service

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$(which node) ingest-worker.mjs
Restart=always
RestartSec=10
Environment=NODE_ENV=production
EnvironmentFile=$APP_DIR/.env.local
StandardOutput=journal
StandardError=journal
SyslogIdentifier=eventscale-worker

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable eventscale eventscale-worker

step "8b/9  Nginx reverse proxy"
cat > /etc/nginx/sites-available/eventscale <<EOF
server {
    listen 80;
    server_name _;

    # Security headers
    add_header X-Frame-Options SAMEORIGIN;
    add_header X-Content-Type-Options nosniff;
    add_header Referrer-Policy strict-origin-when-cross-origin;

    # Next.js static assets — served directly by nginx for speed
    location /_next/static/ {
        alias $APP_DIR/.next/static/;
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    location / {
        proxy_pass http://127.0.0.1:$APP_PORT;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
        client_max_body_size 50M;
    }
}
EOF

ln -sf /etc/nginx/sites-available/eventscale /etc/nginx/sites-enabled/eventscale
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx

step "9/9  Import ClickHouse data dump"
DUMP_TAR=$(ls /home/*/prod-data-dump-*.tar.gz 2>/dev/null | head -1 || \
           ls /root/prod-data-dump-*.tar.gz 2>/dev/null | head -1 || true)

if [[ -n "$DUMP_TAR" ]]; then
  log "Importing from: $DUMP_TAR"
  DUMP_TMP=$(mktemp -d)
  tar -xzf "$DUMP_TAR" -C "$DUMP_TMP"
  DUMP_DIR=$(ls -d "$DUMP_TMP"/prod-data-dump-* 2>/dev/null | head -1)

  CH_IMPORT="clickhouse-client --host=127.0.0.1 --port=$CH_NATIVE_PORT --user=default --password=$CH_PASSWORD --database=eventscale"

  for F in "$DUMP_DIR"/*.tsv; do
    TABLE=$(basename "$F" .tsv)
    FSIZE=$(du -sh "$F" | cut -f1)
    log "  Importing $TABLE ($FSIZE)..."
    # TabSeparatedWithNames auto-creates columns mapping; no need to ALTER first.
    $CH_IMPORT --query="INSERT INTO $TABLE FORMAT TabSeparatedWithNames" < "$F" || \
      log "  WARNING: $TABLE import failed (may not exist yet — schema will create it on first boot)"
  done

  rm -rf "$DUMP_TMP"
  log "Data import complete."
else
  log "No data dump found — starting with empty database."
  log "The app will create its schema on first boot."
fi

# ── Firewall ────────────────────────────────────────────────────────────────
ufw --force enable
ufw allow ssh
ufw allow 'Nginx HTTP'
ufw allow 'Nginx HTTPS'
# ClickHouse and Redis are localhost-only — no ufw rule needed

# ── Start services ──────────────────────────────────────────────────────────
systemctl start eventscale eventscale-worker

# Wait for the app to come up
log "Waiting for app on port $APP_PORT..."
for i in $(seq 1 60); do
  if curl -fsS -o /dev/null "http://127.0.0.1:$APP_PORT/login" 2>/dev/null; then
    log "App ready after ${i}s"; break
  fi
  sleep 2
done

# ── Summary ─────────────────────────────────────────────────────────────────
PUBLIC_IP=$(curl -fsS --max-time 5 http://169.254.169.254/latest/meta-data/public-ipv4 2>/dev/null || hostname -I | awk '{print $1}')

echo ""
echo "╔═══════════════════════════════════════════════════╗"
echo "║   EventScale — Installation Complete              ║"
echo "╠═══════════════════════════════════════════════════╣"
echo "║  App URL   : http://$PUBLIC_IP"
echo "║  App dir   : $APP_DIR"
echo "║  Env file  : $APP_DIR/.env.local"
echo "╠═══════════════════════════════════════════════════╣"
echo "║  Generated service credentials (save these!):    ║"
echo "║  ClickHouse password : $CH_PASSWORD"
echo "║  Redis password      : $REDIS_PASSWORD"
echo "╠═══════════════════════════════════════════════════╣"
echo "║  Useful commands:                                 ║"
echo "║  systemctl status eventscale                      ║"
echo "║  journalctl -u eventscale -f                      ║"
echo "║  systemctl restart eventscale                     ║"
echo "╠═══════════════════════════════════════════════════╣"
echo "║  HTTPS: once DNS is pointed at this server:       ║"
echo "║  certbot --nginx -d your.domain.com               ║"
echo "╚═══════════════════════════════════════════════════╝"
echo ""
log "If you uploaded a custom .env.local (~/eventscale.env), verify"
log "the credentials in $APP_DIR/.env.local match what's shown above."
