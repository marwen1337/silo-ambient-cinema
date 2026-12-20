// Command plugin is the Ambient Cinema plugin for Silo. It serves a browser
// script that lights the empty bars beside the picture in Silo's web player,
// and a Cinema page that opens Silo with that script loaded.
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
