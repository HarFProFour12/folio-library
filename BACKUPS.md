# Back up and restore the library

Use PostgreSQL client utilities at least as new as the source database's major version. Use the Neon **direct** host for these operations. Prefer a PostgreSQL service definition and a credentials file with mode `0600` so passwords stay out of shell history. The examples use libpq service names called `folio_source` and `folio_restore`. Configure these in `~/.pg_service.conf` with the corresponding host, port, database name, user and TLS mode, and put passwords in `~/.pgpass`. For Neon use `sslmode=verify-full` and a trusted root certificate configuration.

## Create a backup

```sh
umask 077
pg_dump --dbname='service=folio_source' \
  --format=custom --no-owner --no-privileges \
  --exclude-table-data=public.sessions \
  --exclude-table-data=public.login_grants \
  --exclude-table-data=public.login_limits \
  --file="folio-$(date +%F).dump"
```

The dump captures one consistent snapshot including covers, copies, loans, account password hashes and migration history. The three excluded tables retain their definitions. Temporary credentials and rate-limit counters start empty after restore. Store the dump in encrypted storage with narrowly scoped access because it contains borrower names and staff password hashes.

Use `pg_restore --list folio-YYYY-MM-DD.dump` to check that the archive can be read. Periodically restore a backup into an isolated empty database for a stronger check.

## Restore into a fresh database

1. Create an empty database or isolated Neon branch with an empty target database. Configure `folio_restore` for that target. Use a login that can create objects in its `public` schema.
2. Restore the dump and stop on errors:

   ```sh
   pg_restore --dbname='service=folio_restore' \
     --no-owner --no-privileges --exit-on-error --single-transaction \
     folio-YYYY-MM-DD.dump
   ```

3. Run `npm run migrate` with the restored database's direct URL to apply any newer migration. Compare sample copy codes and open loans with the expected snapshot, verify the latest archive and loan dates, and confirm administrator sign-in against an API pointed at this database.
4. For a live cutover, pause desk activity first. If the old database is healthy and has newer records you want to keep, take a final dump and repeat the restore into another fresh database. Switch Render's `DATABASE_URL` to the restored database's direct URL and redeploy the API. Have staff sign in again and check that inventory and loan history load before resuming desk activity. Keep the previous database until the cutover is verified.
