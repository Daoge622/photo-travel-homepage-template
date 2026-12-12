#!/usr/bin/env bash
# Photo & Travel Homepage · 一键安装脚本（Debian 11+ / Ubuntu 20.04+，需 root）
# 用法：先在自己电脑上 `npm install && npm run build` 生成 dist/，把整个项目文件夹传到服务器，
#       然后在项目根目录执行：sudo bash deploy/install.sh
# 重复执行是安全的：会更新网站文件和配置，但不会覆盖已有的照片、书籍、数据库和口令。
set -euo pipefail

APP=/opt/photo-hub
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ $EUID -ne 0 ]]; then echo "请用 root 运行：sudo bash deploy/install.sh"; exit 1; fi
if [[ ! -f "$SRC/dist/index.html" ]]; then echo "没有找到 dist/：请先在电脑上执行 npm install && npm run build"; exit 1; fi

read -rp "你的域名（例如 photo.example.com）: " DOMAIN
[[ -n "$DOMAIN" ]] || { echo "域名不能为空"; exit 1; }

echo "==> 安装依赖：python3 ffmpeg caddy"
apt-get update -y
apt-get install -y python3 ffmpeg curl ca-certificates gpg debian-keyring debian-archive-keyring apt-transport-https
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

echo "==> 安装 Glance（资讯台）"
if ! command -v glance >/dev/null; then
  case "$(uname -m)" in
    x86_64) ARCH=amd64 ;;
    aarch64|arm64) ARCH=arm64 ;;
    *) echo "不支持的架构 $(uname -m)，请手动安装 Glance 到 /usr/local/bin/glance"; exit 1 ;;
  esac
  TMP=$(mktemp -d)
  curl -fL "https://github.com/glanceapp/glance/releases/latest/download/glance-linux-${ARCH}.tar.gz" -o "$TMP/glance.tar.gz"
  tar -xzf "$TMP/glance.tar.gz" -C "$TMP"
  install -m 755 "$TMP/glance" /usr/local/bin/glance
  rm -rf "$TMP"
fi

echo "==> 创建运行用户与目录"
id photohub >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin photohub
mkdir -p "$APP"/{www,api/data,glance/assets,stats,scripts}

echo "==> 复制网站与程序文件"
rm -rf "$APP/www.new" && cp -r "$SRC/dist" "$APP/www.new" && rm -rf "$APP/www" && mv "$APP/www.new" "$APP/www"
install -m 644 "$SRC/deploy/hub-api/hub-api.py" "$APP/api/hub-api.py"
install -m 755 "$SRC/deploy/scripts/collect-stats.sh" "$APP/scripts/collect-stats.sh"
[[ -f "$APP/glance/glance.yml" ]] || install -m 644 "$SRC/deploy/glance/glance.yml" "$APP/glance/glance.yml"
cp -r "$SRC/deploy/glance/assets/." "$APP/glance/assets/"
chown -R photohub:photohub "$APP/api/data" "$APP/stats"
chmod -R a+rX "$APP/www" "$APP/glance"

if [[ ! -f /etc/photo-hub.env ]]; then
  echo "==> 设置站长口令（登录网站后台用，之后可在网页上修改）"
  while true; do
    read -rsp "站长口令（至少 8 位）: " PASS; echo
    read -rsp "再输入一次: " PASS2; echo
    [[ "$PASS" == "$PASS2" && ${#PASS} -ge 8 ]] && break
    echo "两次不一致或少于 8 位，请重试"
  done
  read -rp "天气所在城市纬度（回车默认上海 31.23）: " LAT
  read -rp "天气所在城市经度（回车默认上海 121.47）: " LON
  umask 077
  printf 'HUB_ADMIN_PASS=%s\nHUB_WEATHER_LAT=%s\nHUB_WEATHER_LON=%s\n' "$PASS" "${LAT:-31.23}" "${LON:-121.47}" > /etc/photo-hub.env
  unset PASS PASS2
fi

echo "==> 写入 Caddy 配置（域名：$DOMAIN）"
[[ -f /etc/caddy/Caddyfile ]] && cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$(date +%Y%m%d%H%M%S)"
sed "s/example\.com/${DOMAIN//./\\.}/g" "$SRC/deploy/caddy/Caddyfile" > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

echo "==> 启动服务"
install -m 644 "$SRC"/deploy/systemd/photo-hub-* /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now photo-hub-api photo-hub-glance photo-hub-stats.timer
systemctl restart photo-hub-api photo-hub-glance
systemctl enable caddy
systemctl reload caddy || systemctl restart caddy

echo
echo "完成！打开 https://$DOMAIN 查看（首次申请证书可能需要几十秒）。"
echo "点页面底部「站长管理」输入口令后，即可上传照片、书籍和修改个人资料。"
