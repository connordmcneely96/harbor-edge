#!/usr/bin/env bash
# One copy of Harbor's database, kept in our own private storage, and one restore to prove it (runway 40, test M09).
#   backup.sh dump <file>            copy the database at SOURCE_URL into <file>
#   backup.sh drill <file>           restore <file> into the empty database at DRILL_URL and compare every table
#   backup.sh store <file> <name>    put it in the bucket, keep the newest twelve
# The run's log is public: it says how many tables matched, never a name, a count of messages or an address.
set -euo pipefail
die() { echo "::error::$*"; exit 1; }
quiet() { "$@" 2>"$WORK/err" || { grep -oE 'extension "[a-z_0-9-]+" is not available|server version: [0-9.]+' "$WORK/err" | sort -u | head -3 >&2 || true; sed -E 's#postgres(ql)?://[^ "]*#<database>#g' "$WORK/err" | grep -oE '(FATAL|ERROR|error|aborting)[: ].{0,160}' | sed -E 's/"[^"]*"/<name>/g' | head -3 >&2; return 1; }; }
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

# "schema.table<TAB>rows", every table that holds data, counted in one read so they belong together.
counts() {
  local q
  q="$(psql "$1" -XAtq -v ON_ERROR_STOP=1 -c "select coalesce(string_agg(format('select %L, count(*) from %I.%I', schemaname||'.'||tablename, schemaname, tablename), ' union all ' order by schemaname, tablename), 'select null, 0 where false') from pg_tables where schemaname not in ('pg_catalog','information_schema')" 2>"$WORK/err")" || return 1
  psql "$1" -XAtq -F $'\t' -v ON_ERROR_STOP=1 -c "$q" 2>"$WORK/err" | LC_ALL=C sort
}
case "${1:-}" in
  dump)
    : "${SOURCE_URL:?}"; f="${2:?file}"
    counts "$SOURCE_URL" > "$WORK/before" || die "The database could not be read."
    quiet pg_dump "$SOURCE_URL" --format=custom --no-owner --no-privileges --file="$f" || die "The copy failed."
    counts "$SOURCE_URL" > "$WORK/after" || die "The database could not be read."
    [ -s "$WORK/before" ] || die "The database has no tables: that is not a backup."
    paste "$WORK/before" "$WORK/after" > "$f.counts" # people may write while it is copied, so the truth lies between the two
    echo "Copied: $(wc -l < "$WORK/before" | tr -d ' ') tables, $(du -h "$f" | cut -f1)."
    ;;
  drill)
    : "${DRILL_URL:?}"; f="${2:?file}"; [ -s "$f" ] && [ -s "$f.counts" ] || die "There is no copy to restore."
    [ "$(psql "$DRILL_URL" -XAtq -c "select count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')")" = 0 ] || die "The practice database isn't empty. Nothing was restored."
    quiet pg_restore --dbname="$DRILL_URL" --no-owner --no-privileges --exit-on-error "$f" || die "The copy could not be restored."
    counts "$DRILL_URL" > "$WORK/got" || die "The restored database could not be read."
    awk -F'\t' 'NR==FNR{got[$1]=$2; n++; next}
      { lo=$2<$4?$2:$4; hi=$2>$4?$2:$4; seen++; if (!($1 in got) || got[$1]<lo || got[$1]>hi) bad++ }
      END { if (seen==0 || bad>0 || n!=seen) { printf "::error::%d of %d tables do not match after the restore.\n", bad+(n!=seen), seen; exit 1 } printf "Restored: all %d tables match.\n", seen }' "$WORK/got" "$f.counts"
    ;;
  store)
    f="${2:?file}"; name="${3:?name}"; : "${S3_BUCKET:?}" "${S3_ENDPOINT:?}"; at="s3://$S3_BUCKET/backups/harbor"
    s3() { aws --endpoint-url "$S3_ENDPOINT" s3 "$@"; } # --only-show-errors goes on cp and rm; ls refuses it
    s3 cp --only-show-errors "$f" "$at/$name" || die "The copy could not be stored."
    s3 cp --only-show-errors "$at/$name" "$WORK/back" || die "The stored copy could not be read back."
    cmp -s "$f" "$WORK/back" || die "The stored copy is not the same as the one that was tested."
    s3 ls "$at/" | awk '{print $4}' | grep -E '^harbor-[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?\.dump$' | LC_ALL=C sort -r | tail -n +13 | while read -r old; do s3 rm --only-show-errors "$at/$old" || true; done
    echo "Stored and read back. The newest twelve are kept."
    ;;
  *) die "use: dump <file> | drill <file> | store <file> <name>" ;;
esac
