{
  config,
  darwinConfig,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.programs.oodi;
  isLinux = pkgs.stdenv.hostPlatform.isLinux;
  isDarwin = pkgs.stdenv.hostPlatform.isDarwin;
  supportedPackageSystems = [
    "aarch64-darwin"
    "aarch64-linux"
    "x86_64-linux"
  ];

  settingsFormat = pkgs.formats.toml { };

  programArguments = argumentsWithShell cfg.service.shell;
  argumentsWithShell =
    shell: exe:
    [
      exe
    ]
    ++ lib.optional (!cfg.service.openBrowser) "--no-browser"
    ++ [
      "--host"
      cfg.service.host
      "--port"
      (toString cfg.service.port)
    ]
    ++ lib.optional (cfg.service.profile != null) "--profile"
    ++ lib.optional (cfg.service.profile != null) cfg.service.profile
    ++ lib.optional (shell != null) "--shell"
    ++ lib.optional (shell != null) (toString shell)
    ++ lib.optional cfg.service.tailscale "--tailscale"
    ++ cfg.service.extraArgs;

  configuredShell = config.home.sessionVariables.SHELL or null;

  coreutilsBin = "${config.home.homeDirectory}/.local/share/oodi/coreutils-bin";
  defaultEnvironment = {
    HOME = config.home.homeDirectory;
    # Panes inherit this PATH, so include the usual Nix profiles.
    PATH = lib.concatStringsSep ":" (
      lib.optional isLinux "/run/wrappers/bin"
      ++ [
        "${config.home.profileDirectory}/bin"
        "/etc/profiles/per-user/${config.home.username}/bin"
        "/run/current-system/sw/bin"
        "/nix/var/nix/profiles/default/bin"
        (if isDarwin then coreutilsBin else lib.makeBinPath [ pkgs.coreutils ])
        "/usr/local/bin"
        "/opt/homebrew/bin"
        "/usr/bin"
        "/bin"
        "/usr/sbin"
        "/sbin"
      ]
    );
    XDG_CONFIG_HOME = config.xdg.configHome;
    XDG_STATE_HOME = config.xdg.stateHome;
  }
  // lib.optionalAttrs (configuredShell != null) {
    SHELL = toString configuredShell;
  };

  serviceEnvironment = defaultEnvironment // cfg.service.environment;
  environmentList = lib.mapAttrsToList (name: value: "${name}=${value}") serviceEnvironment;

  configFile = settingsFormat.generate "oodi-config.toml" cfg.settings;

  # Only ignore shell store hashes on Darwin. Keep names, versions,
  # executables and explicit service.environment values significant.
  shellIdentity =
    placeholder: shell:
    let
      match = builtins.match "/nix/store/[a-z0-9]{32}-(.*)" (toString shell);
    in
    if isDarwin && shell != null && match != null then
      "/nix/store/${placeholder}-${builtins.head match}"
    else
      shell;
  definitionJSON =
    environment:
    builtins.toJSON {
      arguments = argumentsWithShell (shellIdentity "@shellHash@" cfg.service.shell) "oodi";
      inherit environment;
    };
  definitionEnvironment =
    serviceEnvironment
    // lib.optionalAttrs (configuredShell != null && !(cfg.service.environment ? SHELL)) {
      SHELL = toString (shellIdentity "@envHash@" configuredShell);
    };
  serviceDefinition = builtins.hashString "sha256" (definitionJSON definitionEnvironment);
  upgradeCommand = lib.escapeShellArgs (
    [ (lib.getExe cfg.package) ]
    ++ lib.optionals (cfg.service.profile != null) [
      "--profile"
      cfg.service.profile
    ]
    ++ [ "upgrade" ]
  );
  restartService = ''run systemctl --user try-restart oodi.service || warnEcho "Failed to restart oodi"'';

  label = "com.oodi-dev.server";
  darwinService = cfg.service.enable && isDarwin;
  launchdState = lib.escapeShellArg "${config.xdg.stateHome}/home-manager/oodi";
  # Recognize the previous module's definition on the first switch.
  legacyDefinition = definitionJSON (
    definitionEnvironment
    // lib.optionalAttrs (!(cfg.service.environment ? PATH)) {
      PATH = lib.replaceStrings [ coreutilsBin ] [ "@coreutils@" ] defaultEnvironment.PATH;
    }
  );

  completionPackage = pkgs.runCommand "oodi-shell-completions" { } ''
    mkdir -p "$out/share/bash-completion/completions" \
      "$out/share/fish/vendor_completions.d" \
      "$out/share/zsh/site-functions"

    if ${lib.getExe cfg.package} completions bash > "$out/share/bash-completion/completions/oodi" 2>/dev/null; then
      ${lib.getExe cfg.package} completions fish > "$out/share/fish/vendor_completions.d/oodi.fish"
      ${lib.getExe cfg.package} completions zsh > "$out/share/zsh/site-functions/_oodi"
    else
      rm "$out/share/bash-completion/completions/oodi"
    fi
  '';
