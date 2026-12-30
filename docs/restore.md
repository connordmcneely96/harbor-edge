# Bring Harbor's database back

A person does this, and only when the live database is lost or damaged. It never overwrites the live one.

1. In Cloudflare, open R2, then the bucket named in `harbor.config.env` as `BLOBS_S3_BUCKET`, then `backups/harbor/`. Download the newest file ending in `.dump` from before the damage.
2. In Neon, make a new, empty database on Postgres 18. Copy its direct address (pooling off).
3. On a computer with the Postgres 18 tools: `pg_restore --dbname="<the new address>" --no-owner --no-privileges --exit-on-error <file>.dump`
4. In GitHub, set the secrets `NEON_POOLED_URL` and `NEON_DIRECT_URL` to the new database. Hyperdrive must point at it too: change its address in Cloudflare.
5. Run **Deploy Harbor → both**. Open Harbor and read the newest messages. Everything after the copy's date is gone.

Not in the copy: files people attached (they are in the same bucket already), and Harbor's own notes on cards and sprints, which Cloudflare keeps in its Durable Objects with 30 days of point-in-time recovery.
