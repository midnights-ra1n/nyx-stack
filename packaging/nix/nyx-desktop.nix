# Nyx desktop app for NixOS, from the release's .deb. Every release attaches this file with
# its version and checksums filled in.
#
#   environment.systemPackages = [ (pkgs.callPackage ./nyx-desktop.nix { }) ];
#
# or, to try it: nix-build nyx-desktop.nix && ./result/bin/nyx-desktop
# Updates come with a newer copy of this file: the app does not update itself here.
{ pkgs ? import <nixpkgs> { } }:
let
  base = "@BASE@";
  src = {
    x86_64-linux = { url = "${base}/Nyx_@VERSION@_amd64.deb"; sha256 = "@SHA_AMD64@"; };
    aarch64-linux = { url = "${base}/Nyx_@VERSION@_arm64.deb"; sha256 = "@SHA_ARM64@"; };
  }.${pkgs.stdenv.hostPlatform.system} or (throw "nyx-desktop: x86_64-linux and aarch64-linux only");
in
pkgs.stdenv.mkDerivation {
  pname = "nyx-desktop";
  version = "@VERSION@";
  src = pkgs.fetchurl src;
  nativeBuildInputs = with pkgs; [ dpkg autoPatchelfHook wrapGAppsHook3 ];
  buildInputs = with pkgs; [ webkitgtk_4_1 gtk3 libsoup_3 glib-networking librsvg openssl ];
  # The tray library is opened at run time: autoPatchelf cannot see it in the binary.
  runtimeDependencies = [ pkgs.libayatana-appindicator ];
  unpackPhase = "dpkg-deb -x $src .";
  installPhase = ''
    runHook preInstall
    mkdir -p $out
    cp -r usr/* $out/
    runHook postInstall
  '';
  meta = {
    description = "Nyx desktop app, the monitor and the manager in one window";
    homepage = "https://github.com/midnights-ra1n/nyx-stack";
    license = pkgs.lib.licenses.gpl3Plus;
    platforms = [ "x86_64-linux" "aarch64-linux" ];
    mainProgram = "nyx-desktop";
  };
}
