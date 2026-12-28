#!/bin/sh
set -eu
umask 077
signing_dir="$HOME/.config/growatt-monitor/android-signing"
mkdir -p "$signing_dir"
if [ -s "$signing_dir/release.p12" ] && [ -s "$signing_dir/release.properties" ]; then exit 0; fi
if [ -e "$signing_dir/release.p12" ] || [ -e "$signing_dir/release.properties" ]; then
  echo "Incomplete Android signing files. Restore the matching key and properties from your backup." >&2
  exit 1
fi
scratch=$(mktemp -d "$signing_dir/.prepare.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
openssl rand -hex 32 > "$scratch/password"
"${JAVA_HOME:?Set JAVA_HOME}/bin/keytool" -genkeypair -alias growatt-monitor -keyalg RSA -keysize 3072 \
  -storetype PKCS12 -keystore "$scratch/release.p12" -storepass:file "$scratch/password" \
  -validity 10000 -dname "CN=Growatt Monitor Personal Android Release"
{ printf 'password='; cat "$scratch/password"; } > "$scratch/release.properties"
ln "$scratch/release.p12" "$signing_dir/release.p12"
ln "$scratch/release.properties" "$signing_dir/release.properties"
