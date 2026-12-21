# Backend for the forked claudeCodeUsage DMS plugin (files/.config/dms/plugins/claudeCodeUsage).
{pkgs, ...}: {
  home.packages = [
    (pkgs.buildGoModule {
      pname = "get-claude-usage";
      version = "0.1.0";
      src = ./claude-usage;
      vendorHash = null;
      env.GOEXPERIMENT = "jsonv2";
      postInstall = "mv $out/bin/claude-usage $out/bin/get-claude-usage";
    })
  ];
}
