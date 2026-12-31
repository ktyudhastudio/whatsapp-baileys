# Dipasang otomatis ke server sebagai Makefile (lihat .github/workflows/cd.yml).
.DEFAULT_GOAL := help
.PHONY: help ps up down restart pull logs

help: ## Tampilkan daftar perintah
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z_-]+:.*?## / {printf "  %-14s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

ps: ## Status container
	@docker compose ps

up: ## Jalankan container
	@docker compose up -d --remove-orphans

down: ## Hentikan container
	@docker compose down

restart: ## Restart app
	@docker compose restart app

pull: ## Tarik image terbaru lalu jalankan ulang
	@docker compose pull
	@docker compose up -d --remove-orphans

logs: ## Ikuti log (QR login muncul di sini)
	@docker compose logs -f --tail=100 app
