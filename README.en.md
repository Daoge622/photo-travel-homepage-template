# Personal Photo & Travel Homepage Template

[中文](README.md) | **English**

A ready-to-use personal homepage for photography and travel: a desktop-style home screen, a photo gallery with a 3D footprint globe, a private digital library, a news board, and an About page. Everything ships as empty placeholders: add your own photos, words and books, and it's ready to go live.

> The interface text is in Chinese. Every label lives in plain `.astro` / `.ts` files, so translating it is straightforward.

![Home](docs/screenshots/home.png)

| Gallery · footprint globe | Mobile |
| :-: | :-: |
| ![Gallery](docs/screenshots/gallery.png) | <img src="docs/screenshots/mobile.jpg" width="260" alt="Mobile" /> |

| About | Digital library |
| :-: | :-: |
| ![About](docs/screenshots/about.png) | ![Library](docs/screenshots/library.png) |

## Features

- **Desktop-style home page**: draggable widgets (profile card, clock & weather, world clock, server status), a Dock and pop-up app windows on desktop; an icon grid with cards on phones. The wallpaper rotates through your own photos or uses a built-in animated landscape.
- **Photo gallery**
  - Masonry grid, full-screen lightbox, category filters
  - Reads EXIF (camera, lens, focal length, aperture, shutter, ISO, date) and **GPS** automatically, and rotates portrait shots upright
  - Originals stored separately from fast-loading WebP previews; optional original / RAW downloads
  - **Footprint map**: 3D globe, flat map, street and satellite views; click a place to filter photos
  - Set any photo as the home wallpaper in one click
