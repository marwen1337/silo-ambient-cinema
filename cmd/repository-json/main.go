// Command repository-json writes the Silo plugin repository index
// (repository.json) for one release of this plugin.
//
// Silo reads the index with encoding/json into its own structs, so the
// manifest is written in that shape: snake_case fields and enum numbers, the
// same as Silo's official catalog. The binaries' SHA-256 sums come from the
// release's checksums.txt.
//
//	go run ./cmd/repository-json \
//	  -repo marwen1337/silo-ambient-cinema -tag v0.1.0 \
//	  -checksums dist/checksums.txt -commit "$GITHUB_SHA" -bundle \
//	  -out repository.json
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"

	pluginv1 "github.com/Silo-Server/silo-plugin-sdk/pkg/pluginproto/silo/plugin/v1"
	publicmanifest "github.com/Silo-Server/silo-plugin-sdk/pkg/pluginsdk/manifest"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

type platformBinary struct {
	URL      string `json:"url"`
	Checksum string `json:"checksum"`
}

type catalogPackage struct {
	Manifest     *pluginv1.PluginManifest  `json:"manifest"`
	RepoURL      string                    `json:"repo_url"`
	ChecksumsURL string                    `json:"checksums_url"`
	BundleURL    string                    `json:"bundle_url,omitempty"`
	Binaries     map[string]platformBinary `json:"binaries"`
	Tag          string                    `json:"tag"`
	SourceCommit string                    `json:"source_commit,omitempty"`
}

type repositoryIndex struct {
	Plugins []catalogPackage `json:"plugins"`
}

var (
	repoPattern     = regexp.MustCompile(`^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`)
	tagPattern      = regexp.MustCompile(`^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$`)
	checksumPattern = regexp.MustCompile(`^([0-9a-f]{64})  (plugin-([a-z0-9]+)-([a-z0-9]+))$`)
	commitPattern   = regexp.MustCompile(`^[0-9a-f]{40}$`)
)

func main() {
	manifestPath := flag.String("manifest", "manifest.json", "plugin manifest.json")
	repo := flag.String("repo", "", "GitHub repository, owner/name")
	tag := flag.String("tag", "", "release tag, vMAJOR.MINOR.PATCH")
	checksumsPath := flag.String("checksums", "", "the release's checksums.txt")
	commit := flag.String("commit", "", "source commit of the release (optional)")
	bundle := flag.Bool("bundle", false, "the release carries plugin.sigstore.json")
	out := flag.String("out", "repository.json", "output file")
	flag.Parse()

	if err := run(*manifestPath, *repo, *tag, *checksumsPath, *commit, *bundle, *out); err != nil {
		fmt.Fprintln(os.Stderr, "repository-json:", err)
		os.Exit(1)
	}
}

func run(manifestPath, repo, tag, checksumsPath, commit string, bundle bool, out string) error {
	if !repoPattern.MatchString(repo) {
		return fmt.Errorf("-repo %q is not owner/name", repo)
	}
	if !tagPattern.MatchString(tag) {
		return fmt.Errorf("-tag %q is not vMAJOR.MINOR.PATCH", tag)
	}
	if commit != "" && !commitPattern.MatchString(commit) {
		return fmt.Errorf("-commit %q is not a full commit SHA", commit)
	}
	version := strings.TrimPrefix(tag, "v")

	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		return err
	}
	var source pluginv1.PluginManifest
	if err := (protojson.UnmarshalOptions{DiscardUnknown: true}).Unmarshal(raw, &source); err != nil {
		return fmt.Errorf("decode %s: %w", manifestPath, err)
	}
	if source.GetVersion() != version {
		return fmt.Errorf("%s has version %q but the tag is %s", manifestPath, source.GetVersion(), tag)
	}
	manifest := proto.Clone(&source).(*pluginv1.PluginManifest)
	// Catalog entries carry per-platform checksums instead of the
	// "__CHECKSUM__" placeholder a build fills in.
	manifest.Checksum = ""
	repoURL := "https://github.com/" + repo
	if err := publicmanifest.ValidateCatalogPresentation(manifest, repoURL); err != nil {
		return fmt.Errorf("manifest: %w", err)
	}

	download := repoURL + "/releases/download/" + tag + "/"
	binaries, err := readChecksums(checksumsPath, download)
	if err != nil {
		return err
	}
	for _, platform := range manifest.GetSupportedPlatforms() {
		key := platform.GetOs() + "/" + platform.GetArch()
		if _, ok := binaries[key]; !ok {
			return fmt.Errorf("manifest lists %s but the release has no binary for it", key)
		}
	}

	pkg := catalogPackage{
		Manifest:     manifest,
		RepoURL:      repoURL,
		ChecksumsURL: download + "checksums.txt",
		Binaries:     binaries,
		Tag:          tag,
		SourceCommit: commit,
	}
	if bundle {
		pkg.BundleURL = download + "plugin.sigstore.json"
	}

	var buf bytes.Buffer
	encoder := json.NewEncoder(&buf)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(repositoryIndex{Plugins: []catalogPackage{pkg}}); err != nil {
		return err
	}
	return os.WriteFile(out, buf.Bytes(), 0o644)
}

func readChecksums(path, download string) (map[string]platformBinary, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	binaries := map[string]platformBinary{}
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		m := checksumPattern.FindStringSubmatch(line)
		if m == nil {
			return nil, fmt.Errorf("%s: unexpected line %q", path, line)
		}
		binaries[m[3]+"/"+m[4]] = platformBinary{URL: download + m[2], Checksum: m[1]}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	if len(binaries) == 0 {
		return nil, fmt.Errorf("%s lists no plugin binaries", path)
	}
	keys := make([]string, 0, len(binaries))
	for key := range binaries {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	fmt.Fprintln(os.Stderr, "platforms:", strings.Join(keys, ", "))
	return binaries, nil
}
