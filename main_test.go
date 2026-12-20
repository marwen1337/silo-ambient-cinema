package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"

	pluginv1 "github.com/Silo-Server/silo-plugin-sdk/pkg/pluginproto/silo/plugin/v1"
	publicconfig "github.com/Silo-Server/silo-plugin-sdk/pkg/pluginsdk/config"
	publicmanifest "github.com/Silo-Server/silo-plugin-sdk/pkg/pluginsdk/manifest"
	"google.golang.org/protobuf/types/known/structpb"
)

const repositoryURL = "https://github.com/marwen1337/silo-ambient-cinema"

func loadManifest(t *testing.T) *pluginv1.PluginManifest {
	t.Helper()
	m, err := publicmanifest.LoadWithChecksum(manifestJSON, "0.0.0-test")
	if err != nil {
		t.Fatalf("load manifest: %v", err)
	}
	return m
}

func TestManifestIsValidForCatalogs(t *testing.T) {
	m := loadManifest(t)
	if err := publicmanifest.ValidateCatalogPresentation(m, repositoryURL); err != nil {
		t.Fatalf("catalog presentation: %v", err)
	}
	if len(m.GetCapabilities()) != 1 || m.GetCapabilities()[0].GetType() != "http_routes.v1" {
		t.Fatalf("capabilities = %v", m.GetCapabilities())
	}
}

// Silo refuses a navigable route with public access, and the script and the
// Cinema page must stay public so bookmarks and the reverse-proxy setup work
// without a plugin launch cookie.
func TestRouteAccess(t *testing.T) {
	m := loadManifest(t)
	want := map[string]string{
		"/":           "authenticated",
		"/cinema":     "public",
		"/cinema.js":  "public",
		"/ambient.js": "public",
	}
	for _, route := range m.GetHttpRoutes() {
		access, ok := want[route.GetPath()]
		if !ok {
			t.Errorf("unexpected route %q", route.GetPath())
			continue
		}
		delete(want, route.GetPath())
		if route.GetAccess() != access {
			t.Errorf("%s access = %q, want %q", route.GetPath(), route.GetAccess(), access)
		}
		if route.GetMethod() != http.MethodGet || route.GetStaticAsset() {
			t.Errorf("%s must be a dynamic GET route", route.GetPath())
		}
		if route.GetNavigable() {
			if route.GetAccess() == "public" {
				t.Errorf("%s is navigable and public", route.GetPath())
			}
			if route.GetNavigationKind() != "user" || route.GetNavigationLabel() == "" {
				t.Errorf("%s navigation = %q/%q", route.GetPath(), route.GetNavigationKind(), route.GetNavigationLabel())
			}
		}
	}
	for path := range want {
		t.Errorf("missing route %q", path)
	}
}

// The admin form's defaults must pass the schema and match DefaultConfig, so
// an untouched form and a fresh install behave the same.
func TestDefaultsMatchManifest(t *testing.T) {
	m := loadManifest(t)
	schema := publicconfig.FindSchema(m.GetGlobalConfigSchema(), configKey)
	if schema == nil {
		t.Fatalf("no %q schema", configKey)
	}
	defaults := map[string]any{}
	for _, field := range schema.GetAdminForm().GetFields() {
		defaults[field.GetKey()] = field.GetDefaultValue().AsInterface()
	}
	if err := publicconfig.ValidateManifestGlobalValue(m, configKey, defaults); err != nil {
		t.Fatalf("defaults fail the schema: %v", err)
	}
	value, err := structpb.NewStruct(defaults)
	if err != nil {
		t.Fatal(err)
	}
	got, err := ParseConfig([]*pluginv1.ConfigEntry{{Key: configKey, Value: value}})
	if err != nil {
		t.Fatal(err)
	}
	if got != DefaultConfig() {
		t.Fatalf("form defaults = %+v, DefaultConfig = %+v", got, DefaultConfig())
	}
}

