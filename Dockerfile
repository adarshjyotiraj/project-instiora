# syntax=docker/dockerfile:1

FROM node:20-alpine AS build
WORKDIR /workspace
RUN npm install --global pnpm@10.17.1

COPY .npmrc package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/student-web/package.json apps/student-web/package.json
COPY apps/staff-web/package.json apps/staff-web/package.json
COPY packages/portal-ui/package.json packages/portal-ui/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN MONGOMS_DISABLE_POSTINSTALL=1 pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM build AS api-package
RUN pnpm --filter @instiora/api deploy --prod --legacy /opt/api

FROM node:20-alpine AS api
ENV NODE_ENV=production
WORKDIR /workspace
COPY --from=api-package --chown=node:node /opt/api ./apps/api
USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/server.js"]

FROM nginx:1.28-alpine AS portal
COPY infra/nginx/portal.conf /etc/nginx/conf.d/default.conf

FROM portal AS student-web
COPY --from=build /workspace/apps/student-web/dist/ /usr/share/nginx/html/

FROM portal AS staff-web
COPY --from=build /workspace/apps/staff-web/dist/ /usr/share/nginx/html/

FROM nginx:1.28-alpine AS gateway
COPY infra/nginx/default.conf /etc/nginx/conf.d/default.conf
