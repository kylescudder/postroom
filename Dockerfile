FROM oven/bun:1.4.5 AS build
WORKDIR /app
ENV HUSKY=0
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.4.5 AS runtime
WORKDIR /app
ARG SOURCE_REVISION
ENV SOURCE_REVISION=$SOURCE_REVISION
ENV NODE_ENV=production HUSKY=0 HOST=0.0.0.0 PORT=3016
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/src ./src
COPY --from=build /app/drizzle ./drizzle
USER bun
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 CMD ["bun", "server/health.ts"]
EXPOSE 3016
CMD ["bun", "server/index.ts"]
