---
"@kilocode/cli": patch
"@kilocode/kilo-memory": patch
"kilo-code": patch
---

Rewrite a memory record in place when it is saved with the key or id of an existing record, so agents no longer see a stale rule next to its hidden correction. Remove the separate correct action from the agent tool, show legacy corrections first in the startup memory with a note that they override conflicting records, and report automatic saves that cannot tell which record to update as skipped instead of guessing.
