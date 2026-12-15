# MCP tools: capture channels (Phase 5 part B)

Same rules as every tool: they run as the person behind the key, writes take `dry_run` (default true) and need the write scope, and
nothing here sends a message to a candidate. Approving a drafted reply is web app only. Detail: `docs/CAPTURE.md`.

## Health, ledger and replay

| Tool                    | Kind  | What it does                                                                                                                 |
| ----------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------- |
| `capture_dashboard`     | read  | Per channel status (ok, warning, error, off, not set up), last event, 24 hour counts, the lost-lead guard, Meta lead latency |
| `capture_events`        | read  | The ledger, newest first, filter by `channel` and `status`. Never contains contact details or the raw payload                |
| `capture_dead_letters`  | read  | Events that failed five times or can never succeed, with the plain reason                                                    |
| `capture_error_queue`   | read  | Failed events waiting for their next try                                                                                     |
| `capture_event_retry`   | write | Try one failed or dead event again                                                                                           |
| `capture_event_replay`  | write | Run a stored event again; a finished event is refused unless `force`; intake still never makes a second candidate            |
| `capture_replay_failed` | write | Retry every failed and dead event of a channel, optionally between `from` and `to`                                           |
| `capture_replay_raw`    | write | Feed a saved Meta or Gupshup webhook body back through the receiver; ids already seen are skipped                            |
| `capture_channel_get`   | read  | Settings of one channel and the addresses to paste into the provider (secrets are never shown)                               |
| `capture_channel_save`  | write | Merge settings into a channel: job, pool, Meta form maps, ads live flag, mailbox alias and staff domains                     |

## Jobs mailbox

| Tool                     | Kind  | What it does                                                                                                                     |
| ------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------- |
| `capture_mailbox_health` | read  | Can Magnet read the jobs mailbox (Microsoft 365 or Gmail)                                                                        |
| `capture_mailbox_poll`   | write | Read new mail now; the dry run only counts it                                                                                    |
| `capture_mailbox_push`   | write | Ask the provider to push new-mail notifications (Graph change notifications, Gmail Pub/Sub watch). Never returns the push secret |

## Meta Lead Ads

| Tool                     | Kind  | What it does                                                                                    |
| ------------------------ | ----- | ----------------------------------------------------------------------------------------------- |
| `capture_meta_health`    | read  | Token, webhook subscription, and whether leads arrive while ads are live                        |
| `capture_meta_forms`     | read  | The page's lead forms and whether each is mapped to a job                                       |
| `capture_meta_subscribe` | write | Subscribe the page to the `leadgen` webhook field                                               |
| `leads_meta_backfill`    | write | Pull leads per form since a time to recover missed webhooks; leads already received are skipped |

## LinkedIn

| Tool                         | Kind  | What it does                                                                                                       |
| ---------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------ |
| `capture_linkedin_status`    | read  | Which permissions are granted; comment capture says "Waiting for LinkedIn access" until LinkedIn grants the scope  |
| `capture_linkedin_share_kit` | read  | Ready to post text, tracked link, per-job apply address, QR and the share window link. Posts nothing               |
| `capture_linkedin_share`     | write | Post through the connector (needs the sharing permission); the dry run shows the exact post                        |
| `leads_linkedin_capture`     | write | Dry run of pasted comments of a personal post. Agents cannot save: consent is confirmed by a person in the web app |

## Paste capture, sheets and drafts

| Tool                    | Kind  | What it does                                                                                                             |
| ----------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------ |
| `capture_paste_preview` | read  | Shows what Magnet reads in pasted text; saves nothing                                                                    |
| `capture_paste`         | write | Dry run of pasted profiles, resumes or lines. No `consent_confirmed` argument: saving is a person's click in the web app |
| `capture_sheets_list`   | read  | Google Sheets and Excel Online syncs with their last result                                                              |
| `capture_sheet_create`  | write | Tie a sheet to a job: `import` rows as candidates or `export` a pipeline snapshot (no contact details)                   |
| `capture_sheet_update`  | write | Change mapping, tab, job, schedule or on/off                                                                             |
| `capture_sheet_delete`  | write | Remove a sync (candidates already imported stay)                                                                         |
| `capture_sheet_run`     | write | Run a sync now; the dry run reads the sheet and reports what it would do                                                 |
| `capture_drafts_list`   | read  | Replies Magnet drafted (WhatsApp consent prompt, "we got your CV", LinkedIn welcome). Approving needs the web app        |

## Connector actions

The capture connectors add generic `connector_<id>_<action>` tools (see `docs/mcp-tools/connectors.md`):
`connector_meta_list_forms`, `connector_meta_subscribe_page`, `connector_meta_backfill_leads`, `connector_meta_check_health`,
`connector_linkedin_share_post`, `connector_linkedin_read_comments`, `connector_gupshup_read_inbound_sample`,
`connector_google_sheets_read_rows`, `connector_excel_online_read_rows`, `connector_microsoft_365_poll_jobs_mailbox`,
`connector_google_workspace_poll_jobs_mailbox`.
