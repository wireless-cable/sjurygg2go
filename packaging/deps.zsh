#!/usr/bin/env zsh
# Read-only dependency report: in-range updates, known advisories, newer pinned GitHub Actions.
# It changes no file. Run it from the repository root: npm run deps
emulate -L zsh
setopt pipefail
cd ${0:A:h}/..

print '== npm: outdated (in range)'
npm outdated --json 2>/dev/null | jq -r 'to_entries[] | select(.value.current != .value.wanted)
  | "\(.key) \(.value.current) -> \(.value.wanted)"'
print '== npm: newer than the pin in package.json'
npm outdated --json 2>/dev/null | jq -r 'to_entries[] | select(.value.wanted != .value.latest)
  | "\(.key) \(.value.wanted) -> \(.value.latest)"
    + (if (.value.wanted|split(".")[0]) != (.value.latest|split(".")[0]) then " (major)" else "" end)'
print '== npm: audit'
npm audit --json 2>/dev/null | jq -r '.vulnerabilities | to_entries[]
  | "\(.key) \(.value.severity) \(.value.range)"'

print '== cargo: in-range updates (dry run, the lock file stays)'
cargo update --dry-run --manifest-path host/Cargo.toml 2>&1 | grep -E '^ *(Updating|Adding|Removing) ' \
  | grep -v 'git repository\|crates.io index'
print '== cargo: advisories (OSV, crates.io packages of host/Cargo.lock)'
python3 -I - host/Cargo.lock <<'EOF' | curl -s -H 'Content-Type: application/json' --data-binary @- \
  https://api.osv.dev/v1/querybatch > ${TMPDIR:-/tmp}/sjurygg2go-osv.$$.json
import json, sys, tomllib
lock = tomllib.load(open(sys.argv[1], 'rb'))
pkgs = [p for p in lock['package'] if p.get('source', '').startswith('registry+')]
print(json.dumps({'queries': [{'package': {'name': p['name'], 'ecosystem': 'crates.io'},
                               'version': p['version']} for p in pkgs]}))
EOF
python3 -I - host/Cargo.lock ${TMPDIR:-/tmp}/sjurygg2go-osv.$$.json <<'EOF'
import json, sys, tomllib
lock = tomllib.load(open(sys.argv[1], 'rb'))
pkgs = [p for p in lock['package'] if p.get('source', '').startswith('registry+')]
res = json.load(open(sys.argv[2])).get('results', [])
for p, r in zip(pkgs, res):
    for v in r.get('vulns', []):
        print(f"{p['name']} {p['version']} {v['id']}")
EOF
rm -f ${TMPDIR:-/tmp}/sjurygg2go-osv.$$.json

print '== GitHub Actions: pinned SHA vs. the newest commit of the same tag series or branch'
grep -ho 'uses: [^ ]*@[0-9a-f]\{40\} # [^ ]*' .github/workflows/*.yml | sort -u | while read -r _ ref _ name; do
  repo=${ref%@*} sha=${ref#*@}
  if [[ $name == v[0-9]* ]]; then
    name=$(gh api repos/$repo/releases/latest -q .tag_name 2>/dev/null) || { print "$repo: no release"; continue }
  fi
  latest=$(gh api repos/$repo/commits/$name -q .sha 2>/dev/null) || { print "$repo: $name not found"; continue }
  [[ $latest == $sha ]] || print "$repo ${sha[1,7]} -> $name ${latest[1,7]}"
done
