#!/usr/bin/env sh
set -eu

zero_oid="0000000000000000000000000000000000000000"

offending_commits_for_range() {
	range=$1
	log_output=$(git log --format='%H %s' "$range" -- 2>&1) || {
		printf 'Unable to inspect commits for range %s:\n%s\n' "$range" "$log_output" >&2
		exit 1
	}

	printf '%s\n' "$log_output" | grep '^[0-9a-f][0-9a-f]* fixup!' || true
}

check_pre_push() {
	offending_commits=""
	while read -r local_ref local_oid remote_ref remote_oid; do
		[ -n "${local_ref:-}" ] || continue
		[ "$remote_ref" = "refs/heads/main" ] || continue
		[ "$local_oid" != "$zero_oid" ] || continue

		if [ "$remote_oid" = "$zero_oid" ]; then
			range="$local_oid"
		else
			range="$remote_oid..$local_oid"
		fi

		commits=$(offending_commits_for_range "$range")
		if [ -n "$commits" ]; then
			offending_commits=${offending_commits}${commits}'
'
		fi
	done

	if [ -z "$offending_commits" ]; then
		exit 0
	fi

	cat >&2 <<EOF
Refusing to push fixup! commits to main.

Squash these commits before pushing, for example with:
  git rebase --autosquash main

Offending commits:
$offending_commits
EOF

	exit 1
}

check_merge_range() {
	commits=$(offending_commits_for_range "$1")
	if [ -n "$commits" ]; then
		printf 'Refusing to merge fixup! commits into main. Squash before retrying:\n%s\n' "$commits" >&2
		exit 1
	fi
}

case "${1:-}" in
	pre-push)
		check_pre_push
		;;
	commit-msg)
		merge_file=$(git rev-parse --git-path MERGE_HEAD)
		[ -f "$merge_file" ] || exit 0
		[ "$(git symbolic-ref --quiet HEAD)" = refs/heads/main ] || exit 0

		tips=$(cat "$merge_file")
		while IFS= read -r tip; do
			check_merge_range "HEAD..${tip:?Missing incoming commit in MERGE_HEAD}"
		done <<EOF
$tips
EOF
		;;
	worktrunk)
		if [ "${2:?Missing Worktrunk merge target}" = main ]; then
			check_merge_range "refs/heads/main..HEAD"
		fi
		;;
	*)
		echo "Usage: $0 commit-msg | worktrunk <target> | pre-push" >&2
		exit 2
		;;
esac

MISE_AUTO_INSTALL=false exec mise run pre-merge
