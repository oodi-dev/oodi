#!/bin/bash
# Run from the checkout on macOS with nixpkgs and home-manager on NIX_PATH.
set -euo pipefail
test "$(uname)" = Darwin
dir=$(mktemp -d /private/tmp/oodi-launchd.XXXXXX)
label=dev.oodi.test.${dir##*.}
target=gui/$UID/$label
state=$dir/.local/state/home-manager/oodi
mkdir -p "$dir"/{bin,nix,src,Library/Logs,.local/share/oodi}
cp -L "${1:-target/debug/oodi}" "$dir/bin/oodi"
cp nix/{launchd.sh,test-launchd.nix} "$dir/nix"
cp src/reload-launchd.sh "$dir/src"
sed "s/com\.oodi-dev\.server/$label/g" nix/home-manager.nix > "$dir/nix/home-manager.nix"
cd "$dir"
echo "Testing $target in $dir"
trap 'launchctl bootout "$target" 2>/dev/null || true' EXIT
unset OODI_PANE_ID OODI_API_URL OODI_AUTH_TOKEN

build() {
    nix-build nix/test-launchd.nix -o "$1" --argstr variant "$1" --arg port "$2" \
        --argstr home "$dir" --argstr label "$label"
    if grep -q 'com\.oodi-dev\.server' "$1/switch"; then exit 1; fi
    if [[ "$1" != disabled ]]; then test -f "$1/LaunchAgents/$label.plist"; fi
}
cli() {
    HOME="$dir" XDG_STATE_HOME="$dir/.local/state" bin/oodi --profile launchd-test "$@"
}
pid() {
    launchctl print "$target" 2>/dev/null | awk '$1 == "pid" {print $3}'
}
unloaded() {
    ! launchctl print "$target" >/dev/null 2>&1
}
ready() {
    [[ -n $(pid) && $(pid) != "$old" && ! -e "$state/pending" ]] &&
        cli list-panes -a >/dev/null 2>&1
}
wait_for() {
    for _ in {1..150}; do
        if "$@"; then return; fi
        sleep 0.2
    done
    echo "Timed out waiting for $* in $dir" >&2
    exit 1
}
inside() {
    pane=$(cli list-panes -a -F '#{pane_id}' | head -1)
    cli send-keys -t "$pane" "$1" Enter
}
switch() {
    inside "$dir/$1/switch $dir/$1 > $dir/$1.log 2>&1"
    wait_for test -f "$1.finished"
}

port=$((49152 + RANDOM % 15000))
build first "$port"
build upgrade "$port"
build change "$((port+1))"
build refuse "$((port+1))"
build fail "$((port+1))"
build outside "$((port+2))"
build shellA "$((port+2))"
build shellB "$((port+2))"
build disabled "$port"
old=
first/switch "$dir/first"
wait_for ready
# Recreate the old module's separate markers.
read -r definition package < first/legacy
echo "$definition" > "$dir/.local/state/oodi/service-definition"
echo "$package" > "$dir/.local/state/oodi/service-package"
rm "$state/applied" "$state/installed"
ln -s "$dir/first" previous
old=$(pid)
inside "echo \$\$ > $dir/before"
switch upgrade
inside "echo \$\$ > $dir/after"
wait_for test -s after
cmp before after
test "$(pid)" = "$old"
test -L "$state/roots/"*-test-certificate-wrapper
test -L "$state/roots/"*-coreutils-*
grep -q '^upgrade$' attempts
DRY_RUN=1 change/switch "$dir/change"
cmp "Library/LaunchAgents/$label.plist" "upgrade/LaunchAgents/$label.plist"

inside "INTERRUPT=1 $dir/change/switch $dir/change || touch $dir/interrupted"
wait_for test -f interrupted
test "$(pid)" = "$old"
# Model nix-darwin doing more work after the user activation returns.
cat > activate <<'EOF'
#!/bin/bash
set -e
dir=${0%/*}
/bin/bash -c '"$1/change/switch" "$1/change"; exit $?' bash "$dir"
sleep 1
touch "$dir/system.finished"
EOF
inside "/bin/bash $dir/activate > $dir/change.log 2>&1"
wait_for test -f system.finished
wait_for ready
launchctl print "$target" | grep -- "--port $((port+1)) " >/dev/null
old=$(pid)
switch refuse
grep -q 'keeps running' refuse.log
test "$(pid)" = "$old"
switch fail
grep -q 'upgrade failed' fail.log
wait_for ready
old=$(pid)
outside/switch "$dir/outside"
wait_for ready
launchctl print "$target" | grep -- "--port $((port+2)) " >/dev/null
# Login can load a staged definition before an interrupted switch is
# retried. Old modules and foreign installers can replace it too.
plist="Library/LaunchAgents/$label.plist"
for installer in login rollback foreign; do
    old=$(pid)
    if [[ "$installer" == login ]]; then
        if INTERRUPT=1 change/switch "$dir/change"; then exit 1; fi
        cmp "$plist" "change/LaunchAgents/$label.plist"
    fi
    launchctl bootout "$target"
    wait_for unloaded
    if [[ "$installer" == rollback ]]; then
        cp -f "first/LaunchAgents/$label.plist" "$plist"
        ln -sfn "$dir/first" previous
        echo "$definition" > .local/state/oodi/service-definition
        echo "$package" > .local/state/oodi/service-package
    elif [[ "$installer" == foreign ]]; then
        cp -f "change/LaunchAgents/$label.plist" "$plist"
        ln -sfn "$dir/outside" previous
    fi
    launchctl bootstrap "gui/$UID" "$dir/$plist"
    wait_for ready
    old=$(pid)
    outside/switch "$dir/outside"
    wait_for ready
    launchctl print "$target" | grep -- "--port $((port+2)) " >/dev/null
done

old=$(pid)
shellA/switch "$dir/shellA"
wait_for ready
old=$(pid)
switch shellB
test "$(pid)" = "$old"
test -L "$state/roots/"*-bash
ln -sfn "$dir/shellB" previous
DRY_RUN=1 disabled/switch "$dir/disabled"
test "$(pid)" = "$old"
test -L "$state/roots/"*-bash
disabled/switch "$dir/disabled"
wait_for unloaded
test ! -e "$plist"
test ! -e "$state/applied"
test -z "$(ls -A "$state/roots")"
trap - EXIT
rm -rf "$dir"
echo "LaunchAgent switches passed"
