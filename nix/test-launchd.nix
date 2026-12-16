# Exercise just the launchd portion of a Home Manager generation.
{
  home,
  label,
  variant,
  port,
}:
let
  pkgs = import <nixpkgs> { };
  # The previous module embedded this path in its definition hash.
  oldPath = pkgs.lib.concatStringsSep ":" [
    "${home}/.nix-profile/bin"
    "/etc/profiles/per-user/oodi-test/bin"
    "/run/current-system/sw/bin"
    "/nix/var/nix/profiles/default/bin"
    "${pkgs.coreutils}/bin"
    "/usr/local/bin"
    "/opt/homebrew/bin"
    "/usr/bin"
    "/bin"
    "/usr/sbin"
    "/sbin"
  ];
  shell = pkgs.writeShellScriptBin "bash" ''
    # ${variant}
    exec /bin/bash "$@"
  '';
  shellTest = pkgs.lib.hasPrefix "shell" variant;
  useStoreShell =
    shellTest
    || builtins.elem variant [
      "first"
      "upgrade"
    ];
  packageVariant = if shellTest then "shell" else variant;
  package = pkgs.writeShellScriptBin "oodi" ''
    if [[ "$*" == *upgrade ]]; then
      echo ${packageVariant} >> ${home}/attempts
      case ${packageVariant} in
        fail) exit 1 ;;
        refuse) exit 3 ;;
      esac
    fi
    exec ${home}/bin/oodi "$@"
  '';
  inherit
    (import <home-manager/modules> {
      inherit pkgs;
      extraSpecialArgs.darwinConfig = if variant == "change" then { } else null;
      configuration = {
        imports = [ ./home-manager.nix ];
        home = {
          username = "oodi-test";
          sessionVariables = pkgs.lib.optionalAttrs useStoreShell { SHELL = "${shell}/bin/bash"; };
          homeDirectory = home;
          stateVersion = "26.05";
        };
        programs.oodi = {
          enable = true;
          inherit package;
          service = {
            enable = variant != "disabled";
            profile = "launchd-test";
            shell = if useStoreShell then "${shell}/bin/bash" else "/bin/bash";
            inherit port;
            environment = {
              OODI_NO_UPDATE_CHECK = "1";
            }
            // pkgs.lib.optionalAttrs (variant == "first") { PATH = oldPath; };
          };
        };
      };
    })
    config
    ;
  agent = config.launchd.agents.oodi.config;
  oldDefinition = builtins.hashString "sha256" (
    builtins.toJSON {
      arguments = [ "oodi" ] ++ builtins.tail agent.ProgramArguments;
      environment = agent.EnvironmentVariables;
    }
  );
  a = config.home.activation;
  tools = with pkgs; [
    coreutils
    gnugrep
    gnused
    findutils
    diffutils
  ];
  switch = pkgs.writeShellScript "test-switch" ''
    set -euo pipefail
    export HOME=${home} PATH=${pkgs.lib.makeBinPath tools}:/nix/var/nix/profiles/default/bin:/bin:/usr/bin
    VERBOSE_ARG=
    newGenPath="$1"
    if [[ -e "$HOME/previous" ]]; then oldGenPath="$HOME/previous"; fi
    run() { if [[ ! -v DRY_RUN ]]; then "$@"; fi; }
    warnEcho() { echo "$@"; }
    verboseEcho() { :; }
    errorEcho() { echo "$@"; }
    run ln -sfn ${package} "$HOME/.nix-profile"
    run ln -sfn ${pkgs.coreutils}/bin "$HOME/.local/share/oodi/coreutils-bin"
    ${a.prepareOodi.data or ""}
    ${a.setupLaunchAgents.data}
    if [[ -v INTERRUPT ]]; then exit 1; fi
    ${a.upgradeOodi.data or ""}
    ${a.cleanupOodi.data or ""}
    # Give a premature bootout a chance to kill activation.
    sleep 0.5
    run touch "$HOME/${variant}.finished"
  '';
  wrapper = pkgs.writeText "test-certificate-wrapper" ''exec "$@"'';
in
pkgs.runCommand "oodi-test-switch" { } ''
  mkdir -p $out
  ${config.home.extraBuilderCommands}
  ${pkgs.lib.optionalString (variant == "first") ''
    echo "${oldDefinition} ${package}" > "$out/legacy"
    mv "$out/LaunchAgents" "$out/original"
    mkdir "$out/LaunchAgents"
    sed -E 's|/nix/store/[a-z0-9]+-launchd-certificate-environment|${wrapper}|g' \
      "$out/original/${label}.plist" > "$out/LaunchAgents/${label}.plist"
    grep -q '${wrapper}' "$out/LaunchAgents/${label}.plist"
  ''}
  ln -s ${switch} $out/switch
''
