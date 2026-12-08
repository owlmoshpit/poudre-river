# VPS Deployment Guide

`poudre-river` requires only **Python 3.12+** (stdlib only — no virtualenv, no npm, no database). Typical memory footprint is **25–45 MB RAM**.

## 1. Clone and Verify on the VPS

```bash
sudo mkdir -p /srv/apps /var/cache/poudre-river
sudo chown -R "$USER":"$USER" /srv/apps /var/cache/poudre-river

git clone <your-repo-url> /srv/apps/poudre-river
cd /srv/apps/poudre-river

# Run test suite (fast, offline-safe)
PYTHONDONTWRITEBYTECODE=1 python3 -W error::ResourceWarning -m unittest discover -s tests -p "*_test.py" -v
```

## 2. Create a `systemd` Service

Save as `/etc/systemd/system/poudre-river.service`:

```ini
[Unit]
Description=Cache la Poudre River Live Water & SNOTEL Dashboard
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=/srv/apps/poudre-river
Environment=POUDRE_BIND=127.0.0.1
Environment=POUDRE_PORT=8150
Environment=POUDRE_CACHE_DIR=/var/cache/poudre-river
Environment=PYTHONUNBUFFERED=1
ExecStart=/usr/bin/python3 /srv/apps/poudre-river/server.py
Restart=on-failure
RestartSec=5
MemoryMax=128M
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadOnlyPaths=/srv/apps/poudre-river
ReadWritePaths=/var/cache/poudre-river

[Install]
WantedBy=multi-user.target
```

Enable and start:

```bash
sudo chown -R www-data:www-data /var/cache/poudre-river
sudo systemctl daemon-reload
sudo systemctl enable --now poudre-river
sudo systemctl status poudre-river
curl -fsS http://127.0.0.1:8150/api/health
```

## 3. Reverse Proxy with HTTPS

### Option A: Caddy (Recommended — Automatic TLS)

Add to `/etc/caddy/Caddyfile`:

```caddyfile
poudre.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8150
}
```

Reload Caddy:

```bash
sudo systemctl reload caddy
```

### Option B: Nginx

```nginx
server {
    listen 80;
    server_name poudre.example.com;

    location / {
        proxy_pass http://127.0.0.1:8150;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 20s;
    }
}
```

Then enable HTTPS with `sudo certbot --nginx -d poudre.example.com`.

## 4. Subpath Hosting (Optional)

To mount under a subpath (e.g., `https://example.com/poudre/`):

1. Set `POUDRE_BASE_PATH=/poudre` in the `systemd` unit.
2. In Caddy: `handle_path /poudre/* { reverse_proxy 127.0.0.1:8150 }` (or keep prefix matching `POUDRE_BASE_PATH`).

## 5. Caching & Resilience

- `server.py` caches live telemetry (`5m` fresh / `6h` stale), station time series (`5m`–`60m`), and SNOTEL (`6h` fresh / `48h` stale; `prev_wy` cached `30d`) in memory + atomic JSON files inside `POUDRE_CACHE_DIR`.
- If CDSS, USGS, or NRCS experience an outage, `server.py` automatically serves stale disk cache or the checked-in `data/*_snapshot.json` fallback without returning 500 errors.
- Monitor with `GET /api/health` (returns `{"ok": true, ...}`).
