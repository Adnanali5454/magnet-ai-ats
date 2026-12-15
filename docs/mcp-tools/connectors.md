# MCP tools: connectors and webhooks

Write tools take `dry_run` (default `true`): they show what would happen. Set `dry_run: false` only after the person agrees. Magnet Admin only for changes; credentials are never returned.

| Tool                           | Scope         | What it does                                                                                                              |
| ------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `connectors_list`              | read          | Every connector with status, mode and last check.                                                                         |
| `connectors_get`               | read          | One connector: settings, which credentials are set, scopes, usage, masked recent logs.                                    |
| `connectors_test`              | read          | Runs the connection test and records the result.                                                                          |
| `connectors_set_enabled`       | write         | Switch a connector on or off (`dry_run` default true).                                                                    |
| `connector_<id>_<action>`      | read or write | Generated for every connector action (for example `connector_console_messaging_send_test`). Write actions take `dry_run`. |
| `webhooks_list_subscriptions`  | read          | Outbound webhook subscriptions and the event catalogue.                                                                   |
| `webhooks_create_subscription` | write         | Subscribe an https URL to events (`dry_run` default true). The signing secret is returned once.                           |
