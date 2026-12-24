#!/usr/bin/env bash
# Tjek at Apples FoundationModels er linket svagt (#107).
#
#   scripts/check-weak-foundationmodels.sh [--kraev] <binær>...
#
# FoundationModels findes kun fra macOS 26. Featuren apple-fm skal stadig
# kunne starte på ældre macOS, hvor broen bare svarer "kræver macOS 26". Det
# kræver, at rammeværket står som LC_LOAD_WEAK_DYLIB i binæren: et
# LC_LOAD_DYLIB (stærkt) får dyld til at stoppe appen ved start under macOS 26.
# Se crates/tt-ai/build.rs.
#
# - En binær, der linker FoundationModels stærkt, er en fejl.
# - En binær uden FoundationModels er i orden (featuren er slået fra, SDK'et
#   har ikke rammeværket, eller binæren bruger ikke broen, så linkeren tog
#   den ikke med).
# - --kraev: mindst én af binærerne skal linke den (svagt). Ellers ville
#   tjekket kunne gå grønt uden at have set rammeværket.
#
# OTOOL kan pege på et andet værktøj (testene bruger en attrap).
set -euo pipefail

otool="${OTOOL:-otool}"
require=0
if [[ "${1:-}" == "--kraev" ]]; then
  require=1
  shift
fi
[[ $# -gt 0 ]] || { echo "brug: $0 [--kraev] <binær>..." >&2; exit 2; }

status=0
weak=0
for bin in "$@"; do
  [[ -f "$bin" ]] || { echo "FEJL: $bin findes ikke" >&2; status=1; continue; }
  # Load-kommandoer med FoundationModels.framework i navnet, som deres cmd.
  cmds="$("$otool" -l "$bin" | awk '
    $1 == "cmd" { cmd = $2 }
    $1 == "name" && $2 ~ /\/FoundationModels\.framework\// { print cmd }
  ')"
  if [[ -z "$cmds" ]]; then
    echo "ok: $bin linker ikke FoundationModels"
  elif grep -qvx LC_LOAD_WEAK_DYLIB <<<"$cmds"; then
    echo "FEJL: $bin linker FoundationModels stærkt ($(tr '\n' ' ' <<<"$cmds")); appen starter ikke under macOS 26" >&2
    status=1
  else
    echo "ok: $bin linker FoundationModels svagt"
    weak=$((weak + 1))
  fi
done
if [[ $require == 1 && $weak == 0 ]]; then
  echo "FEJL: ingen af binærerne linker FoundationModels (forventet svagt)" >&2
  status=1
fi
exit $status
