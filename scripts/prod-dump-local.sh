#!/usr/bin/env bash
# prod-dump-local.sh
# Export local Docker ClickHouse data to a bundle for production migration.
# Run from the project root on Windows (Git Bash / WSL):
#   bash scripts/prod-dump-local.sh
#
# Output: ./prod-data-dump-<date>.tar.gz  — scp this file to the EC2 server
# then run: bash scripts/prod-install.sh on the server.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DUMP_DIR="$PROJECT_ROOT/prod-data-dump-$(date +%Y%m%d-%H%M%S)"
BUNDLE="$DUMP_DIR.tar.gz"

# --- ClickHouse connection (local Docker) ---
CH_HOST="${CLICKHOUSE_HOST:-127.0.0.1}"
CH_PORT="${CLICKHOUSE_PORT:-8133}"
CH_USER="${CLICKHOUSE_USER:-default}"
CH_DB="eventscale"

# Read password from .env.local if present
ENV_FILE="$PROJECT_ROOT/.env.local"
if [[ -f "$ENV_FILE" ]]; then
  CH_PASSWORD="$(grep -E '^CLICKHOUSE_PASSWORD=' "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '[:space:]')"
fi
CH_PASSWORD="${CLICKHOUSE_PASSWORD:-${CH_PASSWORD:-}}"

echo "============================================="
echo "  EventScale — Local ClickHouse Data Exporter"
echo "============================================="
echo "  Source : $CH_HOST:$CH_PORT (Docker)"
echo "  Output : $BUNDLE"
echo "---------------------------------------------"

# Verify clickhouse-client is reachable via Docker exec
if ! docker exec eventscale-clickhouse clickhouse-client ${CH_PASSWORD:+--password="$CH_PASSWORD"} --query "SELECT 1" > /dev/null 2>&1; then
  echo "ERROR: Cannot connect to eventscale-clickhouse Docker container."
  echo "       Make sure: cd eventscale && docker compose up -d"
  exit 1
fi

CH_CMD="docker exec eventscale-clickhouse clickhouse-client --database=$CH_DB --user=$CH_USER"
[[ -n "$CH_PASSWORD" ]] && CH_CMD="$CH_CMD --password=$CH_PASSWORD"

mkdir -p "$DUMP_DIR"

# Tables worth migrating to production (operational data only).
# Excludes: logs, traces, spans (short TTL), audit_log (optional below).
TABLES=(
  resource_cost
  infra_assets
  customers
  customer_asset_links
  google_calendar_events
  provider_accounts
  users
  mfa_secrets
  api_tokens
  invites
  newrelic_metrics
  app_settings
  commitments
  commitment_recommendations
  report_schedules
  focus_line_items
  fx_rates
)

echo ""
echo "Exporting tables..."
for TABLE in "${TABLES[@]}"; do
  COUNT=$($CH_CMD --query "SELECT count() FROM $TABLE FINAL" 2>/dev/null || echo "0")
  if [[ "$COUNT" == "0" ]]; then
    echo "  SKIP  $TABLE (empty)"
    continue
  fi
  echo "  ...   $TABLE ($COUNT rows)"
  docker exec eventscale-clickhouse clickhouse-client \
    --database="$CH_DB" --user="$CH_USER" ${CH_PASSWORD:+--password="$CH_PASSWORD"} \
    --query="SELECT * FROM $TABLE FORMAT TabSeparatedWithNames" \
    > "$DUMP_DIR/${TABLE}.tsv"
done

# Optional: also export audit_log (can be large)
if [[ "${EXPORT_AUDIT_LOG:-false}" == "true" ]]; then
  echo "  ...   audit_log (EXPORT_AUDIT_LOG=true)"
  docker exec eventscale-clickhouse clickhouse-client \
    --database="$CH_DB" --user="$CH_USER" ${CH_PASSWORD:+--password="$CH_PASSWORD"} \
    --query="SELECT * FROM audit_log WHERE timestamp > now() - INTERVAL 90 DAY FORMAT TabSeparatedWithNames" \
    > "$DUMP_DIR/audit_log.tsv"
fi

# Bundle
echo ""
echo "Bundling..."
tar -czf "$BUNDLE" -C "$(dirname "$DUMP_DIR")" "$(basename "$DUMP_DIR")"
rm -rf "$DUMP_DIR"

BUNDLE_SIZE=$(du -sh "$BUNDLE" | cut -f1)
echo ""
echo "============================================="
echo "  Done: $BUNDLE ($BUNDLE_SIZE)"
echo "============================================="
echo ""
echo "Next steps:"
echo "  1. Copy bundle to EC2:"
echo "     scp $BUNDLE ec2-user@<your-ec2-ip>:~/"
echo ""
echo "  2. Copy your .env.local to EC2:"
echo "     scp .env.local ec2-user@<your-ec2-ip>:~/eventscale.env"
echo ""
echo "  3. SSH to EC2 and run installer:"
echo "     ssh ec2-user@<your-ec2-ip>"
echo "     bash scripts/prod-install.sh"
echo ""