- **Digital library**: upload PDF / EPUB / MOBI / AZW3 / TXT. EPUB covers, titles, authors and blurbs are extracted automatically, and books are grouped into shelves by tag. **Visitors only see covers and blurbs; reading and downloading are owner-only.** A disclaimer / takedown notice is included.
- **News board**: RSS, Hacker News and GitHub trending via [Glance](https://github.com/glanceapp/glance), with feeds you can edit.
- **About page**: avatar, bio, socials, email, interests, gear list and site timeline. The avatar and bio can be edited in the browser once you log in.
- **Owner mode**: log in from "站长管理" in the footer; sessions last 30 days; 5 failed logins lock that IP out for 15 minutes.
- Light and dark themes (follows the system), plus auto-generated `sitemap.xml` and `robots.txt`.

## Stack & footprint

- Frontend: a static site built with [Astro](https://astro.build)
- Backend: **a single standard-library Python file** (`deploy/hub-api/hub-api.py`) + SQLite. No pip packages needed.
- Image processing: ffmpeg
- Web server: [Caddy](https://caddyserver.com), with automatic HTTPS
- Runs on a **1 vCPU / 1 GB RAM** Linux server; the backend uses about 30–60 MB of memory

## Quick start

### 1. Add your details

Almost everything you'll want to change is in **`src/config.ts`**. Edit it following the comments:

| Key | What it controls |
| :-- | :-- |
| `site` | Site name, **production domain**, description |
| `profile` | Name, title, cities, bio (also editable in the browser later) |
| `authorSocials` / `authorEmails` | Social links and emails on the About page (use `[]` to hide) |
| `authorFocus` / `authorGear` / `siteMilestones` | Interests, gear and site timeline on the About page |
| `quotes` | The one-line quote at the top of each page |
| `worldClocks` | Cities in the world-clock widget |
| `cityPresets` | The "quick fill" city list when editing photo locations |
| `bookmarks` | Links in the home-page Bookmarks window |
| `nav` / `desktopApps` | Top navigation and the home-page Dock |

Optional:
- Avatar: replace `public/assets/avatar-placeholder.svg`, or upload one in the browser after launch
- Favicon: `public/favicon.svg`, `public/assets/brand/`
- Social share images: `public/assets/og/`
- News feeds: `deploy/glance/glance.yml` ([Glance configuration docs](https://github.com/glanceapp/glance/blob/main/docs/configuration.md))
- Colours and styles: `src/styles/global.css`

### 2. Preview locally (optional)

Requires [Node.js](https://nodejs.org) 18+ and Python 3.9+ ([ffmpeg](https://ffmpeg.org) is needed for photo uploads).

```bash
npm install
npm run build

# Terminal 1: start the backend (any test password)
HUB_ADMIN_PASS=test1234 python deploy/hub-api/hub-api.py

# Terminal 2: start the preview server, then open http://localhost:4321
python deploy/local-preview.py
```

> In Windows PowerShell: `$env:HUB_ADMIN_PASS="test1234"; python deploy/hub-api/hub-api.py`
> Local test data is stored in `deploy/hub-api/data/` (git-ignored).

### 3. Deploy to a server

**You need:**
- A Debian 11+ / Ubuntu 20.04+ server with ports **80 and 443** open
- A domain with an A record pointing to the server (e.g. `photo.example.com`)
- `site.url` in `src/config.ts` set to `https://your-domain`

**Steps:**

```bash
# Build on your own computer
npm install
npm run build

# Upload the build and deploy files (node_modules is not needed)
scp -r ./dist ./deploy root@YOUR_SERVER_IP:/root/photo-hub/

# On the server, run the installer and enter your domain and owner password when asked
ssh root@YOUR_SERVER_IP
cd /root/photo-hub
sudo bash deploy/install.sh
```

The installer sets up Python, ffmpeg, Caddy and Glance, creates a `photohub` service user, installs the site to `/opt/photo-hub`, writes the Caddy config (HTTPS certificates are issued automatically), and starts every service on boot. The owner password is stored in `/etc/photo-hub.env` (readable by root only) and never goes into the repository.

Then open `https://your-domain`, click "站长管理" in the footer to log in, and start uploading photos and books.

### 4. Updating the site later

After editing `src/config.ts` or the pages, run `npm run build` again, upload `dist/` and `deploy/` to the same place on the server, and re-run `sudo bash deploy/install.sh`. Your photos, books, database and password are kept.

## FAQ

**Forgot the owner password?**
Once you change the password in the browser, the database copy takes precedence. To fall back to the one in `/etc/photo-hub.env`:
```bash
sudo python3 -c "import sqlite3;c=sqlite3.connect('/opt/photo-hub/api/data/hub.sqlite');c.execute(\"DELETE FROM settings WHERE key='admin_pass'\");c.commit()"
sudo systemctl restart photo-hub-api
```

**Where are photos and books stored? How do I back up?**
Everything is in `/opt/photo-hub/api/data/` (the `hub.sqlite` database plus `storage/` for originals, thumbnails, books and covers). Back up that one folder:
```bash
sudo tar -czf photo-hub-backup-$(date +%F).tar.gz -C /opt/photo-hub/api data
```

**Which city does the weather show?**
The coordinates you entered during install. Change `HUB_WEATHER_LAT` / `HUB_WEATHER_LON` in `/etc/photo-hub.env`, then run `sudo systemctl restart photo-hub-api`. Weather data comes from the free [Open-Meteo](https://open-meteo.com) API.

**A photo doesn't show up on the map?**
Only photos with GPS data are placed automatically. Phone photos usually have it; camera photos often don't. Open the photo, click edit, and pick a city or enter the coordinates.

**Using Cloudflare?**
Supported. Set Cloudflare's SSL/TLS mode to **Full (strict)**, then uncomment the Cloudflare lines at the top of `/etc/caddy/Caddyfile` so login rate-limiting sees real visitor IPs.

**Server status shows `--%`?**
That data is generated every minute by `photo-hub-stats.timer` on the server, so it's empty in local preview.

## Project layout

```
src/config.ts              ← all your details live here
src/pages/                 pages (home, gallery, library, news, about)
src/scripts/               client-side logic (desktop, gallery, map, library)
src/styles/global.css      styles and colours
public/assets/             icons, avatar, map data, share images
deploy/install.sh          one-shot server installer
deploy/hub-api/hub-api.py  backend API (Python standard library)
deploy/caddy/Caddyfile     web server & HTTPS config
deploy/glance/             news board config
deploy/systemd/            boot services
deploy/local-preview.py    local preview server
```

## License & credits

- Code is released under the [MIT License](LICENSE). You may use, modify and sell it freely.
- Third-party projects: [Astro](https://github.com/withastro/astro) (MIT), [d3-geo](https://github.com/d3/d3-geo) / [topojson-client](https://github.com/topojson/topojson-client) / [world-atlas](https://github.com/topojson/world-atlas) (ISC; map data from public-domain [Natural Earth](https://www.naturalearthdata.com)), [epub.js](https://github.com/futurepress/epub.js) (BSD-2) and [JSZip](https://github.com/Stuk/jszip) (MIT), both loaded from a CDN when reading EPUBs, and [Glance](https://github.com/glanceapp/glance) (AGPL-3.0; downloaded separately by the installer, not included here). Street and satellite map tiles are provided by Esri; follow their terms of use.
- The quotes shown on the pages are in the public domain.
- **You are responsible for the photos, text and books you upload.** The library does not offer downloads to visitors by default; only upload material you have the right to keep, and leave the disclaimer / takedown notice in place.
