# 个人摄影旅游主页网站模板

**中文** | [English](README.en.md)

一个可以直接拿来用的个人摄影与旅行主页：桌面风格的首页、带 3D 足迹地球仪的摄影馆、私人数字图书馆、资讯台和「关于我」页面。所有内容都是空的占位，填上你自己的照片、文字和书就能上线。

![首页](docs/screenshots/home.png)

| 摄影馆 · 足迹地球仪 | 手机端 |
| :-: | :-: |
| ![摄影馆](docs/screenshots/gallery.png) | <img src="docs/screenshots/mobile.jpg" width="260" alt="手机端" /> |

| 关于我 | 数字图书馆 |
| :-: | :-: |
| ![关于](docs/screenshots/about.png) | ![图书馆](docs/screenshots/library.png) |

## 功能

- **桌面风格首页**：电脑上是可拖动的小组件（个人名片、时钟天气、世界时钟、主机状态）+ 底部 Dock + 弹出窗口；手机上自动变成图标宫格和卡片。壁纸可以用你的照片随机轮播，也可以用内置的动态画卷。
- **摄影馆**
  - 瀑布流相册、全屏灯箱、分类筛选
  - 自动读取 EXIF（相机、镜头、焦距、光圈、快门、ISO、拍摄时间）和 **GPS 坐标**，竖拍照片自动旋正
  - 原图与压缩图分离：访客看到的是秒开的 WebP，原图单独保存，可选提供原图 / RAW 下载
  - **足迹地图**：3D 地球仪、平面地图、街道图、卫星图，点击地点筛选照片
  - 任意照片一键设为首页壁纸
