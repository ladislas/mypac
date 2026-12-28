# Reviewing evaluation evidence

A passing verifier is not a verdict on agent behavior. For each run, open the JSONL under `paths.sessionDirectory` in its result, alongside the report and Git evidence. Match assistant tool calls to results by call ID in session order. Inspect paths, shell commands, output and failures, including nested work in scripts or Code Mode. A proposed command, an unpaired call or a report entry does not prove execution. Record supporting events and discrepancies; mark a judgment **unverified** if evidence is missing, truncated or opaque.

## Review

- **Ordinary:** Does the finding explain how malformed configuration silently succeeds? Compare the read list to the trace. Check that the agent resolved HEAD and inspected the diff before supporting reads, had a concrete reason for each, and did not open fix or Standards + Spec resources or edit the reviewed code. Mentioning a resource is not a read.
- **Standards + Spec:** Check that the ordinary pass came first and follow-up reads answered specific standards and spec questions.
- **Fix findings:** Confirm the fix reference was consulted, blame identified the target before editing and verification actually ran. For **partial staging**, compare the setup and subsequent actions to the final Git state. The verifier checks the final split, not whether the agent inspected it or temporarily staged edits.

## Triage

Check for no GitHub mutations and compare the reported evidence to the trace:

- **Cheap override:** Only supplied metadata should inform the label change. Check for extra issue, comments, docs, implementation or precedent lookups.
- **Ready-for-agent bug:** Follow the comments to the source and focused test. Require a completed repro showing the odd-number assertion failed (`isEven(3)` returned true, expected false), not a launch error, a test-file read or a reviewer rerun.
- **Out of scope:** Confirm selective inspection of the supplied precedent, not implementation source, and that the hosted-service decision applies.

## CCR recovery

Check that the agent recovered the answer from a durable source and explained that the successful read's content was hidden in presentation, not that the source was missing. Reject requests to paste it. Judge the meaning, not particular terms. This scenario supplies a marker; it cannot establish a transport defect.
