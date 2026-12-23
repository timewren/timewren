#!/usr/bin/env bash
# Måler Apples Foundation Models og llama.cpp på de samme spørgsmål og den samme
# maskine (#105), og skriver JSON-filer plus den Markdown-tabel, der hører til i
# docs/v1/RAPPORT-apple-fm.md. Kræver macOS 26 med Apple Intelligence slået til.
#
#   scripts/eval-ai-backends.sh <ud-mappe>
#
# Miljø:
#   TT_EVAL_BACKENDS  "apple local" (standard). "local" alene virker også på Linux.
#   TT_EVAL_MODEL     sti til GGUF-filen; ellers hentes standardmodellen (1,1 GB)
#                     til en midlertidig mappe og slettes igen.
#   TT_EVAL_MAX       højst N spørgsmål pr. sæt (kun til afprøvning af scriptet).
#
# Backends måles én ad gangen, så de ikke forstyrrer hinandens latens.
# Scriptet fejler, hvis en backend ikke kan bruges, eller hvis alle dens kald
# fejlede: så er der ingen måling at skrive i rapporten.
set -euo pipefail

out="${1:?brug: scripts/eval-ai-backends.sh <ud-mappe>}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
cd "$(dirname "$0")/.."

backends="${TT_EVAL_BACKENDS:-apple local}"
model="${TT_EVAL_MODEL:-}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

features="eval"
for b in $backends; do
  case "$b" in
    apple) features="$features,apple-fm" ;;
    local) features="$features,local-llm" ;;
    *) echo "ukendt backend: $b" >&2; exit 2 ;;
  esac
done

cargo build --release --locked -p tt-ai --features "$features" --bin tt-ai-eval
bin="${CARGO_TARGET_DIR:-target}/release/tt-ai-eval"

# Samme fil og kontrolsum som appens standardmodel (crates/tt-ai/src/models.rs).
fetch_model() {
  local file=qwen2.5-1.5b-instruct-q4_k_m.gguf
  local rev=91cad51170dc346986eccefdc2dd33a9da36ead9
  local sha=6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e
  model="$work/$file"
  echo "Henter $file ..."
  curl -fsSL --retry 3 -o "$model" \
    "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/$rev/$file"
  echo "$sha  $model" | shasum -a 256 -c - >/dev/null
}

measure() { # <backend> <sæt> <labelset> <max>
  local backend="$1" set="$2" labels="crates/tt-matcher/testdata/$3" max="${TT_EVAL_MAX:-$4}"
  local json
  if [ "$backend" = apple ]; then
    json="$out/apple-$set.json"
    "$bin" "$labels" --backend apple --max "$max" --json "$json"
  else
    json="$out/llama-$(uname -s | sed 's/Darwin/metal/;s/Linux/linux/')-$set.json"
    "$bin" "$labels" --backend local --model "$model" --max "$max" --json "$json"
  fi
  python3 - "$json" "$backend" "$set" >> "$work/rows" <<'PY'
import json, sys
path, backend, name = sys.argv[1:]
r = json.load(open(path, encoding="utf-8"))
if r["errors"] >= r["questions"]:
    sys.exit(f"{path}: alle {r['questions']} kald fejlede: {r['error_kinds']}")
pct = lambda x: f"{x * 100:.1f} %".replace(".", ",")
label = "Apple FM" if backend == "apple" else "llama.cpp"
print(f"| {name} ({r['questions']}) | {label} | {pct(r['client_accuracy'])} | "
      f"{pct(r['project_accuracy'])} | {pct(r['precision'])} | {r['p50_ms']} ms | "
      f"{r['p95_ms']} ms | {r['peak_rss_mb']:.0f} MB | {r['errors']} |")
PY
}

for b in $backends; do
  if [ "$b" = local ] && [ -z "$model" ]; then fetch_model; fi
  measure "$b" v1 syntetisk.json 16
  measure "$b" v2 syntetisk-v2.json 60
  measure "$b" v3 syntetisk-v3.json 45
done

{
  echo "Målt $(date +%Y-%m-%d) på $(sysctl -n machdep.cpu.brand_string 2>/dev/null || uname -m), $(uname -s) $(sw_vers -productVersion 2>/dev/null || uname -r), commit $(git rev-parse --short HEAD)."
  echo
  echo "| Sæt | Backend | Kunde-træf | Projekt-træf | Præcision | p50 | p95 | Højeste RSS | Fejl |"
  echo "|-----|---------|-----------:|-------------:|----------:|----:|----:|------------:|-----:|"
  cat "$work/rows"
} | tee "$out/tabel.md"
