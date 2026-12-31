FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /life

FROM base AS build
COPY . .
RUN npm ci --no-audit --no-fund && npm run build:server

FROM base AS deps
COPY --from=build /life/dist/ ./
RUN npm ci --omit=dev --workspace @life/api --no-audit --no-fund

FROM build AS browser
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/chromium
RUN ./node_modules/.bin/playwright install --with-deps --only-shell chromium && chmod -R a+rX /opt/chromium
USER node
ENTRYPOINT ["node","deploy/browser.mjs"]

FROM base AS staging
COPY --from=deps /life/ ./
COPY deploy/proxy.mjs deploy/probe.mjs ./
USER node
RUN node --input-type=module -e "import {hash,verify} from 'argon2'; if(!await verify(await hash('synthetic'),'synthetic')) process.exit(1)"
STOPSIGNAL SIGTERM
ENTRYPOINT ["node","runtime.mjs"]
CMD ["serve"]

# Production targets are separate from synthetic staging and browser images.
FROM base AS production
COPY --from=deps /life/ ./
USER node
RUN node --input-type=module -e "import {hash,verify} from 'argon2'; if(!await verify(await hash('synthetic'),'synthetic')) process.exit(1)"
STOPSIGNAL SIGTERM
ENTRYPOINT ["node","runtime.mjs"]
CMD ["serve"]

FROM base AS production-edge
COPY deploy/production-edge.mjs ./
USER node
STOPSIGNAL SIGTERM
ENTRYPOINT ["node","production-edge.mjs"]
