#!/usr/bin/env bash
# Test af scripts/check-weak-foundationmodels.sh uden macOS: en attrap for
# otool udskriver "binæren", som her er et udsnit af `otool -l`.
set -euo pipefail
cd "$(dirname "$0")/.."
check="$PWD/scripts/check-weak-foundationmodels.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat > "$tmp/otool" <<'EOF'
#!/usr/bin/env bash
cat "$2"
EOF
chmod +x "$tmp/otool"
export OTOOL="$tmp/otool"

lc() { # cmd navn
  printf 'Load command 9\n          cmd %s\n      cmdsize 96\n         name %s (offset 24)\n' "$1" "$2"
}
fm=/System/Library/Frameworks/FoundationModels.framework/Versions/A/FoundationModels
fdn=/System/Library/Frameworks/Foundation.framework/Versions/C/Foundation
{ lc LC_LOAD_DYLIB "$fdn"; lc LC_LOAD_WEAK_DYLIB "$fm"; } > "$tmp/svag"
{ lc LC_LOAD_DYLIB "$fdn"; lc LC_LOAD_DYLIB "$fm"; } > "$tmp/staerk"
lc LC_LOAD_DYLIB "$fdn" > "$tmp/uden"

fails=0
expect() { # forventet-exit beskrivelse args...
  local want=$1 what=$2; shift 2
  local got=0
  "$check" "$@" >/dev/null 2>&1 || got=$?
  if [[ $got == "$want" ]]; then echo "ok: $what"; else echo "FEJL: $what (exit $got, ventede $want)"; fails=1; fi
}

expect 0 "svagt linket godtages" "$tmp/svag"
expect 1 "stærkt linket afvises" "$tmp/staerk"
expect 0 "uden FoundationModels godtages" "$tmp/uden"
expect 1 "uden FoundationModels afvises med --kraev" --kraev "$tmp/uden"
expect 0 "svagt linket godtages med --kraev" --kraev "$tmp/svag"
expect 0 "--kraev: én svag blandt binærer uden er nok" --kraev "$tmp/uden" "$tmp/svag"
expect 1 "--kraev: ingen svag blandt flere afvises" --kraev "$tmp/uden" "$tmp/uden"
expect 1 "én stærk blandt flere afviser" "$tmp/svag" "$tmp/staerk"
expect 1 "manglende fil afvises" "$tmp/findes-ikke"
# Foundation (uden "Models") må ikke forveksles med FoundationModels.
expect 0 "Foundation alene tæller ikke" "$tmp/uden"
exit $fails
