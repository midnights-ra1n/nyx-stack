# `make bins` needs a static-friendly toolchain: CI runs it inside rust:alpine.
VERSION := $(shell sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
ARCH ?= $(shell uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
# With its checksums, and the same version in server/go.mod. Kept here, as those published
# next to the files would be replaced along with them.
PB_VERSION := 0.43.3
PB_SHA256_amd64 := 9e34bd66faa6fbb972d17964f980a47947c1f1e8175edaecc9ad02845f07f607
PB_SHA256_arm64 := 003b7f6a7046bd6643df71cb9f467e452b64c0a57294ba84f71966e409a7e366
PB_DOWNLOAD := https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v$(PB_VERSION)
LICENSE ?= GPL-3.0-or-later
# GitHub rewrites the `~` of default package names, so files are named by hand.
RPMARCH = $(if $(filter arm64,$(ARCH)),aarch64,x86_64)
NFPM := go run github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.43.0

.PHONY: test web desktop-ui bins agent server notifier pocketbase packages clean
test:
	cargo test --workspace
	cd agent && go vet ./... && go test ./...
	cd server && go vet ./... && go test ./...
	cd notifier && go test -tags goolm ./...
	cd web && pnpm test
	cd relay && pnpm install --frozen-lockfile && pnpm test && pnpm run check
	sh packaging/next-version.test.sh
	sh packaging/update.test.sh
	sh packaging/install-server.test.sh
	python3 homeassistant/tests/test_units.py
	node homeassistant/tests/card.test.mjs

web:
	cd web && pnpm install --frozen-lockfile && pnpm vite build --mode monitor && pnpm vite build --mode manager

# The desktop app's home page: the web dashboard, into desktop/ui/home.
desktop-ui:
	cd web && pnpm install --frozen-lockfile && pnpm vite build --mode desktop

# Run `make pocketbase` first: the servers and nyx-db embed it.
bins:
	NYX_PB_BIN="$(CURDIR)/dist/pb/$(ARCH)/pocketbase" cargo build --release -p nyx-monitor -p nyx-manager -p nyx-db -p nyx-mcp
	mkdir -p dist/linux-$(ARCH)
	cp target/release/nyx-monitor target/release/nyx-manager target/release/nyx-db target/release/nyx-mcp dist/linux-$(ARCH)/

# `agent/install.sh` is a copy, as Go embeds nothing from outside its module. A test compares them.
agent:
	cp packaging/install.sh agent/install.sh
	cd agent && CGO_ENABLED=0 GOOS=linux GOARCH=$(ARCH) go build -trimpath -ldflags '-s -w -X main.version=$(VERSION)' -o ../dist/linux-$(ARCH)/nyx-agent .

# The server in Go, not shipped yet: docs/development.md. Go embeds nothing from outside its
# module, hence the copies; a test compares the migrations. Run `make web` first.
server:
	rm -f server/pb_migrations/*.js
	cp pb/pb_migrations/*.js server/pb_migrations/
	for r in monitor manager; do rm -rf server/ui/$$r && mkdir -p server/ui/$$r && cp -R web/dist/$$r/. server/ui/$$r/ && touch server/ui/$$r/.keep || exit 1; done
	cd server && CGO_ENABLED=0 GOOS=linux GOARCH=$(ARCH) go build -trimpath -ldflags '-s -w -X main.version=$(VERSION)' -o ../dist/linux-$(ARCH)/nyx-server .

notifier:
	# goolm: the pure Go Olm of mautrix, for encrypted Matrix without cgo.
	cd notifier && CGO_ENABLED=0 GOARCH=$(ARCH) go build -tags goolm -trimpath -ldflags '-s -w' -o ../dist/linux-$(ARCH)/nyx-notify .

# nfpm does not expand variables in `contents`, hence the sed in `packages`.
pocketbase:
	mkdir -p dist/pb/$(ARCH)
	cd dist/pb && curl -fsSLO $(PB_DOWNLOAD)/pocketbase_$(PB_VERSION)_linux_$(ARCH).zip \
	  && echo "$(PB_SHA256_$(ARCH))  pocketbase_$(PB_VERSION)_linux_$(ARCH).zip" | sha256sum -c - && unzip -o -q pocketbase_$(PB_VERSION)_linux_$(ARCH).zip pocketbase -d $(ARCH)

packages:
	mkdir -p dist/packages
	for p in server agent; do \
	  sed 's/$${ARCH}/$(ARCH)/g; s/$${LICENSE}/$(LICENSE)/g' packaging/nfpm/$$p.yaml > dist/nfpm-$$p.yaml; \
	  VERSION=$(VERSION) ARCH=$(ARCH) $(NFPM) pkg --config dist/nfpm-$$p.yaml --packager deb --target dist/packages/nyx-$$p'_$(VERSION)-1_$(ARCH).deb' || exit 1; \
	  VERSION=$(VERSION) ARCH=$(ARCH) $(NFPM) pkg --config dist/nfpm-$$p.yaml --packager rpm --target dist/packages/nyx-$$p-$(VERSION)-1.$(RPMARCH).rpm || exit 1; \
	done

clean:
	rm -rf dist target web/dist
