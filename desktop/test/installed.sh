#!/usr/bin/env bash
# Installs the packaged app on a disposable computer, adds the onesetup command, uses it in a new terminal, and removes
# it again. It changes PATH and installs software, so it only runs on GitHub's runners.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "This test is for GitHub Actions only." >&2; exit 1; }
cd "$(dirname "$0")/../release"
version=$(node -p "require('../package.json').version")

expect() { # what, wanted, actual
  if [ "$2" != "$3" ]; then echo "FAILED: $1: expected '$2', got '$3'" >&2; exit 1; fi
  echo "ok - $1"
}

case "$RUNNER_OS" in
  Windows)
    data="$(cygpath "$LOCALAPPDATA")/onesetup-cli"
    saved_path() { powershell.exe -NoProfile -Command "[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')" | tr -d '\r'; }
    # What a new terminal gets: PATH as it is saved for the computer and the account.
    new_terminal() { powershell.exe -NoProfile -Command "\$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User'); $1" | tr -d '\r'; }
    before=$(saved_path)
    # Without this setting Git Bash turns /S into a path, and the uninstaller waits for a click.
    MSYS2_ARG_CONV_EXCL="*" ./Onesetup-"$version"-windows-setup.exe /S
    app=$(find "$(cygpath "$LOCALAPPDATA")/Programs" -maxdepth 2 -name Onesetup.exe | head -1)
    "$app" --install-terminal-command
    expect 'a new terminal finds the command' "$version" "$(new_terminal 'onesetup --version')"
    expect 'the app runs the command without Node.js' "$version" "$(powershell.exe -NoProfile -Command "\$env:Path = \"\$env:SystemRoot\\System32\"; & \"\$env:LOCALAPPDATA\\onesetup-cli\\bin\\onesetup.cmd\" --version" | tr -d '\r')"
    MSYS2_ARG_CONV_EXCL="*" "$(dirname "$app")/Uninstall Onesetup.exe" /S
    # The uninstaller continues in the background.
    for _ in $(seq 60); do [ -e "$app" ] || [ -e "$data" ] || break; sleep 1; done
    expect 'uninstalling the app removes the command' gone "$([ -e "$data" ] && echo left || echo gone)"
    expect 'PATH is as it was' "${before%;}" "$(saved_path)"
    ;;
  macOS)
    app="$PWD/mac-arm64/Onesetup.app/Contents/MacOS/Onesetup"
    data="$HOME/.local/share/onesetup-cli"
    export SHELL=/bin/zsh
    "$app" --install-terminal-command
    expect 'a new terminal finds the command' "$version" "$(env PATH="$PATH" zsh -lic 'onesetup --version' 2>/dev/null | tail -1)"
    expect 'the app runs the command without Node.js' "$version" "$(env PATH=/usr/bin:/bin "$data/bin/onesetup" --version)"
    "$app" --remove-terminal-command
    expect 'removing works' gone "$([ -e "$data" ] && echo left || echo gone)"
    ;;
  Linux)
    sudo apt-get install -y -qq ./*.deb >/dev/null
    app=$(dpkg -L onesetup-desktop | grep -E '^/opt/Onesetup/onesetup[^/.]*$' | head -1)
    data="$HOME/.local/share/onesetup-cli"
    export SHELL=/bin/bash
    xvfb-run -a "$app" --install-terminal-command
    expect 'a new terminal finds the command' "$version" "$(bash -ic 'onesetup --version' 2>/dev/null | tail -1)"
    # The runner has Node.js in its system folders, so a folder with only the basics stands in for PATH.
    mkdir -p "$RUNNER_TEMP/basics" && ln -sf /usr/bin/dirname "$RUNNER_TEMP/basics/dirname"
    expect 'the app runs the command without Node.js' "$version" "$(env PATH="$RUNNER_TEMP/basics" "$data/bin/onesetup" --version)"
    xvfb-run -a "$app" --remove-terminal-command
    expect 'removing works' gone "$([ -e "$data" ] && echo left || echo gone)"
    chmod +x ./*.AppImage
    APPIMAGE_EXTRACT_AND_RUN=1 xvfb-run -a ./*.AppImage --no-sandbox --install-terminal-command
    expect 'the command from the AppImage works' "$version" "$(bash -ic 'onesetup --version' 2>/dev/null | tail -1)"
    ;;
esac