- **数字图书馆**：上传 PDF / EPUB / MOBI / AZW3 / TXT，EPUB 自动提取封面、书名、作者和简介；按标签自动分书架；**访客只能看封面和简介，在线阅读与下载仅限站长**；自带免责 / 侵删声明。
- **资讯台**：基于 [Glance](https://github.com/glanceapp/glance) 的 RSS / Hacker News / GitHub 热门聚合，订阅源可自行修改。
- **关于我**：头像、简介、社交账号、邮箱、关注方向、器材清单、网站历程，登录后可在网页上直接编辑头像和简介。
- **站长后台**：页面底部「站长管理」登录，30 天免登录；登录失败 5 次锁定 15 分钟。
- 支持浅色 / 深色（跟随系统）、搜索引擎收录（自动生成 `sitemap.xml` 与 `robots.txt`）。

## 技术栈与资源占用

- 前端：[Astro](https://astro.build) 生成的纯静态网站
- 后端：**一个只用 Python 标准库的文件**（`deploy/hub-api/hub-api.py`）+ SQLite，无需 pip 安装任何依赖
- 图片处理：ffmpeg
- 网关：[Caddy](https://caddyserver.com)，自动申请和续期 HTTPS 证书
- 一台 **1 核 1G 内存** 的 Linux 服务器就能跑；后端常驻内存约 30–60 MB

## 快速开始

### 1. 填写你的信息

几乎所有要改的内容都集中在 **`src/config.ts`**，打开它按注释改即可：

| 配置项 | 作用 |
| :-- | :-- |
| `site` | 网站名称、**正式域名**、描述 |
| `profile` | 名字、头衔、所在城市、自我介绍（也可以上线后在网页上改） |
| `authorSocials` / `authorEmails` | 关于页的社交账号与邮箱，不需要就留空数组 `[]` |
| `authorFocus` / `authorGear` / `siteMilestones` | 关于页的兴趣标签、器材、网站历程 |
| `quotes` | 各页面顶部的一句引语 |
| `worldClocks` | 首页世界时钟显示的城市 |
| `cityPresets` | 编辑照片时「常用城市坐标速填」列表 |
| `bookmarks` | 首页「书签」窗口里的常用网站 |
| `nav` / `desktopApps` | 顶部导航与首页 Dock |

其它可选修改：
- 头像：替换 `public/assets/avatar-placeholder.svg`，或上线后在网页上传
- 网站图标：`public/favicon.svg`、`public/assets/brand/`
- 分享卡片图：`public/assets/og/`
- 资讯订阅源：`deploy/glance/glance.yml`（[Glance 配置文档](https://github.com/glanceapp/glance/blob/main/docs/configuration.md)）
- 配色与样式：`src/styles/global.css`

### 2. 在自己电脑上预览（可选）

需要 [Node.js](https://nodejs.org) 18+ 和 Python 3.9+（上传照片还需要 [ffmpeg](https://ffmpeg.org)）。

```bash
npm install
npm run build

# 终端 1：启动后端（口令随便填一个测试用的）
HUB_ADMIN_PASS=test1234 python deploy/hub-api/hub-api.py

# 终端 2：启动预览服务器，然后打开 http://localhost:4321
python deploy/local-preview.py
```

> Windows PowerShell 里设置环境变量的写法：`$env:HUB_ADMIN_PASS="test1234"; python deploy/hub-api/hub-api.py`
> 本地测试的数据保存在 `deploy/hub-api/data/`（已被 `.gitignore` 忽略）。

### 3. 部署到服务器

**准备：**
- 一台 Debian 11+ / Ubuntu 20.04+ 的服务器，开放 **80 和 443** 端口
- 一个域名，添加 A 记录指向服务器 IP（例如 `photo.example.com`）
- 把 `src/config.ts` 里的 `site.url` 改成 `https://你的域名`

**步骤：**

```bash
# 在自己电脑上构建
npm install
npm run build

# 把整个项目文件夹传到服务器（node_modules 不用传）
scp -r ./dist ./deploy root@你的服务器IP:/root/photo-hub/

# 登录服务器执行安装脚本，按提示输入域名和站长口令
ssh root@你的服务器IP
cd /root/photo-hub
sudo bash deploy/install.sh
```

安装脚本会：安装 Python / ffmpeg / Caddy / Glance → 创建 `photohub` 运行用户 → 把网站装到 `/opt/photo-hub` → 写入 Caddy 配置并自动申请 HTTPS 证书 → 启动所有服务并设置开机自启。站长口令保存在 `/etc/photo-hub.env`（仅 root 可读），不会进入代码仓库。

完成后打开 `https://你的域名`，点页面底部的「站长管理」登录，就可以上传照片和书了。

### 4. 以后更新网站

改了 `src/config.ts` 或页面后，重新 `npm run build`，把 `dist/` 和 `deploy/` 传到服务器同一位置，再执行一次 `sudo bash deploy/install.sh` 即可（不会覆盖已有的照片、书籍、数据库和口令）。

## 常见问题

**忘记了站长口令？**
在网页上改过口令后，以数据库里的为准。在服务器上执行下面的命令清掉它，就会恢复使用 `/etc/photo-hub.env` 里的口令：
```bash
sudo python3 -c "import sqlite3;c=sqlite3.connect('/opt/photo-hub/api/data/hub.sqlite');c.execute(\"DELETE FROM settings WHERE key='admin_pass'\");c.commit()"
sudo systemctl restart photo-hub-api
```

**照片和书存在哪？怎么备份？**
全部在 `/opt/photo-hub/api/data/`（数据库 `hub.sqlite` + `storage/` 原图、缩略图、书籍、封面）。备份这一个文件夹即可：
```bash
sudo tar -czf photo-hub-backup-$(date +%F).tar.gz -C /opt/photo-hub/api data
```

**首页天气显示的是哪里？**
安装时输入的经纬度，可在 `/etc/photo-hub.env` 里修改 `HUB_WEATHER_LAT` / `HUB_WEATHER_LON` 后 `sudo systemctl restart photo-hub-api`。天气数据来自免费的 [Open-Meteo](https://open-meteo.com)。

**照片上传后地图上没有出现？**
只有带 GPS 信息的照片会自动定位。手机拍的照片一般有；相机拍的通常没有，可以在灯箱里点「编辑」手动选择城市或填写经纬度。

**想用 Cloudflare？**
可以。把 Cloudflare 的 SSL/TLS 模式设为 **Full (strict)**，并取消 `/etc/caddy/Caddyfile` 开头 Cloudflare 那几行的注释，让登录限流按访客真实 IP 计算。

**中国大陆访问？**
服务器在中国大陆需要先完成 ICP 备案才能用域名开放网站；服务器在海外则无需备案，但大陆访问速度取决于线路。

**主机状态一直显示 `--%`？**
这个数据由 `photo-hub-stats.timer` 每分钟生成，只在服务器上有，本地预览时为空属正常。

## 目录结构

```
src/config.ts              ← 你的信息都在这里
src/pages/                 页面（首页、摄影馆、图书馆、资讯、关于）
src/scripts/               前端交互（桌面、相册、地图、图书馆）
src/styles/global.css      样式与配色
public/assets/             图标、头像、地图数据、分享卡片图
deploy/install.sh          服务器一键安装脚本
deploy/hub-api/hub-api.py  后端 API（Python 标准库）
deploy/caddy/Caddyfile     网关与 HTTPS 配置
deploy/glance/             资讯台配置
deploy/systemd/            开机自启服务
deploy/local-preview.py    本地预览服务器
```

## 版权与许可

- 本项目代码以 [MIT 许可证](LICENSE) 开源，可以自由使用、修改和商用。
- 引用的第三方项目：[Astro](https://github.com/withastro/astro)（MIT）、[d3-geo](https://github.com/d3/d3-geo) / [topojson-client](https://github.com/topojson/topojson-client) / [world-atlas](https://github.com/topojson/world-atlas)（ISC，地图数据来自公有领域的 [Natural Earth](https://www.naturalearthdata.com)）、[epub.js](https://github.com/futurepress/epub.js)（BSD-2）与 [JSZip](https://github.com/Stuk/jszip)（MIT，阅读 EPUB 时从 CDN 加载）、[Glance](https://github.com/glanceapp/glance)（AGPL-3.0，由安装脚本单独下载，未包含在本仓库）。街道图与卫星图瓦片来自 Esri，使用时请遵守其服务条款。
- 页面上的引语均为公有领域作品。
- **你上传的照片、文字和书籍由你自己负责**。图书馆默认不向访客提供下载，请只上传你有权收藏的内容，并保留页面上的免责 / 侵删声明。
