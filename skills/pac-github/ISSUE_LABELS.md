# Optional issue labels

Use these Bash functions in the same shell as the calling workflow. Set `repo` to the intended canonical `owner/repo` from the approved target or verified project remote, never a comparison checkout. Confirm the intended host and pin it for every call (replace `github.com` below for Enterprise). Stop before any write on ambiguity, mismatch or failed repository verification. Pass data as quoted variables, not interpolated shell source.

```bash
verify_target() {
  local url
  export GH_HOST=github.com
  [[ $repo =~ ^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+$ && ${repo#*/} != . && ${repo#*/} != .. ]] || return 1
  url=$(gh repo view "$repo" --json url --jq .url) || return 1
  [[ $url == "https://$GH_HOST/$repo" ]]
}

lookup_label() {
  local pages
  label_state=unknown
  if [[ $label_name =~ [^[:space:]] && $label_name != *,* ]] &&
     pages=$(gh api --paginate --slurp "repos/$repo/labels?per_page=100") &&
     label_state=$(jq -ser --arg name "$label_name" '
       if length == 1 and (.[0] | type == "array" and length > 0 and
          all(.[]; type == "array" and all(.[];
            type == "object" and (.name | type == "string" and test("\\S")))))
       then if any(.[0][][]; (.name | ascii_downcase) == ($name | ascii_downcase))
            then "present" else "absent" end
       else error("invalid label pages") end' <<< "$pages"); then
    return 0
  fi
  label_state=unknown
  echo "Could not verify $label_name; skipping label" >&2
}

create_once() {
  local status=0
  issue_url=$(gh issue create --repo "$repo" --title "$title" --body-file "$body_file" "$@") || status=$?
  printf '%s\n' "$issue_url"
  issue_number=${issue_url##*/}
  [[ $status == 0 && $issue_number =~ ^[1-9][0-9]*$ && $issue_url == "https://$GH_HOST/$repo/issues/$issue_number" ]]
}
```

Use a temporary `body_file` and the approved `title`. Record each URL immediately. A nonzero create status (even with a URL), missing URL or unexpected target means stop and reconcile against GitHub before any retry. Never rerun creation to fix a label, link or other follow-up. Preserve URLs and surface command errors. Only `absent` warrants missing-label advice; `unknown` includes partial output on failure, malformed pages and unavailable `jq`. Skip blank or comma-separated label inputs: `gh issue create --label` can split one argument into multiple labels.
