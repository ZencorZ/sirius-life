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
a139246fed923eab9023798306368654b36ee0bb app/deploy/production-edge-acceptance/README.md
bba0c632b7f192b80ed59dae6a2e974a6858b4af app/deploy/production-edge-acceptance/caddy-wire.mjs
5ac277756c770e42336f17ac451ec55a977e2309 app/deploy/production-edge-acceptance/check-buckets-before.sql
0bab32841be84568c1092b3e3ca8b2abb4a06020 app/deploy/production-edge-acceptance/check-buckets.sql
5478a95e4466300c99824daaad82b0b58161e274 app/deploy/production-edge-acceptance/check-canaries.py
d9a29517e23e013c402006388e8e353eb732621a app/deploy/production-edge-acceptance/edge-wire.test.mjs
REVIEWED_HELPERS
[ "$(git rev-parse HEAD:app/deploy/production-ci/restore-toc.py)" = "91ca5fa4d34e875208e3704d856b7bb7d4c7682d" ] || { echo "Reviewed shared restore TOC helper changed" >&2; exit 1; }
echo "Exact 13 independently reviewed acceptance helper blobs and shared restore TOC verified"
[ "$(git rev-parse HEAD:app/deploy/production-ci/Caddyfile)" = "be4ffaa305a8b66b6bddb0c23091849b2a942d20" ] || { echo "Reviewed production-shape browser Caddy site changed" >&2; exit 1; }
[ "$(git rev-parse HEAD:app/deploy/production-ci/Caddyfile.wire)" = "1ceb2d82fa75093a72aaa41c86d77971f024ca49" ] || { echo "Reviewed disposable raw-wire Caddy config changed" >&2; exit 1; }
