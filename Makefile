# `make bins` needs a static-friendly toolchain: CI runs it inside rust:alpine.
VERSION := $(shell sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
ARCH ?= $(shell uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
# With its checksums, and the same version in server/go.mod. Kept here, as those published
# next to the files would be replaced along with them.
PB_VERSION := 0.44.0
PB_SHA256_amd64 := 0faf1f63189a89603050739ae7242db383112c076a7fb40edeb5cea052e41bd0
PB_SHA256_arm64 := 8113e853944f029c877f63ede8aa0924cefb88f16f836d347a1627f974ed46b7
PB_DOWNLOAD := https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v$(PB_VERSION)
LICENSE ?= GPL-3.0-or-later
# GitHub rewrites the `~` of default package names, so files are named by hand.
RPMARCH = $(if $(filter arm64,$(ARCH)),aarch64,x86_64)
NFPM := go run github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.49.2

.PHONY: test web desktop-ui bins agent agents server notifier pocketbase packages clean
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

# `agent/install.sh` and `agent/units` are copies, as Go embeds nothing from outside its module. A test compares them.
agent:
	cp packaging/install.sh agent/install.sh
	cp packaging/systemd/nyx-agent.service packaging/systemd/nyx-agent-helper.service agent/units/
	cd agent && CGO_ENABLED=0 GOOS=linux GOARCH=$(ARCH) go build -trimpath -ldflags '-s -w -X main.version=$(VERSION)' -o ../dist/linux-$(ARCH)/nyx-agent .

# What the monitor hands out. The release workflow signs SHA256SUMS: without it, the agents of
# hosts refuse the update unless root allowed it there (`nyx-agent allow unsigned_agent`).
agents:
	mkdir -p dist/agents
	cp dist/linux-amd64/nyx-agent dist/agents/nyx-agent-linux-x86_64
	cp dist/linux-arm64/nyx-agent dist/agents/nyx-agent-linux-aarch64
	cd dist/agents && sha256sum nyx-agent-linux-* > SHA256SUMS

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

packages: agents
	mkdir -p dist/packages
	for p in server agent; do \
	  sed 's/$${ARCH}/$(ARCH)/g; s/$${LICENSE}/$(LICENSE)/g' packaging/nfpm/$$p.yaml > dist/nfpm-$$p.yaml; \
	  VERSION=$(VERSION) ARCH=$(ARCH) $(NFPM) pkg --config dist/nfpm-$$p.yaml --packager deb --target dist/packages/nyx-$$p'_$(VERSION)-1_$(ARCH).deb' || exit 1; \
	  VERSION=$(VERSION) ARCH=$(ARCH) $(NFPM) pkg --config dist/nfpm-$$p.yaml --packager rpm --target dist/packages/nyx-$$p-$(VERSION)-1.$(RPMARCH).rpm || exit 1; \
	done

clean:
	rm -rf dist target web/dist
