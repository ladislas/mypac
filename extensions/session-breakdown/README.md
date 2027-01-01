# Session Breakdown Extension

Registers `/session-breakdown` to summarize local Pi usage from JSONL files under the resolved Pi agent session directory. By default this is `~/.pi/agent/sessions`; `PI_CODING_AGENT_DIR`, `TAU_CODING_AGENT_DIR`, or another `*_CODING_AGENT_DIR` override is honored when set.

The default command output is a compact, colorized report with an overview table, cost insights, model/directory cost bars, an outlier diagnostic summary, and readable top-5 drill-down sections for expensive sessions, model efficiency, directory cost centers, and cache/context metrics when available. Git worktrees are grouped under their canonical repository in directory cost centers. Use `--no-color` to disable ANSI color in the report.

Use `lifetime` to scan **all** session files regardless of age and display an all-time totals report with relative insights comparing sub-ranges (7d, 30d, 90d) to the lifetime total:

```text
/session-breakdown lifetime
```

Lifetime mode scans the entire session tree — potentially years of files — so it may take a few seconds longer than the default. The report shows lifetime totals, avg cost/session, avg cost/day, relative insights (e.g. "last 30d = X% of lifetime spend"), and model/directory/session drill-downs over the full history.

Workflow categories use session filenames only: tokens such as `llat`, `lwot`, `grill`, `review`, or `triage` map to those categories; names containing implementation-ish words such as `feature`, `bugfix`, `fix`, `commit`, or `implementation` map to `implementation`; everything else is `other`.

## Local output and privacy

Both modes show a Pi notification in the TUI or RPC client. Print and JSON modes write the report to stderr, leaving stdout for Pi's normal output. Use `--no-color` in either mode. Treat terminal scrollback, RPC clients and captured stderr as private: the report includes costs, model names and abbreviated paths.

The command neither starts a model turn nor adds the report to conversation history. Identify expensive sessions by date, abbreviated ID and project, not by title. Missing or unrecognized IDs show as `unknown`. Even automatic names can contain prompt text, so the report omits all session names, prompt excerpts, replies and tool content. This is quantitative usage analysis ([#280](https://github.com/ladislas/mypac/issues/280)); reviewing conversation content requires an explicit, separate [`/pac-session-review`](https://github.com/ladislas/mypac/issues/82).

## Sessions saved before the fix

Older versions saved reports as `session-breakdown` custom messages. With the updated extension loaded, Pi filters those messages from ordinary model requests, including on resume. The original entries remain on disk and may still be visible in the UI or exports. Pi 1.12.0 summarizes outside the request filter, so the extension cancels compaction or branch summarization if the input includes a legacy report. You can navigate without summarizing.

**Start a fresh session if an old report may be sensitive.** Existing summaries, pasted copies and earlier replies can contain report text that no longer has a distinct message type. The extension cannot reliably remove those copies, undo earlier requests or protect replay with the extension disabled. Do not fork from or copy affected history into the fresh session.
