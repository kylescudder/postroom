FROM oven/bun:1.4.4 AS build
WORKDIR /app
ENV HUSKY=0
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
ARG VITE_CLERK_PUBLISHABLE_KEY
ENV VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY
RUN bun run build

FROM oven/bun:1.4.4 AS runtime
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
