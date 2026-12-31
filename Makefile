-include .postman/.env

.DEFAULT_GOAL := help
.PHONY: help \
	install dev start typecheck \
	build up down restart logs sh clean \
	release-stage release-prod release-remove releases \
	postman-login postman-lint postman-diff postman-push postman-check-clean postman-pull

# Group headers use `##@ Name`, targets use `## description`.
##@ General

help: ## Show this help
	@awk 'BEGIN {FS = ":.*?## "} \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5); next } \
		/^[a-zA-Z_-]+:.*?## / { printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@echo

##@ Development

install: ## Install dependencies
	bun install

dev: ## Run locally with hot reload
	bun run dev

start: ## Run locally without hot reload
	bun run start

typecheck: ## Type-check the project
	bun run typecheck

##@ Docker

build: ## Build/rebuild the docker image
	docker compose build

up: ## Start the app in docker (detached)
	docker compose up -d --build

down: ## Stop and remove the docker containers
	docker compose down

restart: down up ## Restart the docker containers

logs: ## Follow docker container logs
	docker compose logs -f app

sh: ## Open a shell inside the running container
	docker compose exec app sh

clean: ## Remove containers, volumes and dangling images created by this project
	docker compose down -v --rmi local

##@ Release

release-stage: ## Release to stage from origin/develop: make release-stage VERSION=v0.1.0-rc.1
	@$(call release,stage,develop,^v[0-9]+\.[0-9]+\.[0-9]+-rc\.[0-9]+$$,v0.1.0-rc.1,--prerelease)

release-prod: ## Release to production from origin/main: make release-prod VERSION=v0.1.0
	@$(call release,production,main,^v[0-9]+\.[0-9]+\.[0-9]+$$,v0.1.0,--latest)

release-remove: ## Cancel and delete a release and its tag: make release-remove VERSION=v0.1.0-rc.1
	@test -n "$(VERSION)" || { echo "Usage: make release-remove VERSION=v0.1.0-rc.1"; exit 1; }
	@gh release view "$(VERSION)" --json tagName,isPrerelease,publishedAt >/dev/null || exit 1; \
	echo ""; \
	echo "  Remove release $(VERSION)"; \
	echo "  This cancels its running deployment and deletes the release and tag."; \
	echo "  Anything already deployed stays on the server."; \
	echo ""; \
	printf "Remove it? [y/N] "; read ans; \
	[ "$$ans" = y ] || [ "$$ans" = Y ] || { echo "Kept $(VERSION). Nothing changed."; exit 0; }; \
	for id in $$(gh run list --workflow cd.yml --branch "$(VERSION)" --json databaseId,status --jq '.[] | select(.status != "completed") | .databaseId'); do \
		gh run cancel $$id; \
	done; \
	gh release delete "$(VERSION)" --cleanup-tag --yes && { git tag -d "$(VERSION)" >/dev/null 2>&1 || true; } && echo "Removed $(VERSION)."

releases: ## List recent releases
	@gh release list --limit 10

# $(1) environment, $(2) branch, $(3) version pattern, $(4) example, $(5) gh flag
define release
echo "$(VERSION)" | grep -Eq '$(3)' || { echo "Usage: make $@ VERSION=$(4)"; exit 1; }; \
git fetch -q origin $(2) || exit 1; \
echo ""; \
echo "  Release $(VERSION) to $(1)"; \
echo "  From origin/$(2): $$(git log -1 --format='%h %s' origin/$(2))"; \
echo ""; \
printf "Ready to ship? [y/N] "; read ans; \
[ "$$ans" = y ] || [ "$$ans" = Y ] || { echo "No problem, nothing was released."; exit 0; }; \
gh release create "$(VERSION)" --target "$$(git rev-parse origin/$(2))" --generate-notes $(5) && \
echo "Deploying to $(1). Follow it with: gh run watch"
endef

##@ Postman
# Collection lives in postman/ (v3 format), bound to the WABAILEYS workspace
# via .postman/resources.yaml. API key goes in .postman/.env (POSTMAN_API_KEY).

postman-login:
	@if [ -z "$(POSTMAN_API_KEY)" ]; then echo "Fill POSTMAN_API_KEY in .postman/.env first."; exit 1; fi
	@postman login --with-api-key "$(POSTMAN_API_KEY)" > /dev/null
	@postman whoami

postman-lint: postman-login ## Lint the local collection (same check as push)
	@postman workspace lint

postman-diff: postman-login ## Preview local vs workspace differences (read-only)
	@postman workspace diff

postman-push: postman-login ## Push postman/ to the Postman workspace
	@postman workspace push --yes

# Pull overwrites local files, so it is refused while postman/ has uncommitted changes.
postman-check-clean:
	@if [ -n "$$(git status --porcelain -- postman)" ]; then \
		echo "postman/ has uncommitted changes. Commit or stash first."; \
		git status --short -- postman; \
		exit 1; \
	fi

postman-pull: postman-check-clean postman-login ## Pull from the Postman workspace (asks for confirmation)
	@postman workspace diff
	@postman workspace pull
