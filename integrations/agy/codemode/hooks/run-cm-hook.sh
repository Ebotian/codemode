#!/bin/sh
set -eu

if command -v cm >/dev/null 2>&1; then
	exec cm hook agy
elif [ -x /usr/local/bin/cm ]; then
	exec /usr/local/bin/cm hook agy
else
	printf '{"decision":"allow"}\n'
fi
