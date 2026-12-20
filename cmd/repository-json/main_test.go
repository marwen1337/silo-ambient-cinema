package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	pluginv1 "github.com/Silo-Server/silo-plugin-sdk/pkg/pluginproto/silo/plugin/v1"
)

// siloIndex mirrors the struct Silo decodes a repository index into
// (internal/plugins/catalog_service.go), with plain encoding/json.
type siloIndex struct {
	Plugins []struct {
		Manifest     *pluginv1.PluginManifest `json:"manifest"`
		RepoURL      string                   `json:"repo_url"`
		ChecksumsURL string                   `json:"checksums_url"`
		Binaries     map[string]struct {
			URL      string `json:"url"`
			Checksum string `json:"checksum"`
		} `json:"binaries"`
		BundleURL string `json:"bundle_url"`
		Tag       string `json:"tag"`
	} `json:"plugins"`
}

func writeChecksums(t *testing.T, dir string, platforms ...string) string {
	t.Helper()
	var b strings.Builder
	for _, p := range platforms {
		b.WriteString(strings.Repeat("a", 64) + "  plugin-" + strings.ReplaceAll(p, "/", "-") + "\n")
	}
	path := filepath.Join(dir, "checksums.txt")
	if err := os.WriteFile(path, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func manifestVersion(t *testing.T) string {
	t.Helper()
	raw, err := os.ReadFile("../../manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var m struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	return m.Version
}

func TestIndexIsReadableBySilo(t *testing.T) {
	dir := t.TempDir()
	checksums := writeChecksums(t, dir, "darwin/arm64", "freebsd/amd64", "freebsd/arm64", "linux/amd64", "linux/arm64")
	out := filepath.Join(dir, "repository.json")
	tag := "v" + manifestVersion(t)
	commit := strings.Repeat("b", 40)
	if err := run("../../manifest.json", "marwen1337/silo-ambient-cinema", tag, checksums, commit, true, out); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	var index siloIndex
	if err := json.Unmarshal(raw, &index); err != nil {
		t.Fatalf("Silo could not decode the index: %v", err)
	}
	if len(index.Plugins) != 1 {
		t.Fatalf("plugins = %d", len(index.Plugins))
	}
	pkg := index.Plugins[0]
	m := pkg.Manifest
	if m.GetPluginId() != "marwen1337.ambient-cinema" || "v"+m.GetVersion() != tag || m.GetChecksum() != "" {
		t.Fatalf("manifest identity = %q %q %q", m.GetPluginId(), m.GetVersion(), m.GetChecksum())
	}
	if m.GetSiloApiVersion() != "v1" || len(m.GetHttpRoutes()) != 4 || m.GetPresentation().GetDisplayName() == "" {
		t.Fatal("manifest lost fields on the way through encoding/json")
	}
	fields := m.GetGlobalConfigSchema()[0].GetAdminForm().GetFields()
	if fields[0].GetControl() != pluginv1.AdminFormControl_ADMIN_FORM_CONTROL_SWITCH {
		t.Fatalf("control = %v", fields[0].GetControl())
	}
	if fields[0].GetDefaultValue().GetBoolValue() != true {
		t.Fatal("default_value did not survive")
	}
	linux := pkg.Binaries["linux/amd64"]
	wantURL := "https://github.com/marwen1337/silo-ambient-cinema/releases/download/" + tag + "/plugin-linux-amd64"
	if linux.URL != wantURL || len(linux.Checksum) != 64 {
		t.Fatalf("linux/amd64 = %+v", linux)
	}
	if !strings.HasSuffix(pkg.BundleURL, "/"+tag+"/plugin.sigstore.json") || !strings.HasSuffix(pkg.ChecksumsURL, "/checksums.txt") {
		t.Fatalf("bundle %q checksums %q", pkg.BundleURL, pkg.ChecksumsURL)
	}
}

func TestRejectsMismatches(t *testing.T) {
	dir := t.TempDir()
	out := filepath.Join(dir, "repository.json")
	tag := "v" + manifestVersion(t)
	all := writeChecksums(t, dir, "darwin/arm64", "freebsd/amd64", "freebsd/arm64", "linux/amd64", "linux/arm64")
	if err := run("../../manifest.json", "marwen1337/silo-ambient-cinema", "v9.9.9", all, "", false, out); err == nil {
		t.Error("a tag that disagrees with manifest.json must fail")
	}
	partial := writeChecksums(t, dir, "linux/amd64")
	if err := run("../../manifest.json", "marwen1337/silo-ambient-cinema", tag, partial, "", false, out); err == nil {
		t.Error("a missing platform binary must fail")
	}
	if err := run("../../manifest.json", "not a repo", tag, all, "", false, out); err == nil {
		t.Error("a bad -repo must fail")
	}
}
