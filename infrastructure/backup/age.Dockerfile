# Fallback `age` for hosts without it installed: Alpine's packaged age (official repo, no
# downloaded binaries). Built on first use by _lib.sh as $AGE_IMAGE; runs with --network none.
FROM alpine:3.25
RUN apk add --no-cache age
ENTRYPOINT ["age"]
