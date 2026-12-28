# Behavior-First Tests

Prefer tests that describe what callers can observe through a public interface.

Good tests:

- exercise the same seam a caller, command, hook, or user workflow uses;
- describe the behavior in the test name;
- assert outcomes, returned values, rendered state, emitted files, or documented side effects;
- survive internal refactors when behavior stays the same;
- keep each test focused on one behavior.

Avoid tests that mainly verify implementation mechanics:

- private methods or unexported helpers;
- call counts or call order between internal collaborators;
- internal data structures that callers cannot observe;
- snapshots of broad incidental output;
- database or file-system inspection when a public read path exists.

## Example

```text
GOOD: "create user makes the user retrievable by id"
  createUser(input)
  getUser(result.id) returns the created user's public fields

BAD: "create user calls userRepository.insert once"
  assert internal collaborator calls instead of observable behavior
```

## Keep the contract, not the history

- **Feature removal:** Probe the packed app once for retired commands and shortcuts. Keep package discovery coverage. Reserve a name permanently only if that is a continuing promise. A guest being unable to read private records is a lasting negative guarantee: test the denial.
- **Dependency behavior:** Leave parser grammar to the library. Test how our importer handles a malformed record, including whether it leaves partial writes.
- **Duplicated configuration:** Copying the current plugin list into a fixture makes every edit happen twice. Exercise discovery against the manifest; check specific required plugins independently when consumers rely on them.
- **Implementation mirror:** Repeating the production sorting algorithm can reproduce its bug. Give the public query tied inputs and assert the promised order.
- **Incidental prose:** Rewording guidance calls for a scenario walkthrough, not a phrase match. Check a required placeholder through actual interpolation. A walkthrough alone does not demonstrate agent compliance.
- **Artificial red:** If the repro already passes, check the inputs and environment. Do not break working code or assert a temporary value to manufacture failure. If a distinct risk still warrants coverage, explain what the passing test protects.

## Tactical internal tests

Internal unit tests are allowed when behavior-level coverage is impractical or would be dishonest. Use them for dense pure logic, legacy seams, or failure cases that cannot be reached through the public surface without brittle setup. State the rationale, and keep the public behavior test as the preferred target when the seam improves.
