# Sourced by Home Manager's Bash activation script.
oodiRecordService() {
    printf '%s\n' "$1" > "$oodiState/applied.new"
    mv -f "$oodiState/applied.new" "$oodiState/applied"
}

# Recognize the old module's PATH before replacing the installed plist.
oodiReadLegacyService() {
    local previous oldPath hash
    previous=$(cat "$oodiDir/service-definition")
    if [[ -n "$oodiLegacy" ]]; then
        oldPath=$(/usr/bin/plutil -extract EnvironmentVariables.PATH raw "$oodiPlist" 2>/dev/null || true)
        if [[ "$oldPath" =~ :(/nix/store/[^:]+-coreutils-[^:]+/bin): ]]; then
            hash=$(printf %s "${oodiLegacy/@coreutils@/${BASH_REMATCH[1]}}" | sha256sum)
            if [[ "$previous" == "${hash%% *}" ]]; then
                previous=$oodiDefinition
            fi
        fi
    fi
    oodiRecordService "$previous $(cat "$oodiDir/service-package" 2>/dev/null || true)"
}

oodiPrepareAgent() {
    local job root path
    oodiLoaded=false
    mkdir -p "$oodiState/roots"
    rm -f "$oodiState/pending"
    if ! job=$(/bin/launchctl print "$oodiTarget" 2>/dev/null); then
        return 0
    fi
    oodiLoaded=true
    if [[ ! -f "$oodiState/applied" && -f "$oodiDir/service-definition" ]]; then
        oodiReadLegacyService
    fi

    # A login may have replaced the loaded definition since the last switch.
    for root in "$oodiState/roots/"*; do
        if [[ -L "$root" && "$job" != *"/nix/store/${root##*/}"* ]]; then
            rm -f "$root"
        fi
    done
    if cmp -s "$oodiSource" "$oodiPlist"; then
        return 0
    fi

    # Pin the paths still used by launchd, even across multiple switches.
    while IFS= read -r path; do
        root="$oodiState/roots/${path##*/}"
        if [[ -e "$path" && ! -e "$root" ]]; then
            nix-store --realise "$path" --add-root "$root" >/dev/null
        fi
    done < <(grep -oE '/nix/store/[a-z0-9]{32}-[a-zA-Z0-9+._?=-]+' <<< "$job" | sort -u)

    # setupLaunchAgents skips a loaded agent with a matching plist.
    install -Dm444 -T "$oodiSource" "$oodiPlist.new"
    mv -f "$oodiPlist.new" "$oodiPlist"
}

oodiUpgradeAgent() {
    local applied job status=0
    applied=$(cat "$oodiState/applied" 2>/dev/null || true)
    if ! $oodiLoaded; then
        # Home Manager just bootstrapped the current generation.
        rm -f "$oodiState/roots/"*
        oodiRecordService "$oodiReceipt"
        return
    fi
    if [[ "$applied" == "$oodiReceipt" ]]; then
        return 0
    fi
    if [[ "${applied%% *}" == "$oodiDefinition" ]]; then
        # Use the configured profile even from another server's pane.
        env -u OODI_API_URL -u OODI_AUTH_TOKEN XDG_STATE_HOME="$oodiStateHome" "$@" || status=$?
        if [[ $status == 0 ]]; then
            oodiRecordService "$oodiReceipt"
            return
        elif [[ $status == 3 ]]; then
            warnEcho "oodi keeps running the old version; run 'oodi upgrade' to retry"
            return 0
        fi
        warnEcho "In-place oodi upgrade failed; restarting it"
    fi

    job="${oodiTarget##*/}.reload.$$"
    echo "$job" > "$oodiState/pending"
    /bin/launchctl submit -l "$job" -- /bin/sh -c "$oodiHelper" \
        oodi-reload "$job" "$$" "$oodiTarget" "$oodiPlist" "$oodiLog" "$oodiState" "$oodiReceipt"
    warnEcho "oodi will restart after activation; see $oodiLog"
}
