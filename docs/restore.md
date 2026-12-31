# Bring Harbor's database back

A person does this, and only when the live database is lost or damaged. It never overwrites the live one.

1. In Cloudflare, open R2, then the bucket named in `harbor.config.env` as `BLOBS_S3_BUCKET`, then `backups/harbor/`. Download the newest file ending in `.dump` from before the damage.
2. In Neon, make a new, empty database on Postgres 18. Copy its direct address (pooling off).
3. On a computer with the Postgres 18 tools: `pg_restore --dbname="<the new address>" --no-owner --no-privileges --exit-on-error <file>.dump`
4. In GitHub, set the secrets `NEON_POOLED_URL` and `NEON_DIRECT_URL` to the new database. Hyperdrive must point at it too: change its address in Cloudflare.
5. Run **Deploy Harbor → both**. Open Harbor and read the newest messages. Everything after the copy's date is gone.

Not in the copy: files people attached (they are in the same bucket already), and Harbor's own notes on cards and sprints, which Cloudflare keeps in its Durable Objects with 30 days of point-in-time recovery.

## The nightly copy of #team

Every night after 02:00 Central, Harbor copies new and edited #team messages, word for word, into the same bucket under `room-record/` (one `.md` file per message; an edited one gets a second file ending `-v2`, never a replacement). It reads each file back before counting it, then compares counts. A person does this only if messages are lost:

1. In Cloudflare, open R2, the bucket named as `BLOBS_S3_BUCKET`, then `room-record/`. The files are named by date, message number and title.
2. Read the files you need. Nothing in this folder is private Space or direct-message text, and a message that held a key is not here (Harbor noted only the kind of key).
3. Post what is needed back in #team by hand. Harbor never writes these files back by itself.

`@LLD Agent status` has a "Room record:" line: the time, how many were copied and whether the counts match. "Storage refused the sign-in" means the `BLOBS_S3_*` keys are wrong; "storage not set up" means one is missing; "storage did not answer" means Cloudflare's storage could not be reached (it tries again in half an hour).
