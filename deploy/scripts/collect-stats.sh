#!/bin/bash
# Lightweight host stats for the homepage status widget.
# Reads only /proc and df; writes a tiny JSON file. Does not touch other services.
set -euo pipefail
OUTDIR=${STATS_DIR:-/opt/photo-hub/stats}
OUT="$OUTDIR/stats.json"
TMP="$OUTDIR/stats.json.tmp"
mkdir -p "$OUTDIR"

# CPU: short /proc/stat sample
read_cpu() {
  awk '/^cpu /{u=$2+$4; t=$2+$3+$4+$5+$6+$7+$8; print u, t}' /proc/stat
}
read -r u1 t1 < <(read_cpu)
sleep 0.15
read -r u2 t2 < <(read_cpu)
cpu=$(awk -v u1="$u1" -v t1="$t1" -v u2="$u2" -v t2="$t2" 'BEGIN{
  du=u2-u1; dt=t2-t1;
  if (dt<=0) print 0; else printf "%.1f", 100*du/dt
}')

mem_json=$(awk '
  /^MemTotal:/ {t=$2}
  /^MemAvailable:/ {a=$2}
  END {
    used=t-a
    pct=(t>0)? (used*100/t):0
    printf "{\"total_mb\":%d,\"available_mb\":%d,\"used_mb\":%d,\"percent\":%.1f}", t/1024, a/1024, used/1024, pct
  }' /proc/meminfo)

uptime_s=$(awk '{printf "%d", $1}' /proc/uptime)
load1=$(awk '{print $1}' /proc/loadavg)

disk_json=$(df -P -B1 / 2>/dev/null | awk 'NR>1 {
  total=$2; used=$3; mount=$6
  pct=(total>0)? (used*100/total):0
  name=(mount=="/"?"系统盘":mount)
  if (i++) printf ","
  printf "{\"mount\":\"%s\",\"name\":\"%s\",\"percent\":%.1f,\"used_gb\":%.1f,\"size_gb\":%.1f}", mount, name, pct, used/1024/1024/1024, total/1024/1024/1024
}')

printf '{"ts":%s,"uptime_s":%s,"load1":%s,"cpu":%s,"mem":%s,"disks":[%s]}\n' \
  "$(date +%s)" "$uptime_s" "$load1" "$cpu" "$mem_json" "$disk_json" > "$TMP"
mv -f "$TMP" "$OUT"
chmod 644 "$OUT"
