#!/bin/sh
set -eu

TARGET="${SHION_PARAM_TARGET:-cloudflare.com}"
COUNT="${SHION_PARAM_COUNT:-4}"

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

echo "=== Shion 网络与线路诊断 ==="
echo "目标主机: $TARGET | Ping 次数: $COUNT"
echo ""

echo "[1/4] 默认路由检查"
V4_ROUTE="无"
V6_ROUTE="无"
if command -v ip >/dev/null 2>&1; then
  V4_LINE="$(ip -4 route show default 2>/dev/null | head -n 1 || true)"
  V6_LINE="$(ip -6 route show default 2>/dev/null | head -n 1 || true)"
  [ -n "$V4_LINE" ] && V4_ROUTE="$V4_LINE"
  [ -n "$V6_LINE" ] && V6_ROUTE="$V6_LINE"
fi
echo "  IPv4 默认路由: $V4_ROUTE"
echo "  IPv6 默认路由: $V6_ROUTE"
echo ""

echo "[2/4] DNS 配置与解析"
DNS_SERVERS="$(awk '/^nameserver/ {print $2}' /etc/resolv.conf 2>/dev/null | paste -sd ', ' - || true)"
echo "  Nameservers: ${DNS_SERVERS:-未检测到}"
RESOLVED_IP=""
if command -v getent >/dev/null 2>&1; then
  RESOLVED_IP="$(getent ahosts "$TARGET" 2>/dev/null | awk '{print $1}' | sort -u | head -n 4 | paste -sd ', ' - || true)"
fi
echo "  解析结果: ${RESOLVED_IP:-解析失败}"
echo ""

echo "[3/4] ICMP Ping 探测 ($TARGET)"
PING_SUMMARY="不可用"
LOSS="—"
AVG_RTT="—"
if command -v ping >/dev/null 2>&1; then
  PING_OUT="$(ping -c "$COUNT" -W 3 "$TARGET" 2>&1 || true)"
  printf '%s\n' "$PING_OUT"
  LOSS="$(printf '%s\n' "$PING_OUT" | sed -n 's/.* \([0-9.]*%\) packet loss.*/\1/p' | head -n 1)"
  AVG_RTT="$(printf '%s\n' "$PING_OUT" | sed -n 's/.*= [0-9.]*\/\([0-9.]*\)\/.*/\1 ms/p' | head -n 1)"
  if [ -n "$AVG_RTT" ]; then
    PING_SUMMARY="$AVG_RTT（丢包 ${LOSS:-0%}）"
  elif [ -n "$LOSS" ]; then
    PING_SUMMARY="丢包 $LOSS"
  fi
else
  echo "  未安装 ping 命令，已跳过。"
fi
echo ""

echo "[4/4] HTTPS 连通性探测"
HTTPS_STATUS="跳过（无 curl）"
if command -v curl >/dev/null 2>&1; then
  CURL_OUT="$(curl -sS -o /dev/null -w 'HTTP %{http_code} · 耗时 %{time_total}s' --connect-timeout 5 --max-time 10 "https://$TARGET/" 2>&1 || true)"
  HTTPS_STATUS="$CURL_OUT"
  echo "  https://$TARGET/ -> $CURL_OUT"
else
  echo "  未安装 curl 命令，已跳过。"
fi

TONE="ok"
SUMMARY="连通正常"
if [ -z "$RESOLVED_IP" ]; then
  TONE="error"
  SUMMARY="DNS 解析失败"
elif [ "$LOSS" = "100%" ] || [ "$LOSS" = "100.0%" ]; then
  TONE="warn"
  SUMMARY="Ping 全丢包"
fi

if [ -n "${SHION_RESULT_FILE:-}" ]; then
  cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "$(json_esc "$SUMMARY")",
  "tone": "$TONE",
  "facts": [
    {"label": "DNS 解析", "value": "$(json_esc "${RESOLVED_IP:-失败}")"},
    {"label": "Ping 延迟", "value": "$(json_esc "$PING_SUMMARY")"},
    {"label": "HTTPS 探测", "value": "$(json_esc "$HTTPS_STATUS")"},
    {"label": "DNS 服务器", "value": "$(json_esc "${DNS_SERVERS:-未知}")"}
  ],
  "notes": [
    "IPv4 路由：$(json_esc "$V4_ROUTE")",
    "IPv6 路由：$(json_esc "$V6_ROUTE")"
  ]
}
EOF
fi
