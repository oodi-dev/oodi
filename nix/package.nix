{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  zlib,
}:

let
  version = "0.0.263";

  targets = {
    "aarch64-darwin" = "aarch64-apple-darwin";
    "aarch64-linux" = "aarch64-unknown-linux-gnu";
    "x86_64-linux" = "x86_64-unknown-linux-gnu";
  };

  hashes = {
    "aarch64-darwin" = "sha256-Eh2raXHz1+O+EL48T7DbiONQU2/eEahBLDRrTmgXjlQ=";
    "aarch64-linux" = "sha256-PyUTadJKjmjoAAtjOHNKJyXKkVtRTvjPLDpPx95KccI=";
    "x86_64-linux" = "sha256-4XWBZKrvt+BqtjjY0Pv4FLI2R2k6c8z79IF6VIkxQYo=";
  };

  system = stdenv.hostPlatform.system;
  target = lib.attrByPath [ system ] (throw "oodi is not available on ${system}") targets;
  hash = lib.attrByPath [ system ] (throw "no oodi hash for ${system}") hashes;
in
stdenv.mkDerivation {
  pname = "oodi";
  inherit version;

  src = fetchurl {
    url = "https://github.com/oodi-dev/oodi/releases/download/v${version}/oodi-${target}";
    inherit hash;
  };

  dontUnpack = true;
  dontConfigure = true;
  dontBuild = true;
  dontCheck = true;

  nativeBuildInputs = lib.optional stdenv.hostPlatform.isLinux autoPatchelfHook;
  buildInputs = lib.optionals stdenv.hostPlatform.isLinux [
    stdenv.cc.cc.lib
    zlib
  ];

  installPhase = ''
    install -Dm755 "$src" "$out/bin/oodi"
  '';

  meta = {
    description = "Browser-based terminal manager";
    homepage = "https://github.com/oodi-dev/oodi";
    license = lib.licenses.mit;
    mainProgram = "oodi";
    platforms = lib.attrNames targets;
  };
}
