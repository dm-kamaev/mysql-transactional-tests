publish: test_coverage build
	npm publish --access public;

test_coverage: prisma_generate
	npx jest --coverage

test_badge: test_coverage
	npx jest-coverage-badges

ci: lint check_ts
	mv test/mysql.config.ci.json test/mysql.config.json;
	make test_coverage;
	make build;

lint:
	npx eslint src/ test/;

lint_fix:
	npx eslint --fix src/ test/;

check_ts: prisma_generate
	npx tsc --noEmit;

test: prisma_generate
	npx jest;

# build: lint
# 	rm -rf dist;
# 	npx tsc
# 	rm -rf dist/test dist/example;
# 	mv dist/src/* dist;
# 	rm -rf dist/src;

build: lint
	rm -rf mysql mysql2 prisma core;
	echo "Building MySQL ===>";
	npx tsc -p tsconfig.mysql.json;
	# mv mysql/mysql/* mysql;
	# rm -rf mysql/mysql;

	echo "Building MySQL2 ===>";
	npx tsc -p tsconfig.mysql2.json;
	# mv mysql2/mysql2/* mysql2;
	# rm -rf mysql2/mysql2;

	echo "Building Prisma ===>";
	npx tsc -p tsconfig.prisma.json;


prisma_generate:
	npx prisma generate --schema test/prisma/schema.prisma;

.PHONY: test