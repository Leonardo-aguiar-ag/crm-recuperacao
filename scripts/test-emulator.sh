#!/bin/sh
# firebase-tools 15 exige Java 21+ p/ emuladores Firestore/Storage.
# Runner GitHub: JDK 21 em JAVA_HOME_21_X64; senao procura /usr/lib/jvm/*21*;
# ultimo recurso baixa Temurin JRE 21 p/ /tmp (CI efemero).
set +e
java_major() { "$1/bin/java" -version 2>&1 | sed -n 's/.*version "\([0-9]*\).*/\1/p' | head -1; }
pick() { [ -n "$1" ] && [ -x "$1/bin/java" ] && [ "$(java_major "$1")" -ge 21 ] 2>/dev/null && echo "$1"; }
JH=$(pick "$JAVA_HOME_21_X64" || pick "$JAVA_HOME_25_X64" || pick "$JAVA_HOME" || true)
if [ -z "$JH" ]; then
  for d in /usr/lib/jvm/*21* /usr/lib/jvm/*25*; do JH=$(pick "$d" || true); [ -n "$JH" ] && break; done
fi
if [ -z "$JH" ]; then
  JH=/tmp/temurin-jre21
  if [ ! -x "$JH/bin/java" ]; then
    mkdir -p "$JH"
    curl -sL "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jre/hotspot/normal/eclipse" | tar xz -C "$JH" --strip-components=1
  fi
fi
export JAVA_HOME="$JH"
export PATH="$JAVA_HOME/bin:$PATH"
java -version
firebase emulators:exec --project demo-crm-recuperacao --only firestore,storage "node --test test/emulator-security.test.js" > /tmp/emulator-ci.log 2>&1
code=$?
cat /tmp/emulator-ci.log
if [ "$code" -ne 0 ]; then
  echo "::error::Alertar falha do CI"
  { echo "code=$code JH=$JH"; grep -a -m 8 -E "not ok|evaluation error" /tmp/emulator-ci.log; } | while IFS= read -r line; do echo "::error::$line"; done
fi
exit $code
