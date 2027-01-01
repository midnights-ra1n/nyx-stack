# Database

Nyx keeps its data in [PocketBase](https://pocketbase.io). There are two ways to run it,
and the default needs nothing from you.

| | Built-in database (default) | External database (`nyx-db`, optional) |
| --- | --- | --- |
| Where it runs | Inside each server, on a random loopback port | On its own, as the `nyx-db` service or container |
| What to install | Nothing: it is part of `nyx-monitor` and `nyx-manager` | The `nyx-db` package or image, and a network path to it |
| Accounts | Each server has its own | The monitor and the manager share one set |
| Data | `/var/lib/nyx/monitor` and `/var/lib/nyx/manager` | `/var/lib/nyx/db` on the database host |
| Reachable from | Its own server only | The servers, over the network |
| Updates | With its server | By hand, before the servers |

Pick the built-in database unless you want one login for the monitor and the manager, or
the data on another machine. You can run the monitor and the manager on built-in
databases forever: nothing else depends on `nyx-db`.

## Built-in database

The first time you open a server, it asks where to keep its data. **Local** is the
built-in database: choose it and create your account. To skip the screen, as with
Ansible or Docker, set only `NYX_PB_EMAIL` and `NYX_PB_PASSWORD`, see
[configuration.md](configuration.md#servers).

The server unpacks PocketBase into its data directory and runs it on `127.0.0.1` with a
port chosen at start, so nothing outside the machine can reach it. Backups and updates
are those of the server: see [Backups](deployment.md#backups) and
[Updating](deployment.md#updating).

## External database

### 1. Install `nyx-db`

Install it where the data should live: on the machine of one of the servers, or on its
own. Use the same version as the servers, or a newer one.

**Packages**, on Debian, Ubuntu, RHEL, Fedora or Alma:

```sh
curl -fsSL https://github.com/midnights-ra1n/nyx-stack/releases/latest/download/install-server.sh | sudo sh -s -- db
```

To install a server on the same machine, add its name: `-- db monitor`. Without any name, the
installer asks. The `nyx-server` package holds the `nyx-db` service, generates a login in `/etc/nyx/db.env`, and the installer starts it on port 8090:

```sh
systemctl status nyx-db       # active (running)
sudo cat /etc/nyx/db.env      # NYX_PB_EMAIL and NYX_PB_PASSWORD
```

**Docker**: the `nyx-db` image, with a password you make with `openssl rand -hex 24`.
[With a shared database](deployment.md#with-a-shared-database) has a compose file with
both servers.

```yaml
services:
  db:
    image: ghcr.io/midnights-ra1n/nyx-db:stable
    restart: unless-stopped
    init: true
    environment:
      NYX_PB_EMAIL: nyx@localhost.invalid
      NYX_PB_PASSWORD: CHANGE-ME
    ports:
      - 192.168.1.20:8090:8090     # a private address only, see step 2
    volumes:
      - db-data:/data
volumes:
  db-data:
```

The login is only read at the first start, which creates the PocketBase superuser with
it. Changing it afterwards does not change the superuser.

### 2. Make it reachable, and only by the servers

That login reads and writes everything, so the port must not be open to the world. Up to 1.5.3,
whoever reached the port could also make an account without it: update, then look for accounts you
do not know in **Settings, Security, Accounts**.

| Servers are | Do this |
| --- | --- |
| On the same machine | Bind it to loopback: `NYX_BIND=127.0.0.1:8090` in `/etc/nyx/db.env`, then `sudo systemctl restart nyx-db`. Connect to `http://127.0.0.1:8090` |
| On the same private network | Allow 8090 from the servers' addresses only, as below. Connect to `http://192.168.1.20:8090` |
| Anywhere else | Put it behind an HTTPS reverse proxy and connect to `https://db.example.com`. The servers refuse plain HTTP to a public address |

Firewall, with the servers on `192.168.1.10`:

```sh
sudo ufw allow from 192.168.1.10 to any port 8090 proto tcp                    # Debian, Ubuntu
sudo firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=192.168.1.10 port port=8090 protocol=tcp accept' \
  && sudo firewall-cmd --reload                                                  # RHEL, Fedora, Alma
```

HTTPS with Caddy on the database host, which gets and renews the certificate. Bind
`nyx-db` to loopback first, as in the first row:

```
db.example.com {
	reverse_proxy 127.0.0.1:8090
}
```

### 3. Connect the servers

Do this on the monitor and on the manager, or on only one of them.

**From the first-start screen**: choose **Remote**, then enter the URL from step 2 and
the email and password from `/etc/nyx/db.env`. The server checks that it can sign in
before saving. Create the account on the first server; the second one then shows the
sign-in page.

**From variables**, which skip the screen, for Ansible or Docker. In
`/etc/nyx/monitor.env` and `/etc/nyx/manager.env`:

```sh
NYX_PB_URL=http://192.168.1.20:8090
NYX_PB_EMAIL=nyx@localhost.invalid
NYX_PB_PASSWORD=the password from /etc/nyx/db.env
```

Then `sudo systemctl restart nyx-monitor nyx-manager`. These files hold the database
password: keep them readable by root only, `sudo chmod 600 /etc/nyx/*.env`.

The choice is saved in `database.json`, mode 0600, in the server's data directory.

### Moving from the built-in database

Choosing a database never moves data. To carry a server's data over:

1. In **Settings, Backup**, download a backup of that server, with metrics history if
   you want its charts.
2. Stop the server and move `database.json` out of its data directory:
   `sudo systemctl stop nyx-monitor && sudo mv /var/lib/nyx/monitor/database.json /root/`.
3. Start it, choose **Remote**, and under **Restore from a backup** pick the file while
   creating the first account. See [Backups](deployment.md#from-the-web-interface).

Only the first server can restore this way, because restoring is offered while the
database has no account. The second server starts empty in the shared database, and its
old data stays in its own directory.

### Updating

`nyx-db` applies the schema changes that the servers rely on, so update it **first**,
then the servers. Skipping versions is fine: each release carries every schema change
since the first one, and `nyx-db` applies the missing ones in order.

- On the machine of a server, the **Update** button in **Settings, Updates** updates
  `nyx-db` too, in the right order, and saves its database first.
- On its own machine, run the command of [step 1](#1-install-nyx-db) again: it installs
  the latest release over the old one. Docker: `docker compose pull db && docker compose up -d db`.

A server newer than its database fails at start, see
[troubleshooting](troubleshooting.md#a-server-does-not-start-after-a-database-was-chosen).

### Backing up

Back up `/var/lib/nyx/db`, or the `db-data` volume, with `nyx-db` stopped. It holds the
data of both servers. **Settings, Backup** on either server also downloads everything in
it. The updater keeps the last three copies in `/var/backups/nyx` when it updates
`nyx-db` on a server's machine.

### Going back to the built-in database

Stop the server and remove the `NYX_PB_*` lines from its `.env` file if you set them.
Then put back the `database.json` you moved aside in
[Moving](#moving-from-the-built-in-database), and the server finds its old data again.
Or delete `database.json` and choose **Local** at the next start, to begin empty or from a
backup. The data in `nyx-db` stays there.

### Removing

```sh
sudo apt remove nyx-db    # or: sudo dnf remove nyx-db
```

The service stops; `/var/lib/nyx/db` and `/etc/nyx/db.env` stay until you delete them.
