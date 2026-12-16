# Run by launchctl submit, outside the service's process group and PTYs.
set -eu
job=$1
caller=$2
target=$3
plist=$4
log=$5
state=${6-}
receipt=${7-}

# Submitted jobs are KeepAlive by default.
trap '/bin/launchctl remove "$job"' EXIT
exec >>"$log" 2>&1
echo "$(/bin/date) Waiting for $caller before reloading $target"
# The outer nix-darwin activation belongs to root.
while /bin/ps -p "$caller" -o pid= >/dev/null; do /bin/sleep 0.2; done

# A later switch may have superseded this request.
if [ -n "$state" ] && [ "$(cat "$state/pending" 2>/dev/null)" != "$job" ]; then
    echo "Reload superseded"
    exit 0
fi
/usr/bin/plutil -lint "$plist"
if [ "$(/usr/bin/sw_vers -productVersion | cut -d. -f1)" -ge 26 ]; then
    /bin/launchctl bootout --wait "$target" || :
else
    /bin/launchctl bootout "$target" || :
    /bin/sleep 1
fi
/bin/launchctl enable "$target" || :
for delay in 0 1 2 3 5 8; do
    /bin/sleep "$delay"
    if /bin/launchctl bootstrap "${target%/*}" "$plist"; then
        echo "$(/bin/date) Bootstrapped $target"
        if [ -n "$state" ]; then
            printf '%s\n' "$receipt" > "$state/$job"
            mv -f "$state/$job" "$state/applied"
            rm -f "$state/pending" "$state/roots/"*
        fi
        exit 0
    fi
done
echo "$(/bin/date) Failed to bootstrap $target"
exit 1
