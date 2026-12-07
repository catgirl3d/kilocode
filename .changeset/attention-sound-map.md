---
"kilo-code": minor
---

Play custom sounds for task completion, builds, tests, typechecks, deploys, commits, pull request creation, background processes, automatic compaction, and subagent task completion or failure, with a per-event WAV map, a None choice that silences any event, an optional intro before voice-pack sounds, a bundled voice pack for every trigger and intro slot, a play button on every file in the dropdown, and separate switches for agent, task, and terminal sources. All sounds from subagent sessions stay silent, including commands, compaction, background processes, errors, questions, and permissions; a question or permission still appears as a notification. A subagent reports only through its own completion or failure sound. Add your own command rules in Settings → Notifications or with `kilo-code.new.attention.commandRules`, using the same pattern syntax as permission rules.
