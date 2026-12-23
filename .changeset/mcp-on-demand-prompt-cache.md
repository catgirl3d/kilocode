---
"@kilocode/cli": patch
"kilo-code": patch
---

Keep the model's prompt cache when an on-demand MCP server is connected or disconnected. The agent now calls the server's tools through the `mcp` tool, with the same per-tool permissions as before.
