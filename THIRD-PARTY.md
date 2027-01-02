# Third-party software

Nyx is licensed under GPL-3.0-or-later, which is compatible with every component it
links. The full dependency lists are in `Cargo.lock`, `web/pnpm-lock.yaml` and
`notifier/go.sum`.

## Main components

| Software | Licence | Use |
| --- | --- | --- |
| [PocketBase](https://ganigeorgiev.com/pocketbase/pocketbase) | MIT | Database. Its unmodified executable is embedded in `nyx-monitor`, `nyx-manager` and `nyx-db`, and runs as a child process |
| [Shoutrrr](https://github.com/nicholas-fedor/shoutrrr), maintained fork | MIT | Notification delivery, in the separate `nyx-notify` program |
| [Ubuntu font](https://design.ubuntu.com/font), through `@fontsource` | Ubuntu Font Licence 1.0 | UI typeface, served by Nyx. See below |
| [Hugeicons](https://github.com/hugeicons/hugeicons), the free Stroke Rounded set | MIT | UI icons, in the web interface and the desktop app. The Pro styles are not free software: never add them here |
| [Simple Icons](https://simpleicons.org) | CC0-1.0 | Proxmox mark in the host list. Proxmox is a trademark of Proxmox Server Solutions GmbH |
| [React](https://react.dev) | MIT | UI |
| [Tailwind CSS](https://tailwindcss.com) | MIT | UI |
| [Tauri](https://tauri.app) and its plugins, [notify-rust](https://github.com/hoodie/notify-rust) | MIT or Apache-2.0 | The desktop app in `desktop/`, with its own `desktop/src-tauri/Cargo.lock`. Its settings page also bundles the Ubuntu font |
| [keyring-core](https://github.com/open-source-cooperative/keyring-core) and its stores | MIT or Apache-2.0 | The desktop app's server passwords, in the system keychain. On Linux it builds libdbus from source (AFL-2.1 or GPL-2.0-or-later, used under the GPL) |

## Every licence in the tree

Checked against the Rust crates in the build, the 3 Go modules of `nyx-agent`, the 15 of `nyx-notify`
and the web dependencies.

| Licence | Components | With GPL 3 |
| --- | --- | --- |
| MIT, BSD, ISC, Zlib, Unlicense | Most of the tree, all of `nyx-agent` and all of `nyx-notify` | Compatible |
| Apache-2.0 | `ring`, `aws-lc-rs`, `aws-lc-sys`, `minijinja`, `flagset`, `sync_wrapper`, `target-lexicon` | Compatible with version 3, not with version 2 alone |
| MPL-2.0 | `webauthn-rs` and its companion crates, `crypto-glue`, `option-ext` | Compatible, none of them opts out |
| Unicode-3.0 | ICU and Unicode data crates | Compatible |
| CDLA-Permissive-2.0 | `webpki-roots`, `webpki-root-certs` (data) | Compatible |
| EPL-2.0 with EDL-1.0 | `paho.golang`, in `nyx-notify` | Used under the BSD-style EDL-1.0 |

`ring` and `aws-lc` no longer carry the old OpenSSL licence, whose advertising clause
would conflict with the GPL.

## Beszel

These parts of the agent come from the one of [Beszel](https://github.com/henrygd/beszel), under the
MIT licence:

- the way `agent/services.go` follows systemd services
- the wear of eMMC flash, in `agent/smart.go`
- Intel's graphics cards, in `agent/hardware.go`
- the fans, in `agent/proc.go`
- part of the sandbox of `packaging/systemd/nyx-agent.service`

> MIT License
>
> Copyright (c) 2024 henrygd
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

## The Ubuntu font

The Ubuntu Font Licence is a font licence, not a software one, and it is not a GPL
licence. The font files are data served to the browser, shipped alongside Nyx rather
than linked into its code. They stay unmodified, and their licence is in
[licenses/UFL-1.0.txt](licenses/UFL-1.0.txt), which packages and images include.
