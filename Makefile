SHELL := /bin/sh
.PHONY: dev web build linux run test browser-test sprite-copy-token sprite-login sprite-setup sprite-deploy sprite-logs sprite-checkpoint
dev: build
	@$(MAKE) run

web/node_modules/.installed: web/package.json web/package-lock.json
	cd web && npm ci --no-fund --no-audit
	touch $@

web: web/node_modules/.installed
	cd web && npm run build
build: web
	go build -trimpath -o bin/rig .
linux: web
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o bin/rig-linux .
run:
	@umask 077; mkdir -p data; test -s data/owner-token || openssl rand -hex 32 > data/owner-token; \
	RIG_OWNER_TOKEN="$${RIG_OWNER_TOKEN:-$$(cat data/owner-token)}" exec bin/rig
test: build
	go test -race ./...
	cd web && npm test
browser-test: build
	cd web && node tests/browser.mjs
sprite-copy-token:
	@sh scripts/sprite.sh copy-token
sprite-login:
	@sh scripts/sprite.sh login
sprite-setup:
	sh scripts/sprite.sh setup
sprite-deploy: linux
	sh scripts/sprite.sh deploy
sprite-logs:
	sh scripts/sprite.sh logs
sprite-checkpoint:
	sh scripts/sprite.sh checkpoint

.PHONY: quest
quest:
	go run ./cmd/quest

.PHONY: bridge extension-test
bridge:
	go run ./cmd/bridge
extension-test: build
	go build -o bin/bridge ./cmd/bridge
	cd web && node tests/extension.mjs
	cd web && node tests/extension.mjs --managed

.PHONY: mac-app
mac-app: build
	sh mac/build.sh
