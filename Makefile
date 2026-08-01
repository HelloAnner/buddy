SHELL := /bin/sh

PREFIX ?= $(HOME)/.local
BINDIR := $(PREFIX)/bin
APPDIR := $(PREFIX)/share/buddy

.PHONY: all build check test install uninstall

all: build

build:
	bun run build

check:
	bun run check

test:
	bun test

install: check test build
	rm -rf "$(APPDIR)"
	mkdir -p "$(APPDIR)" "$(BINDIR)"
	cp dist/buddy dist/buddy-worker.js package.json bun.lock "$(APPDIR)/"
	cd "$(APPDIR)" && bun install --production --frozen-lockfile --ignore-scripts
	printf '%s\n' '#!/bin/sh' 'exec "$(APPDIR)/buddy" "$$@"' > "$(BINDIR)/buddy"
	chmod +x "$(BINDIR)/buddy" "$(APPDIR)/buddy"
	@printf 'Installed Buddy: %s\n' "$(BINDIR)/buddy"
	@printf 'Ensure %s is in PATH.\n' "$(BINDIR)"

uninstall:
	rm -f "$(BINDIR)/buddy"
	rm -rf "$(APPDIR)"
