# Production server env vars (names only)

Compose (`docker-compose.prod.yml`) reads these from the shell that runs the deploy
and from `.env` next to the compose file. A shell export wins over `.env`.
The deploy workflow already exports the ones marked **GH secret**; they need no `.env` line
if the GitHub secret is set. Never write values in this file.

Required = the app or the stack breaks without it.

## Database and cache (compose interpolation)
| Name | Required | Purpose |
|---|---|---|
| POSTGRES_DB | yes | Database name (postgres container and DATABASE_URL). |
| POSTGRES_USER | yes | Database user; also used by `backup-database.sh`. |
| POSTGRES_PASSWORD | yes | Database password. |
| REDIS_PASSWORD | yes | Redis `--requirepass`; empty breaks Redis start. |

## Core backend
| Name | Required | Purpose |
|---|---|---|
| JWT_SECRET | yes | Access token secret, 32+ chars (startup check). |
| JWT_REFRESH_SECRET | yes | Refresh token secret, 32+ chars. |
| WEBHOOK_SECRET | yes | Inbound webhook secret, 32+ chars. |
| FRONTEND_URL | yes | CORS origin and links in emails. Prod: https://app.codadminpro.com. |
| CORS_ORIGIN | yes | Passed to the container; compose has no default. |
| PROVIDER_ENCRYPTION_KEY | yes | AES key for stored provider credentials. **GH secret.** Changing it breaks saved credentials. |
| PLATFORM_URL | no | Platform admin origin. Default https://platform.codadminpro.com. |
| LEGACY_FRONTEND_URL | no | Extra CORS origin for the old domain. |
| BACKEND_URL | no | Public API base for OAuth and callbacks. Default https://codadminpro.com. |
| METRICS_TOKEN | no | Header token for /metrics and /health/detailed. Unset = both answer 401. |
| SENTRY_DSN | no | Backend error tracking. **GH secret** (BACKEND_SENTRY_DSN). Empty = off. |
| SAAS_SIGNUP_ENABLED | no | `true` opens public tenant signup. Anything else = closed. Leave unset in production. Staging: always `true`, set in `docker-compose.staging.yml`. The frontend needs `VITE_SAAS_SIGNUP_ENABLED` to match (see "Not passed on purpose"). |

## Billing
| Name | Required | Purpose |
|---|---|---|
| PLATFORM_PAYSTACK_SECRET_KEY | yes (for SaaS billing) | Platform Paystack secret. **GH secret** (_PROD). |
| PLATFORM_PAYSTACK_PUBLIC_KEY | no | Passed to the container; the code does not read it today (public key comes from tenant config). **GH secret** (_PROD). |

## Email
| Name | Required | Purpose |
|---|---|---|
| RESEND_API_KEY | no | Resend key for tenant email. Empty = Resend off. |
| RESEND_FROM_EMAIL | no | From address for Resend and fallback for platform mail. |
| SENDGRID_API_KEY | no | SendGrid key (checked before Resend). |
| EMAIL_FROM | no | From address. Default noreply@codadminpro.com. |
| EMAIL_FROM_NAME | no | From name. Default COD Admin. |
| PLATFORM_EMAIL_PROVIDER | no | Platform mail provider. Default resend. |
| PLATFORM_EMAIL_API_KEY | no | Platform mail key. Empty = platform mail off (password reset, invites). |
| PLATFORM_EMAIL_FROM | no | Platform from address. Default no-reply@codadminpro.com. |
| PLATFORM_EMAIL_FROM_NAME | no | Platform from name. Default COD Admin. |
| PLATFORM_EMAIL_SMTP_HOST | no | SMTP host, only if provider is smtp. |
| PLATFORM_EMAIL_SMTP_PORT | no | SMTP port. |
| PLATFORM_EMAIL_SMTP_SECURE | no | `true` for TLS SMTP. |

## WhatsApp
| Name | Required | Purpose |
|---|---|---|
| WHATSAPP_APP_SECRET | yes | Verifies Meta webhook signatures. **GH secret.** |
| WHATSAPP_ACCESS_TOKEN | no | Platform-level fallback token; tenants normally store their own. |
| WHATSAPP_BUSINESS_ACCOUNT_ID | no | Fallback WABA id. |
| WHATSAPP_PHONE_NUMBER_ID | no | Fallback phone number id. |
| WHATSAPP_WEBHOOK_VERIFY_TOKEN | no | Fallback webhook verify token. |

## Meta Ads and SMS
| Name | Required | Purpose |
|---|---|---|
| META_APP_ID | no | Meta Login for Business app id. **GH secret.** |
| META_APP_SECRET | no | Meta app secret. **GH secret.** |
| META_ADS_CONFIG_ID | no | Meta Login configuration id. **GH secret.** |
| ARKESEL_CALLBACK_TOKEN | no | Token for Arkesel delivery callbacks. **GH secret.** Unset = callback always 401. |

## File storage (Cloudflare R2)
| Name | Required | Purpose |
|---|---|---|
| R2_ACCOUNT_ID | no | R2 account. Empty = local disk uploads. |
| R2_ACCESS_KEY_ID | no | R2 key id. |
| R2_SECRET_ACCESS_KEY | no | R2 secret. |
| R2_BUCKET | no | R2 bucket name. |
| R2_PUBLIC_URL | no | Public base URL of the bucket. |

## Tuning (all optional, code has defaults)
| Name | Required | Purpose |
|---|---|---|
| AUDIT_RETENTION_DAYS | no | Audit log retention. Default 400. |
| MESSAGE_LOG_RETENTION_DAYS | no | Message log retention. Default 90. |
| PENDING_CHECKOUT_RETENTION_HOURS | no | Pending checkout cleanup age. Default 24. |
| FINANCE_HEALTH_INLINE_MS | no | Ledger health inline wait. Default 30000. |
| LEDGER_EXPORT_JOB_LINES | no | Ledger export size that becomes a background job. Default 50000. |

## Entrypoint (first start on an empty database only)
| Name | Required | Purpose |
|---|---|---|
| ALLOW_ADMIN_AUTO_CREATE | no | Empty = false. Set `true` only to create the first admin on an empty DB; then DEFAULT_SEED_PASSWORD is required. |
| DEFAULT_SEED_PASSWORD | no | Password for that first admin. Required when ALLOW_ADMIN_AUTO_CREATE=true (the container stops without it). Irrelevant once users exist. |

## Not passed on purpose
- NODE_ENV, PORT, DATABASE_URL, REDIS_HOST, REDIS_PORT: set inside compose.
- LOG_LEVEL: in `.env.example` but no backend code reads it (logger level follows NODE_ENV). Not passed.
- COD_ADMIN_API_KEY: only the stand-alone MCP server process reads it, not the API container.
- ALLOW_DB_CLEANUP, LOAD_TEST_*, TEST_DB_PER_WORKER, JEST_WORKER_ID, BASE_URL, TOTAL_ORDERS, CONCURRENT_AGENTS, REQUEST_TIMEOUT_MS: seed, load-test and test scripts only.
- VITE_*: baked into the frontend image at build time. `frontend-ci.yml` sets `VITE_SAAS_SIGNUP_ENABLED=true` for the image from `develop` and leaves it empty for `main`. To open signup in production, both flags must change.

## Deploy script note
`BACKUP_DIR` (optional, default `./backups`) is read by `scripts/backup-database.sh`
and by the deploy script's backup check.