func TestParseConfig(t *testing.T) {
	value, err := structpb.NewStruct(map[string]any{
		"enabled":         false,
		"edges":           "all",
		"brightness":      500.0,
		"update_interval": 0.1,
		"fade_seconds":    4.5,
		"fullscreen_only": true,
		// Settings of earlier versions are accepted and ignored.
		"blur":               12.0,
		"updates_per_second": 24.0,
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := ParseConfig([]*pluginv1.ConfigEntry{{Key: configKey, Value: value}})
	if err != nil {
		t.Fatal(err)
	}
	want := DefaultConfig()
	want.Enabled = false
	want.Edges = "all"
	want.Brightness = 150
	want.UpdateInterval = 0.5
	want.FadeSeconds = 4.5
	want.FullscreenOnly = true
	if got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}

	if got, err := ParseConfig(nil); err != nil || got != DefaultConfig() {
		t.Fatalf("empty config = %+v, %v", got, err)
	}

	bad, _ := structpb.NewStruct(map[string]any{"enabled": "yes"})
	if _, err := ParseConfig([]*pluginv1.ConfigEntry{{Key: configKey, Value: bad}}); err == nil {
		t.Fatal("a string for a switch must be an error")
	}
}

func newTestRoutes() *routes {
	return newRoutes(slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func get(t *testing.T, r *routes, path string, headers map[string]string) *pluginv1.HandleHTTPResponse {
	t.Helper()
	resp, err := r.Handle(context.Background(), &pluginv1.HandleHTTPRequest{Method: http.MethodGet, Path: path, Headers: headers})
	if err != nil {
		t.Fatalf("GET %s: %v", path, err)
	}
	return resp
}

func TestEntryRedirectsToCinemaPage(t *testing.T) {
	resp := get(t, newTestRoutes(), "/", nil)
	if resp.GetStatusCode() != http.StatusFound || resp.GetHeaders()["Location"] != "cinema" {
		t.Fatalf("got %d %v", resp.GetStatusCode(), resp.GetHeaders())
	}
}

func TestFilesAndContentTypes(t *testing.T) {
	r := newTestRoutes()
	for path, contentType := range map[string]string{
		"/cinema":     "text/html; charset=utf-8",
		"/cinema.js":  "text/javascript; charset=utf-8",
		"/ambient.js": "text/javascript; charset=utf-8",
	} {
		resp := get(t, r, path, nil)
		if resp.GetStatusCode() != http.StatusOK || len(resp.GetBody()) == 0 {
			t.Errorf("GET %s = %d", path, resp.GetStatusCode())
		}
		if got := resp.GetHeaders()["Content-Type"]; got != contentType {
			t.Errorf("GET %s Content-Type = %q", path, got)
		}
		if resp.GetHeaders()["ETag"] == "" {
			t.Errorf("GET %s has no ETag", path)
		}
	}
	if resp := get(t, r, "/nope", nil); resp.GetStatusCode() != http.StatusNotFound {
		t.Errorf("unknown path = %d", resp.GetStatusCode())
	}
	resp, _ := r.Handle(context.Background(), &pluginv1.HandleHTTPRequest{Method: http.MethodPost, Path: "/ambient.js"})
	if resp.GetStatusCode() != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d", resp.GetStatusCode())
	}
}

func TestScriptCarriesConfig(t *testing.T) {
	r := newTestRoutes()
	value, _ := structpb.NewStruct(map[string]any{"edges": "all", "fade_seconds": 7.0})
	if err := r.Configure(context.Background(), []*pluginv1.ConfigEntry{{Key: configKey, Value: value}}); err != nil {
		t.Fatal(err)
	}
	body := get(t, r, "/ambient.js", nil).GetBody()
	if bytes.Contains(body, []byte(configPlaceholder)) {
		t.Fatal("placeholder was not replaced")
	}
	marker := []byte("var served = ")
	start := bytes.Index(body, marker)
	if start < 0 {
		t.Fatal("served config assignment not found")
	}
	line := body[start+len(marker):]
	line = line[:bytes.IndexByte(line, '\n')]
	line = bytes.TrimSuffix(bytes.TrimSpace(line), []byte(";"))
	var got Config
	if err := json.Unmarshal(line, &got); err != nil {
		t.Fatalf("served config %q: %v", line, err)
	}
	if got.Edges != "all" || got.FadeSeconds != 7 || !got.Enabled {
		t.Fatalf("served config = %+v", got)
	}
}

// The placeholder must stay a valid expression in the shipped file, and
// exactly once, or the script would break or ignore its settings.
func TestPlaceholderAppearsOnce(t *testing.T) {
	body, err := webFiles.ReadFile("web/ambient.js")
	if err != nil {
		t.Fatal(err)
	}
	if n := bytes.Count(body, []byte(configPlaceholder)); n != 1 {
		t.Fatalf("placeholder appears %d times", n)
	}
}

func TestConditionalRequests(t *testing.T) {
	r := newTestRoutes()
	etag := get(t, r, "/ambient.js", nil).GetHeaders()["ETag"]
	for _, ifNoneMatch := range []string{etag, "W/" + etag, `"other", W/` + etag} {
		resp := get(t, r, "/ambient.js", map[string]string{"if-none-match": ifNoneMatch})
		if resp.GetStatusCode() != http.StatusNotModified || len(resp.GetBody()) != 0 {
			t.Errorf("If-None-Match %s = %d", ifNoneMatch, resp.GetStatusCode())
		}
	}
	if resp := get(t, r, "/ambient.js", map[string]string{"If-None-Match": `"stale"`}); resp.GetStatusCode() != http.StatusOK {
		t.Errorf("stale tag = %d", resp.GetStatusCode())
	}

	// New settings change the script, so its tag must change too.
	value, _ := structpb.NewStruct(map[string]any{"brightness": 120.0})
	_ = r.Configure(context.Background(), []*pluginv1.ConfigEntry{{Key: configKey, Value: value}})
	if next := get(t, r, "/ambient.js", nil).GetHeaders()["ETag"]; next == etag {
		t.Error("ETag did not change with the settings")
	}
}

func TestCinemaPageLoadsItsScriptRelatively(t *testing.T) {
	page := string(get(t, newTestRoutes(), "/cinema", nil).GetBody())
	if !strings.Contains(page, `<script src="cinema.js">`) || !strings.Contains(page, `allow="fullscreen;`) {
		t.Fatal("cinema page must load cinema.js relatively and allow fullscreen")
	}
}
