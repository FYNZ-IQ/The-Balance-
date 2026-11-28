#!/usr/bin/env bash
# Nightly encrypted backup. Run from the case-files folder, e.g. with cron:
#   15 2 * * * cd /opt/balance/case-files && ./scripts/backup.sh >> backups/backup.log 2>&1
# Needs `age` (https://age-encryption.org) and BACKUP_RECIPIENT set to an age public key
# whose private key is kept OFF this server (for example printed and locked in the office safe).
set -euo pipefail
: "${BACKUP_RECIPIENT:?set BACKUP_RECIPIENT to an age public key}"
mkdir -p backups
stamp=$(date -u +%Y%m%dT%H%M%SZ)
out="backups/casefiles-${stamp}.sql.gz.age"
docker compose exec -T db pg_dump -U casefiles -d casefiles --no-owner \
  | gzip -9 | age -r "$BACKUP_RECIPIENT" > "$out"
echo "$(date -u) wrote $out ($(du -h "$out" | cut -f1))"
# Keep 30 days locally. Copy each file to the second location as well, e.g.:
#   rclone copy "$out" offsite:balance-backups/
find backups -name 'casefiles-*.sql.gz.age' -mtime +30 -delete
