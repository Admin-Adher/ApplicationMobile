#!/bin/bash
# Runs strictly on a Mac with a local Xcode and an installed iOS simulator runtime.
set -euo pipefail
[[ "$(uname -s)" == Darwin ]] || { echo "macOS and an installed iOS simulator are required." >&2; exit 1; }
base="$(cd "$(dirname "$0")" && pwd)"
root="${1:-$base/..}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/bt-check.XXXXXXXX")"
udid=""
finish() {
  rm -rf -- "$tmp"
  if [[ -n "$udid" ]]; then
    xcrun simctl shutdown "$udid" >/dev/null 2>&1 || true
    xcrun simctl delete "$udid" >/dev/null || { echo "Could not delete test simulator." >&2; exit 1; }
  fi
}
trap finish EXIT
trap 'exit 1' INT TERM
node "$base/build.mjs" "$root" "$tmp/output"
xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 -framework AppKit -framework WebKit "$base/main.swift" -o "$tmp/mac"
"$tmp/mac" "$tmp/output/index.html"

# Use a fresh simulator only. Never boot, install on or reset an existing device.
app="$tmp/Probe.app"
mkdir "$app"
cp "$tmp/output/index.html" "$app/"
python3 - "$app/Info.plist" <<'PY'
import plistlib,sys
with open(sys.argv[1],"wb") as target:
    plistlib.dump(dict(CFBundleIdentifier="invalid.synthetic.PlanProbe", CFBundleName="Probe",
        CFBundleDisplayName="Probe", CFBundleExecutable="Probe", CFBundlePackageType="APPL",
        CFBundleInfoDictionaryVersion="6.0", CFBundleVersion="1", CFBundleShortVersionString="1.0",
        CFBundleSupportedPlatforms=["iPhoneSimulator"], MinimumOSVersion="17.0",
        LSRequiresIPhoneOS=True, UIDeviceFamily=[1], UILaunchScreen={}),target)
PY
xcrun --sdk iphonesimulator swiftc -parse-as-library -swift-version 5 -target "$(uname -m)-apple-ios17.0-simulator" \
  -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -framework UIKit -framework WebKit \
  "$base/main.swift" -o "$app/Probe"
pair="$(python3 - <<'PY'
import json,subprocess
runtimes=json.loads(subprocess.check_output(["xcrun","simctl","list","runtimes","-j"]))["runtimes"]
def version(item): return tuple(int(p) for p in item["version"].split("."))
ios=[r for r in runtimes if r.get("isAvailable") and ".iOS-" in r["identifier"] and version(r)>=(17,)]
for r in sorted(ios,key=version,reverse=True):
    types=[d["identifier"] for d in r.get("supportedDeviceTypes",[]) if d["name"].startswith("iPhone")]
    if not types:
        devices=json.loads(subprocess.check_output(["xcrun","simctl","list","devices","available","-j"]))["devices"]
        types=[d["deviceTypeIdentifier"] for d in devices.get(r["identifier"],[]) if d["name"].startswith("iPhone") and d.get("deviceTypeIdentifier")]
    if types:
        print(types[0],r["identifier"])
        break
else:
    raise SystemExit("No installed compatible iPhone runtime")
PY
)"
read -r device runtime <<<"$pair"
udid="$(xcrun simctl create "SyntheticPlan-$RANDOM" "$device" "$runtime")"
[[ "$udid" =~ ^[0-9A-Fa-f-]{36}$ ]]
xcrun simctl bootstatus "$udid" -b >"$tmp/boot.log"
xcrun simctl install "$udid" "$app"
xcrun simctl launch "$udid" invalid.synthetic.PlanProbe >/dev/null
folder="$(xcrun simctl get_app_container "$udid" invalid.synthetic.PlanProbe data)"
for ((n=0;n<65;n++)); do
  if [[ -s "$folder/Documents/probe.txt" ]]; then
    [[ "$(cat "$folder/Documents/probe.txt")" == PASS_IOS ]]
    echo "PASS_IOS ($runtime)"
    exit 0
  fi
  sleep 1
done
echo "Simulator timed out." >&2
exit 1
