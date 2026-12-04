#!/usr/bin/env bash
set -euo pipefail

GRADLE_VERSION="8.14.3"
GRADLE_HOME="$HOME/.local/gradle/gradle-${GRADLE_VERSION}"

if [ ! -x "${GRADLE_HOME}/bin/gradle" ]; then
  mkdir -p "$HOME/.local/gradle"
  (
    tmpdir="$(mktemp -d)"
    trap 'rm -rf "$tmpdir"' EXIT
    curl -fsSL "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" -o "$tmpdir/gradle.zip"
    unzip -q "$tmpdir/gradle.zip" -d "$tmpdir"
    rm -rf "$GRADLE_HOME"
    mv "$tmpdir/gradle-${GRADLE_VERSION}" "$GRADLE_HOME"
  )
fi

touch "$HOME/.bashrc"
sed -i '/case \$- in/,/esac/d' "$HOME/.bashrc" 2>/dev/null || true
PATH_LINE='export PATH="$HOME/.local/gradle/gradle-8.14.3/bin:$PATH"'
grep -qxF "$PATH_LINE" "$HOME/.bashrc" || echo "$PATH_LINE" >> "$HOME/.bashrc"
export PATH="${GRADLE_HOME}/bin:$PATH"

mkdir -p "$HOME/.gradle/init.d"
cat <<'EOF' > "$HOME/.gradle/init.d/maven-central-mirror.gradle"
def mirrorUrl = "https://maven-central.storage-download.googleapis.com/maven2/"
def redirectMavenCentral = { RepositoryHandler repos ->
    repos.all { repo ->
        if (repo instanceof MavenArtifactRepository) {
            def u = repo.url?.toString()
            if (u != null && (u.startsWith("https://repo.maven.apache.org/maven2") || u.startsWith("https://repo1.maven.org/maven2"))) {
                repo.setUrl(mirrorUrl)
            }
        }
    }
}
gradle.settingsEvaluated { settings ->
    redirectMavenCentral(settings.pluginManagement.repositories)
    redirectMavenCentral(settings.dependencyResolutionManagement.repositories)
}
gradle.projectsLoaded { g ->
    g.rootProject.allprojects { p ->
        redirectMavenCentral(p.buildscript.repositories)
    }
}
EOF

ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
if [ -x "$SDKMANAGER" ]; then
  (yes || true) | "$SDKMANAGER" --licenses >/dev/null 2>&1 || true
  if [ ! -d "$ANDROID_HOME/platforms/android-36" ]; then
    (yes || true) | "$SDKMANAGER" "platforms;android-36"
  fi
  if [ ! -d "$ANDROID_HOME/build-tools/35.0.0" ]; then
    (yes || true) | "$SDKMANAGER" "build-tools;35.0.0"
  fi
fi

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
gradle -p "$REPO_DIR" --no-daemon testDebugUnitTest assembleDebug --console=plain