in
{
  # oodi is both a program and a long-running server. Keep the service-shaped
  # spelling available for users who discover it through Home Manager's service
  # modules, while documenting programs.oodi as the canonical interface.
  imports = [
    (lib.mkAliasOptionModule [ "services" "oodi" ] [ "programs" "oodi" ])
    # Cleanup also runs when the entire program is disabled.
    {
      home.activation.cleanupOodi = lib.mkIf (isDarwin && !(cfg.enable && cfg.service.enable)) (
        lib.hm.dag.entryAfter [ "setupLaunchAgents" ] ''
          oodiState=${launchdState}
          if [[ ! -v DRY_RUN && -d "$oodiState" ]] &&
              ! /bin/launchctl print "gui/$UID/${label}" >/dev/null 2>&1; then
            rm -f "$oodiState/roots/"* "$oodiState/pending" "$oodiState/applied" "$oodiState/installed"
          fi
        ''
      );
    }
  ];

  options.programs.oodi = {
    enable = lib.mkEnableOption "oodi, a browser-based terminal manager";

    package = lib.mkOption {
      type = with lib.types; nullOr package;
      default =
        if builtins.hasAttr "oodi" pkgs then
          pkgs.oodi
        else if builtins.elem pkgs.stdenv.hostPlatform.system supportedPackageSystems then
          pkgs.callPackage ./package.nix { }
        else
          null;
      defaultText = lib.literalExpression "pkgs.oodi or ./nix/package.nix";
      example = lib.literalExpression "inputs.oodi.packages.\${pkgs.stdenv.hostPlatform.system}.default";
      description = ''
        The oodi package to install and run. If the selected nixpkgs already
        provides `oodi`, it is used automatically; otherwise set this to a
        package from an overlay or flake input. Set to `null` to manage oodi
        outside Home Manager; this requires `service.enable = false`.
      '';
    };

    enableFishIntegration = lib.hm.shell.mkFishIntegrationOption { inherit config; } // {
      description = ''
        Whether to install the oodi fish theme and conf.d snippet for oodi
        panes, as `oodi install-fish-integration` does. Requires
        `programs.fish.enable`.
      '';
    };

    fishPickMenus = lib.mkEnableOption "`oodi pick` menus for Tab, Ctrl-R, and `cdh` in fish, which requires `enableFishIntegration`";

    desktop = {
      enable = lib.mkEnableOption "the oodi desktop app with its bundled server";

      package = lib.mkOption {
        type = with lib.types; nullOr package;
        default =
          if builtins.elem pkgs.stdenv.hostPlatform.system supportedPackageSystems then
            pkgs.callPackage ./desktop-package.nix { }
          else
            null;
        defaultText = lib.literalExpression "pkgs.callPackage ./nix/desktop-package.nix { }";
        example = lib.literalExpression "inputs.oodi.packages.\${pkgs.stdenv.hostPlatform.system}.desktop";
        description = "Desktop app package to install when desktop.enable is set.";
      };
    };

    settings = lib.mkOption {
      inherit (settingsFormat) type;
      default = { };
      example = lib.literalExpression ''
        {
          prefix = "C-b";
          repeat-time = 500;
          terminal = {
            font-family = "JetBrains Mono";
            font-size = 16;
          };
        }
      '';
      description = ''
        oodi's `config.toml`, represented as a Nix attribute set. The
        attribute names and values use oodi's TOML schema; for example,
        `repeat-time` and `font-size` retain their kebab-case names. An empty set
        produces an empty configuration file, allowing oodi's built-in
        defaults to apply.

        See `oodi generate-config` for the complete list of settings.
      '';
    };

    service = {
      enable = lib.mkEnableOption "the oodi background service" // {
        default = true;
      };

      host = lib.mkOption {
        type = lib.types.str;
        default = "127.0.0.1";
        example = "0.0.0.0";
        description = "Address on which oodi listens.";
      };

      port = lib.mkOption {
        type = lib.types.port;
        default = 8004;
        example = 8080;
        description = "TCP port on which oodi listens.";
      };

      profile = lib.mkOption {
        type = with lib.types; nullOr str;
        default = null;
        example = "work";
        description = ''
          Optional isolated oodi state profile. Profiles are stored below
          `$XDG_STATE_HOME/oodi/`.
        '';
      };

      shell = lib.mkOption {
        type = with lib.types; nullOr (either str path);
        default = null;
        example = lib.literalExpression "\${pkgs.fish}/bin/fish";
        description = ''
          Shell to spawn in new panes. This is passed as oodi's `--shell`
          argument and therefore takes precedence over the `shell` setting in
          `settings`.
        '';
      };

      tailscale = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = ''
          Serve oodi over HTTPS on the tailnet with `tailscale serve`, at
          `https://<machine>.<tailnet>.ts.net:<port>`. Requires the `tailscale`
          CLI, MagicDNS, and HTTPS certificates for the tailnet.
        '';
      };

      openBrowser = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = ''
          Open a browser when the service starts. This is disabled by default
          because Home Manager services commonly start in the background.
        '';
      };

      extraArgs = lib.mkOption {
        type = with lib.types; listOf str;
        default = [ ];
        example = [ "--no-browser" ];
        description = "Additional command-line arguments passed to oodi.";
      };

      environment = lib.mkOption {
        type = with lib.types; attrsOf str;
        default = { };
        example = lib.literalExpression ''
          {
            OODI_CONSOLE_LOG = "info";
          }
        '';
        description = ''
          Environment variables for the oodi service. `HOME`, `PATH`,
          `XDG_CONFIG_HOME`, and `XDG_STATE_HOME` are set to values matching
          Home Manager and can be overridden here.
        '';
      };
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = !cfg.desktop.enable || cfg.desktop.package != null;
        message = "programs.oodi.desktop.package must be set on unsupported platforms";
      }
      {
        assertion = !cfg.service.enable || cfg.package != null;
        message = "programs.oodi.package must be set when programs.oodi.service.enable is true";
      }
      {
        assertion = !cfg.service.enable || isLinux || isDarwin;
        message = "programs.oodi.service is supported only on Linux and Darwin";
      }
    ];

    home.packages =
      lib.optionals (cfg.package != null) [
        cfg.package
        (lib.lowPrio completionPackage)
      ]
      ++ lib.optionals (cfg.desktop.enable && cfg.desktop.package != null) [ cfg.desktop.package ];

    programs.fish.interactiveShellInit = lib.mkIf (cfg.enableFishIntegration && cfg.fishPickMenus) ''
      set -g oodi_pick_menus 1
    '';

    xdg.configFile = lib.mkMerge [
      { "oodi/config.toml".source = configFile; }
      (lib.mkIf (cfg.enableFishIntegration && config.programs.fish.enable) {
        "fish/themes/oodi.theme".source = ../extras/fish/oodi.theme;
        "fish/conf.d/oodi.fish".source = ../extras/fish/oodi.fish;
      })
    ];

    systemd.user.services.oodi = lib.mkIf (cfg.service.enable && isLinux) {
      Unit = {
        Description = "oodi — browser-based terminal manager";
        After = [ "network.target" ];
        # Upgrades go through `oodi upgrade` (see below).
        X-SwitchMethod = "keep-old";
      };

      Service = {
        ExecStart = lib.escapeShellArgs (programArguments (lib.getExe cfg.package));
        Environment = environmentList;
        Restart = "on-failure";
      };

      Install.WantedBy = [ "default.target" ];
    };

    home.file.".local/share/oodi/coreutils-bin" = lib.mkIf darwinService {
      source = "${pkgs.coreutils}/bin";
    };

    launchd.agents.oodi = lib.mkIf darwinService {
      enable = true;
      config = {
        # Same label as `oodi install`, so `oodi restart` and `uninstall` work.
        Label = label;
        # A crash or kickstart uses the current profile's binary.
        ProgramArguments = programArguments "${config.home.profileDirectory}/bin/${
          cfg.package.meta.mainProgram or "oodi"
        }";
        EnvironmentVariables = serviceEnvironment;
        KeepAlive = {
          Crashed = true;
          SuccessfulExit = false;
        };
        # Like `oodi install`: shells inherit this, and Background clamps
        # them to background QoS on a few throttled cores.
        ProcessType = "Interactive";
        RunAtLoad = true;
        StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/oodi.error.log";
        StandardOutPath = "${config.home.homeDirectory}/Library/Logs/oodi.log";
      };
    };

    home.activation.prepareOodi = lib.mkIf darwinService (
      lib.hm.dag.entryBetween [ "setupLaunchAgents" ] [ "linkGeneration" "installPackages" ] ''
        if [[ ! -v DRY_RUN ]]; then
          source ${./launchd.sh}
          oodiTarget="gui/$UID/${label}"
          oodiPlist=${lib.escapeShellArg "${config.home.homeDirectory}/Library/LaunchAgents/${label}.plist"}
          oodiSource="$newGenPath/LaunchAgents/${label}.plist"
          oodiStateHome=${lib.escapeShellArg serviceEnvironment.XDG_STATE_HOME}
          oodiDir="$oodiStateHome/oodi"
          oodiState=${launchdState}
          oodiDefinition=${serviceDefinition}
          oodiReceipt="$oodiDefinition ${cfg.package}"
          oodiLegacy=${lib.escapeShellArg legacyDefinition}
          oodiPrepareAgent
        fi
      ''
    );

    home.activation.upgradeOodi = lib.mkIf cfg.service.enable (
      if isDarwin then
        lib.hm.dag.entryAfter [ "setupLaunchAgents" ] ''
          if [[ ! -v DRY_RUN ]]; then
            oodiLog=${lib.escapeShellArg "${config.home.homeDirectory}/Library/Logs/oodi-reload.log"}
            oodiHelper=${lib.escapeShellArg (builtins.readFile ../src/reload-launchd.sh)}
            oodiCaller=$$
            ${lib.optionalString (darwinConfig != null) "oodiFindSystemActivation"}
            oodiUpgradeAgent ${upgradeCommand}
          fi
        ''
      else
        lib.hm.dag.entryAfter [ "installPackages" "linkGeneration" "reloadSystemd" ] ''
          oodiDir=${lib.escapeShellArg "${serviceEnvironment.XDG_STATE_HOME}/oodi"}
          oodiPrevPackage=$(cat "$oodiDir/service-package" 2>/dev/null || true)
          oodiPrevService=$(cat "$oodiDir/service-definition" 2>/dev/null || true)
          run mkdir -p "$oodiDir"
          if [[ ! -v DRY_RUN ]]; then
            echo ${cfg.package} > "$oodiDir/service-package"
            echo ${serviceDefinition} > "$oodiDir/service-definition"
          fi
          if [[ -n "$oodiPrevService" && "$oodiPrevService" != ${serviceDefinition} ]]; then
            ${restartService}
          elif [[ "$oodiPrevPackage" != ${cfg.package} ]]; then
            oodiUpgrade=0
            run env XDG_STATE_HOME=${lib.escapeShellArg serviceEnvironment.XDG_STATE_HOME} ${upgradeCommand} || oodiUpgrade=$?
            if [[ $oodiUpgrade == 3 ]]; then
              # Still running, shells intact (e.g. unsaved Neovim buffers).
              warnEcho "oodi keeps running the old version; run 'oodi upgrade' to retry"
            elif [[ $oodiUpgrade != 0 ]]; then
              warnEcho "In-place oodi upgrade failed; restarting it"
              ${restartService}
            fi
          fi
        ''
    );
  };
}
