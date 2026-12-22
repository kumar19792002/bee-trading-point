#!/bin/bash
# Double-click after putting new histdata zips in the "zips" folder.
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null; then
  echo "Python 3 is needed. Get it from https://www.python.org/downloads/ and run this again."
else
  python3 tools/convert.py
fi
echo; read -r -p "Press Return to close."
