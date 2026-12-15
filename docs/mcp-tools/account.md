# MCP tools: account

Endpoint `/mcp` (Streamable HTTP). Send `Authorization: Bearer <API key>` (create one in Settings > Developer). Scopes: `magnet:read` for read keys, `magnet:write` for read and write keys. Every tool runs as the person behind the key.

| Tool            | Scope | What it does                                                                                    |
| --------------- | ----- | ----------------------------------------------------------------------------------------------- |
| `magnet_whoami` | read  | Which person, roles, workspace and key this connection uses. Start here.                        |
| `api_keys_info` | read  | Lists API keys (name, prefix, scopes, last used, revoked). Never key values. Magnet Admin only. |
