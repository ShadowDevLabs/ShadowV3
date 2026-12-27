# The home relay broker, FinalWisp, and the home app for every platform, in one image.
# Built by compose.home-relay.yaml; needs nothing but Docker.
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ENV CGO_ENABLED=0
RUN go build -trimpath -ldflags "-s -w" -o /out/broker ./broker
# The login site the app dials, fixed at build time so a renamed download can't point it elsewhere.
ARG ORIGIN
RUN case "$ORIGIN" in https://*) ;; *) echo "Set SHADOW_ACCOUNT_ORIGIN (https://...) in .env first" >&2; exit 1 ;; esac
RUN mkdir -p /out/apps && for t in windows/amd64 darwin/arm64 darwin/amd64 linux/amd64 linux/arm64; do \
      gui=""; [ "${t%/*}" = windows ] && gui="-H windowsgui"; \
      GOOS=${t%/*} GOARCH=${t#*/} go build -trimpath -ldflags "-s -w $gui -X main.origin=$ORIGIN" -o "/out/apps/${t%/*}-${t#*/}" ./app || exit 1; \
    done

FROM ghcr.io/theogbob/finalwisp:v2.1.0 AS finalwisp

FROM alpine:3
COPY --from=finalwisp /finalwisp /finalwisp
COPY --from=build /out/broker /broker
COPY --from=build /out/apps /apps
USER 65532:65532
ENTRYPOINT ["/broker"]
