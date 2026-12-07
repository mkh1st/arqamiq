# ArqamiQ — Production Recovery, Capacity Envelope & Monitoring Runbook

> Last updated: 2026-12-04 (P13-S07)

## 1. Approved v1 Launch Envelope & Recovery Targets (`D20`)

| Metric | Target | Enforcement / Measurement |
|---|---|---|
| Tenant scale | `<= 100` active institutions | Cursor-batched nightly integrity scan (`50` tenants/batch) |
| Entry volume | `<= 10,000` posted entries / tenant / year | Date-bounded reports (`<= 366` days custom span), chunked cash-book hydration (`500` IDs) |
| Report & export latency | `p95 < 2s` | Measured locally on 10,000-entry SQLite fixture; staging Turso p95 pending |
| Database RPO | `<= 24h` (Turso point-in-time / daily snapshot) | Isolated restore rehearsal required before launch |
| Service RTO | `<= 4h` | Turso restore + R2 verification + Vercel rollback |
| Mobile LCP budget | `< 2.5s` on mid-range Android 4G | Local 360px Chrome baseline green; real-device Android 4G pending |

---

## 2. Nightly Integrity Cron Monitoring (`D21`)

- **Schedule**: `0 20 * * *` (20:00 UTC / 02:00 Asia/Dhaka) in `vercel.json` → `GET /api/cron/integrity` with `Authorization: Bearer <CRON_SECRET>`.
- **Time budget & resume**: `handleIntegrityCron` enforces a `45,000 ms` execution budget per invocation and stops cleanly between 50-tenant batches, recording `status = 'partial'` and `last_cursor` in `integrity_runs`. Resume via `GET /api/cron/integrity?cursor=<last_cursor>` with Bearer `CRON_SECRET`.
- **In-app heartbeat**: `/[locale]/admin/health` renders `cron-health-card` from `integrity_runs`:
  - `ok`: latest run `completed` within the last `26` hours.
  - `missed`: no completed run within `26` hours.
  - `partial`: latest run stopped at `maxDurationMs` and requires cursor resume.
  - `failed`: latest run exited at `database` or `scan` stage.
- **External log-drain alert rule (Platform Ops owner)**:
  - Monitor structured JSON logs emitted by `/api/cron/integrity`:
    - `cron.integrity.started` (`runId`, `method`, `startedAt`)
    - `cron.integrity.completed` (`runId`, `completed`, `nextCursor`, `scannedTenants`, `alertsCreated`, `durationMs`)
    - `cron.integrity.failed` (`runId`, `stage`, `durationMs`)
  - Alert immediately if:
    1. Any `cron.integrity.failed` event appears.
    2. Any `cron.integrity.completed` event has `completed: false`.
    3. No `cron.integrity.completed` event for `method: "GET"` arrives by `20:30 UTC` daily.

---

## 3. Database Migration & Rollback Procedure

1. **Migrations are forward-only**: `src/db/migrate.ts` runs `drizzle/*.sql` inside `drizzle-orm/libsql/migrator` and re-applies `src/db/triggers.sql` (`DROP TRIGGER IF EXISTS` + `CREATE TRIGGER`).
2. **Interrupted migration recovery**: Re-run `npm run db:migrate` against the target Turso DB; SQLite DDL + `triggers.sql` re-application is idempotent and preserves posted entries and immutable guards.
3. **Vercel application rollback**: Rolling back a Vercel deployment reverts application code **only**; it does **not** revert schema migrations or data writes. Before deploying a schema migration, ensure the previous app release remains compatible or take a Turso checkpoint first.

---

## 4. Turso Point-in-Time Restore Drill (Isolated Target)

Rehearse on a staging database seeded with synthetic data. Use separate credentials for the source staging database and the restore target, and verify the application is pointing to staging before writing fixtures.
1. Record the expected balance, receipt and attachment counts, capture timestamp `T`, and post another staging entry after `T`. Restore the staging source into a new Turso database. [Turso point-in-time recovery](https://docs.turso.tech/features/point-in-time-recovery)
   ```bash
   turso db create arqamiq-restore-check --from-db <staging-db> --timestamp "<ISO-UTC>"
   ```
2. Point an isolated verification shell (with `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` for `arqamiq-restore-check` only) and verify:
   - `npm run db:migrate` completes without weakening triggers.
   - Run `runIntegrityChecks` (`POST /api/cron/integrity` on staging or script) → `alertsCreated === 0`, `completed === true`.
   - Spot-check `v_fund_balances`, latest `receipts`, and `attachments` counts against expected pre-incident state.
   - Confirm the entry posted after `T` is absent from the restore.
3. Switch only the isolated staging deployment to the restored database and record elapsed recovery time. Switching production during a real incident requires separate approval.

---

## 5. Cloudflare R2 Attachment Reference Recovery

1. **Key format**: `${tenantId}/${yyyy}/${mm}/${ulid}.webp` (or `.jpg`/`.png`/`.pdf`).
2. **Post-restore verification**:
   - After a Turso restore to timestamp `T`, compare `attachments.r2_key` rows in the restored DB against objects present in the R2 bucket (`HeadObject` / `ListObjectsV2` prefix scan).
   - Objects uploaded *after* `T` may exist in R2 as unreferenced blobs (harmless).
   - Rows in `attachments` whose R2 key returns `404` indicate R2 deletion or drift. Restore the object from the backup bucket under its original key and verify its bytes and MIME type. If the backup is missing, mark the affected vouchers for staff re-upload.
3. **Backup retention**: Keep attachment copies in a separate private backup bucket and verify that the latest recoverable copy meets `RPO <= 24h`. R2 does not implement S3 bucket versioning. Bucket locks can protect retained copies from deletion or overwrite. [R2 S3 compatibility](https://developers.cloudflare.com/r2/api/s3/api/) · [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)

---

## 6. Real-Device Android 4G Measurement Checklist (Pending Live Staging)

1. Connect a mid-range Android test phone via USB (`adb devices`) on a real Bangladesh 4G cellular connection (or Chrome DevTools Remote Debugging over USB).
2. Open the deployed HTTPS staging origin (`/` → `/bn/t/[slug]` dashboard and `/bn/t/[slug]/entry`).
3. Capture Web Vitals / Performance trace (`LCP`, `INP`, transfer size) and confirm `LCP < 2.5s`.
4. Test offline fallback page, receipt PDF download (`< 60 KB`), WhatsApp share intent, and loss-of-response idempotent retry.
