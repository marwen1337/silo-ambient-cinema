package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"sync"

	pluginv1 "github.com/Silo-Server/silo-plugin-sdk/pkg/pluginproto/silo/plugin/v1"
)

// Catalog installs ship only the binary, so the browser files are embedded.
//
//go:embed web
var webFiles embed.FS

// configPlaceholder is replaced in ambient.js by the JSON of the current
// Config. The script keeps working with its own defaults if it is served
// unreplaced (for example when loaded from a checkout of this repository).
const configPlaceholder = "/*__SILO_AMBIENT_CONFIG__*/null"

type routes struct {
	pluginv1.UnimplementedHttpRoutesServer

	logger *slog.Logger

	mu     sync.RWMutex
	config Config
}

var _ pluginv1.HttpRoutesServer = (*routes)(nil)

func newRoutes(logger *slog.Logger) *routes {
	return &routes{logger: logger, config: DefaultConfig()}
}

// Configure stores the appearance settings. The host restarts the plugin when
// an administrator saves them, so this runs once per process.
func (r *routes) Configure(_ context.Context, entries []*pluginv1.ConfigEntry) error {
	cfg, err := ParseConfig(entries)
	if err != nil {
		// A value the script cannot use falls back to the defaults instead of
		// stopping the plugin, which would take the Cinema page down with it.
		r.logger.Warn("configure: using default appearance", "error", err)
	}
	r.mu.Lock()
	r.config = cfg
	r.mu.Unlock()
	return nil
}

func (r *routes) currentConfig() Config {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.config
}

func (r *routes) Handle(_ context.Context, req *pluginv1.HandleHTTPRequest) (*pluginv1.HandleHTTPResponse, error) {
	if req.GetMethod() != http.MethodGet {
		return plainResponse(http.StatusMethodNotAllowed, "method not allowed"), nil
	}
	switch req.GetPath() {
	case "/":
		// The sidebar entry needs a signed-in viewer, but the page it opens
		// is public so a bookmark keeps working after the five-minute plugin
		// launch cookie expires. The relative target stays on Silo's origin.
		return &pluginv1.HandleHTTPResponse{
			StatusCode: http.StatusFound,
			Headers: map[string]string{
				"Location":      "cinema",
				"Cache-Control": "no-store",
			},
		}, nil
	case "/cinema":
		return r.file(req, "web/cinema.html", "text/html; charset=utf-8", nil)
	case "/cinema.js":
		return r.file(req, "web/cinema.js", "text/javascript; charset=utf-8", nil)
	case "/ambient.js":
		return r.file(req, "web/ambient.js", "text/javascript; charset=utf-8", r.injectConfig)
	default:
		return plainResponse(http.StatusNotFound, "not found"), nil
	}
}

func (r *routes) injectConfig(body []byte) ([]byte, error) {
	// encoding/json escapes <, >, & and U+2028/U+2029, so the result is a
	// safe JavaScript expression.
	encoded, err := json.Marshal(struct {
		Config
		Version string `json:"version"`
	}{r.currentConfig(), pluginVersion()})
	if err != nil {
		return nil, err
	}
	return bytes.Replace(body, []byte(configPlaceholder), encoded, 1), nil
}

func (r *routes) file(req *pluginv1.HandleHTTPRequest, name, contentType string, transform func([]byte) ([]byte, error)) (*pluginv1.HandleHTTPResponse, error) {
	body, err := webFiles.ReadFile(name)
	if err != nil {
		return plainResponse(http.StatusNotFound, "not found"), nil
	}
	if transform != nil {
		if body, err = transform(body); err != nil {
			r.logger.Error("render "+name, "error", err)
			return plainResponse(http.StatusInternalServerError, "internal error"), nil
		}
	}
	sum := sha256.Sum256(body)
	etag := `"` + hex.EncodeToString(sum[:16]) + `"`
	headers := map[string]string{
		"Content-Type": contentType,
		// Revalidate on every load: settings and plugin updates show up at
		// once, and an unchanged file costs a 304.
		"Cache-Control": "no-cache",
		"ETag":          etag,
	}
	if etagMatches(header(req, "If-None-Match"), etag) {
		return &pluginv1.HandleHTTPResponse{StatusCode: http.StatusNotModified, Headers: headers}, nil
	}
	return &pluginv1.HandleHTTPResponse{StatusCode: http.StatusOK, Headers: headers, Body: body}, nil
}

// header looks a request header up case-insensitively: the host forwards
// them with the client's spelling.
func header(req *pluginv1.HandleHTTPRequest, name string) string {
	for key, value := range req.GetHeaders() {
		if strings.EqualFold(key, name) {
			return value
		}
	}
	return ""
}

// etagMatches implements the weak comparison If-None-Match uses. Silo weakens
// a script's strong tag on the way out, so W/"x" must match "x".
func etagMatches(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" {
		return false
	}
	for candidate := range strings.SplitSeq(ifNoneMatch, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || strings.TrimPrefix(candidate, "W/") == etag {
			return true
		}
	}
	return false
}

// pluginVersion is the release version the build was stamped with, or "dev".
func pluginVersion() string {
	if version == "" {
		return "dev"
	}
	return version
}

func plainResponse(code int, message string) *pluginv1.HandleHTTPResponse {
	return &pluginv1.HandleHTTPResponse{
		StatusCode: int32(code),
		Headers: map[string]string{
			"Content-Type":  "text/plain; charset=utf-8",
			"Cache-Control": "no-store",
		},
		Body: []byte(message),
	}
}
