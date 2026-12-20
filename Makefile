.PHONY: build test vet fmt manifest repository-json clean build-all

BINARY=plugin
PLATFORMS=linux/amd64 linux/arm64 darwin/arm64 freebsd/amd64 freebsd/arm64
VERSION ?= $(shell git describe --tags --always 2>/dev/null | sed 's/^v//')
LDFLAGS=-s -w -X main.version=$(VERSION)

build:
	CGO_ENABLED=0 go build -trimpath -ldflags="$(LDFLAGS)" -o $(BINARY) .

test:
	go test ./...
	node --check web/ambient.js
	node --check web/cinema.js

vet:
	go vet ./...

fmt:
	gofmt -w .

# Prints the manifest the way Silo reads it from the binary.
manifest: build
	./$(BINARY) manifest

# Builds every release binary and checksums.txt into dist/, the same names
# the release workflow publishes. Useful for uploading a build by hand.
build-all:
	@mkdir -p dist
	@for platform in $(PLATFORMS); do \
		GOOS=$${platform%%/*} GOARCH=$${platform##*/} CGO_ENABLED=0 \
		go build -trimpath -ldflags="$(LDFLAGS)" -o dist/$(BINARY)-$${platform%%/*}-$${platform##*/} . || exit 1; \
	done
	@cd dist && sha256sum $(BINARY)-* > checksums.txt && cat checksums.txt

clean:
	rm -rf $(BINARY) dist
