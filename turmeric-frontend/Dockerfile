# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY public ./public
COPY src ./src
COPY tailwind.config.js postcss.config.js ./

# Build for same-origin reverse proxy (/api/* served via Nginx/Caddy) by default
ARG REACT_APP_SAME_ORIGIN=true
ARG REACT_APP_API_URL=
ARG REACT_APP_QR_BASE_URL=
ARG REACT_APP_EXPLORER_BASE_URL=
ARG REACT_APP_NETWORK_NAME=
ARG REACT_APP_CHATBOT_URL=

ENV REACT_APP_SAME_ORIGIN=$REACT_APP_SAME_ORIGIN \
    REACT_APP_API_URL=$REACT_APP_API_URL \
    REACT_APP_QR_BASE_URL=$REACT_APP_QR_BASE_URL \
    REACT_APP_EXPLORER_BASE_URL=$REACT_APP_EXPLORER_BASE_URL \
    REACT_APP_NETWORK_NAME=$REACT_APP_NETWORK_NAME \
    REACT_APP_CHATBOT_URL=$REACT_APP_CHATBOT_URL

RUN npm run build

FROM nginx:1.27-alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/build /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1/healthz || exit 1
