---
"kilo-code": patch
---

Finish deleting or creating a session, resuming, undoing a compaction, and saving settings when the connection to the CLI drops for a moment in the middle, instead of failing with "Cannot read properties of null". Keep the connection open after a single slow health check.
