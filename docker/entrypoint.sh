#!/bin/sh
set -eu

# Keep FastEmbed's cache root writable for lock/metadata files while reusing
# the packaged model tree in-place. This avoids copying ~90 MB into /tmp on
# every container start and still supports arbitrary-UID/read-only-root runs.
mkdir -p /tmp/fastembed
for model in /opt/models/models--*; do
    if [ -d "${model}" ] && [ ! -e "/tmp/fastembed/${model##*/}" ]; then
        ln -s "${model}" "/tmp/fastembed/${model##*/}"
    fi
done

exec "$@"
