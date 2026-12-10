| You want | Take |
| --- | --- |
| **The server** (monitor and manager) | `curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/download/v@VERSION@/install-server.sh \| sudo sh`, or the `nyx-server` package, or the [Docker images](https://github.com/midnights-ra1n/nyx-stack/blob/stable/docs/deployment.md) |
| **The agent**, on each machine to monitor | The line that **Add host** gives in the monitor, or the `nyx-agent` package |
| **The desktop app** | `nyx-desktop`: `.dmg` for macOS, `-setup.exe` for Windows, `.deb`, `.rpm` or `.AppImage` for Linux |
| **The Home Assistant integration** | `nyx-home-assistant.zip` |

`amd64`, `x64` and `x86_64` are ordinary PCs, `arm64` and `aarch64` ARM ones. `latest.json` and the bare `nyx-agent-linux-*` files are for the updaters. `SHA256SUMS` is signed: see [how to check it](https://github.com/midnights-ra1n/nyx-stack/blob/stable/docs/security.md#checking-a-release).

**Servers installed from packages up to 1.4.2:** their **Update** button cannot install this version, as the server packages became one. Run the line above once. It saves the databases first, and keeps your data and settings.
