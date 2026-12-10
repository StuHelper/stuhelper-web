.PHONY: check build dev setup
check:
	pnpm exec stuhelper-check repository
	pnpm exec stuhelper-check standards --gates=fe-query,sdk-domains
	pnpm run check:docs
	pnpm run check
	pnpm exec stuhelper-check workflows
build:
	pnpm run build
dev:
	pnpm run dev

setup:
	LEFTHOOK=0 pnpm install --frozen-lockfile
