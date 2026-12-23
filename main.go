// Command plugin is the Ambient Cinema plugin for Silo. It serves a browser
// script that colours the empty bars beside the picture in Silo's web
// player; a reverse proxy adds the script to Silo's pages.
package main

import (
	_ "embed"
	"log/slog"
	"os"

	"github.com/Silo-Server/silo-plugin-sdk/pkg/pluginsdk/runtime"
)

// version is set at build time via -ldflags "-X main.version=...".
var version string

//go:embed manifest.json
var manifestJSON []byte

func main() {
	// go-plugin forwards the plugin's stderr to the host log.
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	routes := newRoutes(logger)
	runtime.ServeManifestWithOptions(manifestJSON, version,
		runtime.CapabilityServers{HttpRoutes: routes},
		runtime.WithConfigure(routes.Configure),
	)
}
