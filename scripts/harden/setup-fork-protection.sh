# The working branch's protection, for setup-fork.sh: whether "CI result" and "Sync quarantine"
# are required status checks there, whether deleting and force-pushing it are blocked, and
# which of the repository's rulesets target no branch at all. Read only: it sends GET requests
# and nothing else, and creates no protection, ruleset or environment. What is missing is
# reported as the owner's to set (protection_left), not as a failure.
#
# Sourced by setup-fork.sh after `repo`, `branch`, `err_file` and `why` exist. Plain bash, also
# on macOS's bash 3.2.

# The two checks: the job "CI result" in .github/workflows/ci.yml and STATUS_CONTEXT in
# sync-cooldown.sh (setup-fork.test.mjs holds these names to both).
PROTECTION_CHECKS="CI result
Sync quarantine"

protection_left=""
protection_line() { printf '  %-13s %s\n' "$1" "$2"; }
protection_todo() {
  protection_left="${protection_left}  - $1
"
}

# The --jq filters write `+` without spaces: setup-fork.test.mjs reads each logged call word
# by word, and a lone `+` would look like a forced refspec there.
protection_report() {
  local classic="" classic_read=0 classic_none=0 rules="" rules_read=0
  local checks="" deletion_blocked=0 force_blocked=0 unread=""

  # Classic branch protection. GitHub answers 404 "Branch not protected" when there is none;
  # reading it needs admin rights.
  # https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection
  if classic=$(gh api "repos/${repo}/branches/${branch}/protection" --jq '(([.required_status_checks.contexts[]?]+[.required_status_checks.checks[]?.context]) | unique[] | "check "+.), "deletions "+((.allow_deletions.enabled // false) | tostring), "force "+((.allow_force_pushes.enabled // false) | tostring)' 2> "$err_file"); then
    classic_read=1
    checks=$(printf '%s\n' "$classic" | sed -n 's/^check //p')
    printf '%s\n' "$classic" | grep -qx 'deletions false' && deletion_blocked=1
    printf '%s\n' "$classic" | grep -qx 'force false' && force_blocked=1
  elif grep -q 'Branch not protected' "$err_file"; then
    classic_none=1
  else
    unread="${unread}branch protection ($(why))
"
    protection_line "unread" "the branch protection of ${branch}: gh couldn't read it ($(why))"
  fi

  # The rules every active ruleset applies to the branch.
  # https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch
  if rules=$(gh api --paginate "repos/${repo}/rules/branches/${branch}?per_page=100" --jq '.[] | if .type == "required_status_checks" then (.parameters.required_status_checks[]?.context | "check "+.) else .type end' 2> "$err_file"); then
    rules_read=1
    checks="${checks}
$(printf '%s\n' "$rules" | sed -n 's/^check //p')"
    printf '%s\n' "$rules" | grep -qx 'deletion' && deletion_blocked=1
    printf '%s\n' "$rules" | grep -qx 'non_fast_forward' && force_blocked=1
  else
    unread="${unread}rulesets ($(why))
"
    protection_line "unread" "the rules that apply to ${branch}: gh couldn't read them ($(why))"
  fi

  # A sure "no" needs both sources read (no classic protection counts as read).
  local complete=0
  if [ "$rules_read" = 1 ] && { [ "$classic_read" = 1 ] || [ "$classic_none" = 1 ]; }; then complete=1; fi
  local missing_checks="" name
  while IFS= read -r name; do
    if printf '%s\n' "$checks" | grep -qxF "$name"; then
      protection_line "required" "\"${name}\" is a required status check on ${branch}"
    elif [ "$complete" = 1 ]; then
      protection_line "not required" "\"${name}\" is not a required status check on ${branch}"
      missing_checks="${missing_checks}${missing_checks:+ and }\"${name}\""
    else
      protection_line "unknown" "whether \"${name}\" is a required status check on ${branch}"
    fi
  done <<< "$PROTECTION_CHECKS"
  if [ -n "$missing_checks" ]; then
    protection_todo "Require ${missing_checks} on ${branch}: Settings > Branches > branch protection rule for ${branch} > Require status checks to pass before merging, or a ruleset under Settings > Rules > Rulesets with Require status checks to pass. Releases push straight to ${branch}: leave yourself the bypass (docs/codeharden-sync-cooldown.md, \"Requiring the status on the working branch\")."
  fi

  local what flag rule missing_blocks="" missing_what=""
  for what in deletion force; do
    if [ "$what" = deletion ]; then
      flag=$deletion_blocked rule="Restrict deletions" name="deleting ${branch}"
    else
      flag=$force_blocked rule="Block force pushes" name="force pushes to ${branch}"
    fi
    if [ "$flag" = 1 ]; then
      protection_line "blocked" "$name"
    elif [ "$complete" = 1 ]; then
      protection_line "not blocked" "$name"
      missing_blocks="${missing_blocks}${missing_blocks:+ and }${rule}"
      missing_what="${missing_what}${missing_what:+ and }${name}"
    else
      protection_line "unknown" "whether ${name} is blocked"
    fi
  done
  if [ -n "$missing_blocks" ]; then
    protection_todo "Block ${missing_what}: a ruleset under Settings > Rules > Rulesets targeting ${branch} with ${missing_blocks}, or Settings > Branches > branch protection rule for ${branch} (with Allow force pushes and Allow deletions left off)."
  fi

  # The repository's own branch rulesets, each read for its target branches: one whose
  # include list is empty applies to no branch, so whatever rules it has protect nothing.
  # Only an enforced one (`enforcement` active) is said to "protect nothing" and given a step:
  # one in evaluate or disabled mode enforces nothing wherever it points, so its state is named.
  # https://docs.github.com/en/rest/repos/rules#get-all-repository-rulesets
  # https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset (its `enforcement`)
  local ids id row count rest state rname empty=""
  if ids=$(gh api --paginate "repos/${repo}/rulesets?includes_parents=false&per_page=100" --jq '.[] | select(.target == "branch") | .id' 2> "$err_file"); then
    for id in $ids; do
      case "$id" in *[!0-9]*) continue ;; esac
      if row=$(gh api "repos/${repo}/rulesets/${id}" --jq '((.conditions.ref_name.include // []) | length | tostring)+" "+(.enforcement // "unknown")+" "+.name' 2> "$err_file"); then
        count="${row%% *}" rest="${row#* }"
        state="${rest%% *}" rname="${rest#* }"
        [ "$count" = 0 ] || continue
        if [ "$state" = active ]; then
          protection_line "no target" "the ruleset \"${rname}\" targets no branch, so it protects nothing"
          empty="${empty}${empty:+, }\"${rname}\""
        else
          protection_line "no target" "the ruleset \"${rname}\" targets no branch and is not enforced (${state})"
        fi
      else
        protection_line "unread" "the ruleset ${id}: gh couldn't read it ($(why))"
      fi
    done
  else
    protection_line "unread" "the rulesets of ${repo}: gh couldn't list them ($(why))"
  fi
  if [ -n "$empty" ]; then
    protection_todo "The ruleset ${empty} targets no branch: add ${branch} under Target branches (Settings > Rules > Rulesets), or delete it."
  fi

  if [ -n "$unread" ]; then
    protection_todo "Check the protection of ${branch} yourself (Settings > Branches and Settings > Rules > Rulesets): gh couldn't read $(printf '%s' "$unread" | tr '\n' ';' | sed 's/;$//; s/;/; /g'). Reading branch protection needs admin rights."
  fi
}
