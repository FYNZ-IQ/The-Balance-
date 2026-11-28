# Deploying Case Files

This puts the app on the organization's server with HTTPS, using Docker. The steps assume an
Ubuntu 22.04 or 24.04 server with a public IP address and a domain name you control. Adjust
package commands for other Linux distributions.

## 1. Prepare the server (once)

Do these as an administrator on the server.

1. **Encrypt the disk.** If the server was installed without full-disk encryption (LUKS),
   ask the hosting provider whether it can be enabled, or put Docker's data on an encrypted
   volume. The app encrypts notes and files itself, but disk encryption also protects logs and
   the database's own files.
2. **SSH by key only.** In `/etc/ssh/sshd_config` set `PasswordAuthentication no` and
   `PermitRootLogin no`, then `sudo systemctl restart ssh`.
3. **Firewall:** allow only SSH, HTTP and HTTPS.
   ```
   sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
   ```
4. **Automatic security updates:** `sudo apt install unattended-upgrades fail2ban`.
5. **Docker:** install Docker Engine and the compose plugin from docs.docker.com.
6. **Clock:** authenticator codes depend on the time. Check `timedatectl` shows
   "System clock synchronized: yes".

## 2. DNS

Create an `A` record for the app's address, for example `cases.thebalanceorg.com`, pointing to
the server's IP address. Caddy gets the HTTPS certificate automatically once this resolves.

## 3. Install

```
sudo mkdir -p /opt/balance && sudo chown $USER /opt/balance && cd /opt/balance
git clone https://github.com/FYNZ-IQ/The-Balance-.git
cd The-Balance-/case-files
cp .env.example .env
docker compose run --rm --no-deps app node scripts/gen-keys.js
```

Paste the printed values into `.env`, fill in `BASE_URL` and `CASE_FILES_DOMAIN`, then:

```
chmod 600 .env
docker compose up -d --build
docker compose exec app node scripts/create-admin.js "System Admin Name" admin@example.org
```

Open the printed setup link, choose a password and scan the QR code with an authenticator app.
Sign in, open **People**, and add everyone else. Each person gets a one-time setup link to send
them privately (not by group chat). Use the same email they use in GHL.

## 4. Keys: the most important part

- `DATA_KEY_1` decrypts every note and document. **If it is lost, the data is gone. If it
  leaks together with a database copy, the data is exposed.**
- Keep a copy of `.env` somewhere other than the server and other than the backups: for
  example printed and sealed in the office safe, plus one with the Executive Director.
- To rotate a key, add `DATA_KEY_2`, set `DATA_KEY_CURRENT=2` and restart. Keep `DATA_KEY_1`:
  older data still uses it.

## 5. Backups

Install [age](https://age-encryption.org) and create a backup key pair on a separate computer:
`age-keygen -o balance-backup.key`. Keep that file off the server. Put its public key (the line
starting `age1`) in the server's environment as `BACKUP_RECIPIENT` and schedule the script:

```
crontab -e
15 2 * * * cd /opt/balance/The-Balance-/case-files && BACKUP_RECIPIENT=age1... ./scripts/backup.sh >> backups/backup.log 2>&1
```

Copy the files in `backups/` to a second location (another server, or an encrypted external
drive) every week. Every three months, restore one backup onto a test machine to prove it works:

```
age -d -i balance-backup.key casefiles-XXXX.sql.gz.age | gunzip | psql <test database>
```

A backup is only readable together with `.env` (for the data keys) and the backup private key.

## 6. Updating

```
cd /opt/balance/The-Balance-/case-files
git pull
docker compose up -d --build
```

Database changes apply automatically on start.

## 7. Before real case data goes in

- [ ] The Advisory and Ethics Committee has approved the access table in the README.
- [ ] An independent security check (penetration test) of the live app.
- [ ] A backup has been restored successfully on another machine.
- [ ] `.env` copies are stored safely off the server.
- [ ] `REQUIRE_GHL_LAUNCH=true` once the GHL menu works for everyone.
- [ ] A written plan for a lost phone or a suspected break-in: who to call, how to deactivate
      accounts (People page), how to rotate keys.

## Monthly checks

- Audit log page shows "Integrity check passed". Filter on `emergency` and `refused` and review.
- `docker compose ps` shows all three services healthy; `sudo apt list --upgradable` is short.
- People page: deactivate anyone who has left.
