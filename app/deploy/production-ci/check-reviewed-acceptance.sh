#!/bin/sh
# Assert exact reviewed helper objects (not just filenames). Run from repo root.
set -eu
while read -r expected path; do
  [ "$(git rev-parse "HEAD:$path")" = "$expected" ] || { echo "Reviewed acceptance helper changed: $path" >&2; exit 1; }
done <<'REVIEWED_HELPERS'
fb7e34ca8a9b7a49c94b85c5098a38fd90eea867 app/deploy/production-data-ci/README.md
543fd2c19c7a13cf924893d0f45779cbce27967d app/deploy/production-data-ci/archive.mjs
21434f7653118135312fdc8ebda0dcaf68f51f13 app/deploy/production-data-ci/archive.test.mjs
0bd4acf3f81525ad3281f49c5e16dfdac52c7489 app/deploy/production-data-ci/fixture.test.ts
5f52d080d08d697d80d69f9e6a69028226fe458b app/deploy/production-data-ci/legacy-seed.sql
f682c523af0b705c4702663db2568316528c8dc6 app/deploy/production-data-ci/post-upgrade-seed.sql
54cd323aa78ad7078d298b36f8e0baacfdeb01b0 app/deploy/production-data-ci/verify.sh
23f721369f7e5e9c8b45803ac15a7345564c3ba8 app/deploy/production-edge-acceptance/README.md
0e9ea0c6ccb962faa07520a8af71871c00b407c4 app/deploy/production-edge-acceptance/caddy-wire.mjs
f4f215bb916150e09d383934be0d0dee9b77874e app/deploy/production-edge-acceptance/check-buckets-before.sql
d395aa80ba72101ed5e1880b524c6ef2ae9bfaf0 app/deploy/production-edge-acceptance/check-buckets.sql
5478a95e4466300c99824daaad82b0b58161e274 app/deploy/production-edge-acceptance/check-canaries.py
d9a29517e23e013c402006388e8e353eb732621a app/deploy/production-edge-acceptance/edge-wire.test.mjs
REVIEWED_HELPERS
[ "$(git rev-parse HEAD:app/deploy/production-ci/restore-toc.py)" = "91ca5fa4d34e875208e3704d856b7bb7d4c7682d" ] || { echo "Reviewed shared restore TOC helper changed" >&2; exit 1; }
echo "Exact 13 independently reviewed acceptance helper blobs and shared restore TOC verified"
[ "$(git rev-parse HEAD:app/deploy/production-ci/Caddyfile)" = "599e58667de850a9e54ce8a9bb0a774687eed9b7" ] || { echo "Reviewed production-shape browser Caddy site changed" >&2; exit 1; }
[ "$(git rev-parse HEAD:app/deploy/production-ci/Caddyfile.wire)" = "6a82381e3c66f5c46e4e4b02fecf02b9bb923650" ] || { echo "Reviewed disposable raw-wire Caddy config changed" >&2; exit 1; }
