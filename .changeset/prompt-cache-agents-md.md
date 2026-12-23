---
"kilo-code": patch
---

Keep the prompt cache when `AGENTS.md` or another instruction file changes during a chat, so a long conversation is not re-read at full price after a rebase or an edit. The agent is told that the file changed and reads it again when needed.
