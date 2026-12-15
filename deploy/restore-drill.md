# Restore drill

Do this once before go-live and after any change to the backup scripts. It proves a backup can be decrypted and restored. It runs on the
owner's laptop with a throwaway database. Never restore into the production database, and never print or paste backup contents.

1. Copy the three files of one backup from the host to the laptop: `pre-deploy-<stamp>.sql.gz.enc`, `.sql.gz.key.enc` and `.sql.gz.enc.sha256`.
2. Verify the checksum: `shasum -a 256 -c pre-deploy-<stamp>.sql.gz.enc.sha256`.
3. Start a throwaway database: `docker run -d --name magnet_drill -e POSTGRES_PASSWORD=drill -p 127.0.0.1:5439:5432 pgvector/pgvector:pg16`.
4. Create the database: `docker exec magnet_drill createdb -U postgres magnet_drill`.
5. Decrypt and restore (the private key never leaves the laptop):
   `deploy/backup-decrypt.sh -p ~/magnet-backup-private.pem pre-deploy-<stamp>.sql.gz.enc - | gunzip | docker exec -i magnet_drill psql -U postgres -d magnet_drill -v ON_ERROR_STOP=1`
6. Check the data: `docker exec magnet_drill psql -U postgres -d magnet_drill -c "select count(*) from users"` and the same for `settings` and `audit_log`.
   Settings with `is_secret` stay encrypted; they only open with the production `APP_ENCRYPTION_KEY`.
7. Optional: point a local Magnet at it (`DATABASE_URL=postgres://postgres:drill@localhost:5439/magnet_drill npm run dev`) and sign in.
8. Tear down: `docker rm -f magnet_drill`. Delete the decrypted copies and the downloaded files.
9. Write the date, the backup file name, the row counts and who did it in the restore drill log in your operations log.

Pass mark: the restore finishes without errors and the row counts look right. Time it; the number goes in the runbook.
