# Sourced by Home Manager's Bash activation script.
oodiRecordService() {
    printf '%s\n' "$1" > "$oodiState/applied.new"
    mv -f "$oodiState/applied.new" "$oodiState/applied"
}

# Reconstruct the old module's hash with the installed store paths.
oodiReadLegacyService() {
    local previous oldPath hash legacy=$oodiLegacy
    previous=$(cat "$oodiDir/service-definition")
    oldPath=$(/usr/bin/plutil -extract EnvironmentVariables.PATH raw "$oodiPlist" 2>/dev/null || true)
    if [[ "$oldPath" =~ :(/nix/store/[^:]+-coreutils-[^:]+/bin): ]]; then
        legacy=${legacy/@coreutils@/${BASH_REMATCH[1]}}
    fi
    oldPath=$(/usr/bin/plutil -extract EnvironmentVariables.SHELL raw "$oodiPlist" 2>/dev/null || true)
    if [[ "$oldPath" =~ ^/nix/store/([a-z0-9]{32})- ]]; then
        legacy=${legacy/@envHash@/${BASH_REMATCH[1]}}
    fi
    oldPath=$(/usr/bin/plutil -extract ProgramArguments.2 raw "$oodiPlist" 2>/dev/null || true)
    if [[ "$oldPath" =~ --shell[[:space:]]+/nix/store/([a-z0-9]{32})- ]]; then
        legacy=${legacy/@shellHash@/${BASH_REMATCH[1]}}
    fi
    hash=$(printf %s "$legacy" | sha256sum)
    if [[ "$previous" == "${hash%% *}" ]]; then
        previous=$oodiDefinition
    fi
    printf '%s %s\n' "$previous" "$(cat "$oodiDir/service-package" 2>/dev/null || true)"
}

# An old-generation switch can replace just the package, leaving the
# plist identical. Include its markers in the fingerprint too.
oodiFingerprint() {
    {
        cat "$oodiPlist"
        if [[ -f "$oodiDir/service-package" ]]; then cat "$oodiDir/service-package"; fi
        if [[ -f "$oodiDir/service-definition" ]]; then cat "$oodiDir/service-definition"; fi
    } | sha256sum
}

oodiRecordPlist() {
    oodiFingerprint > "$oodiState/installed.new"
    mv -f "$oodiState/installed.new" "$oodiState/installed"
}

oodiPrepareAgent() {
    local job root path applied=
    oodiLoaded=false
    mkdir -p "$oodiState/roots"
    rm -f "$oodiState/pending"
    if ! job=$(/bin/launchctl print "$oodiTarget" 2>/dev/null); then
        rm -f "$oodiState/applied"
        return 0
    fi
    oodiLoaded=true
    if [[ -f "$oodiState/installed" ]]; then
        # A rollback or another installer may have reloaded the label.
        if [[ -f "$oodiPlist" && "$(oodiFingerprint)" == "$(<"$oodiState/installed")" ]]; then
            applied=$(cat "$oodiState/applied" 2>/dev/null || true)
        fi
    elif [[ -n ${oldGenPath:-} && -f "$oodiDir/service-definition" ]] &&
        cmp -s "$oodiPlist" "$oldGenPath/LaunchAgents/${oodiPlist##*/}"; then
        applied=$(oodiReadLegacyService)
    fi

    # Login can load the staged plist even if activation never finishes.
    # Retain only what both generations have in common until success.
    if [[ "${applied%% *}" != "$oodiDefinition" ]]; then
        applied=
    elif [[ "$applied" != "$oodiReceipt" ]]; then
        applied=$oodiDefinition
    fi
    oodiRecordService "$applied"

    # A login may have replaced the loaded definition since the last switch.
    for root in "$oodiState/roots/"*; do
        if [[ -L "$root" && "$job" != *"/nix/store/${root##*/}"* ]]; then
            rm -f "$root"
        fi
    done
    if cmp -s "$oodiSource" "$oodiPlist"; then
        oodiRecordPlist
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
    oodiRecordPlist
}

# nix-darwin still has other users and /run/current-system to update
# after launchctl asuser and sudo return to its activation shell.
oodiFindSystemActivation() {
    local pid=$PPID parent uid exe command
    while (( pid > 1 )); do
        read -r parent uid exe command < <(/bin/ps -ww -p "$pid" -o ppid=,uid=,comm=,args=) || break
        # macOS may hide the arguments of the root-owned activation shell.
        if [[ "$command" =~ ^([^[:space:]]*/bash[[:space:]]+)?/[^[:space:]]+/activate([[:space:]]|$) ]] ||
            [[ $uid == 0 && ${exe##*/} == bash && "$command" != *" "* ]]; then
            oodiCaller=$pid
            return 0
        fi
        pid=$parent
    done
}

oodiUpgradeAgent() {
    local applied job status=0
    applied=$(cat "$oodiState/applied" 2>/dev/null || true)
    if ! $oodiLoaded; then
        # Home Manager just bootstrapped the current generation.
        rm -f "$oodiState/roots/"*
        oodiRecordPlist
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
        oodi-reload "$job" "$oodiCaller" "$oodiTarget" "$oodiPlist" "$oodiLog" "$oodiState" "$oodiReceipt"
    warnEcho "oodi will restart after activation; see $oodiLog"
}
