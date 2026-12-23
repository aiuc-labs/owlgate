#!/bin/bash
# cmd/ports.sh — 非网关入口（局域网直连端口）的解析、校验与持久化。
#
# 这个端口只用于「不经过飞牛统一网关、直接连 NAS 端口」的访问；网关入口（/app/cc.aiuc.owlgate）
# 不依赖它。取值优先级：向导 wizard_lan_port > ${TRIM_PKGVAR}/lanport.env > 默认 18200。
set -u

OWLGATE_DEFAULT_LAN_PORT=18200
OWLGATE_MIN_LAN_PORT=1024
OWLGATE_MAX_LAN_PORT=65535

lan_log() { echo "$(date '+%Y-%m-%d %H:%M:%S') - [ports] $*" >> "${TRIM_PKGVAR}/app.log" 2>/dev/null || true; }

lan_env_file() { printf '%s' "${TRIM_PKGVAR}/lanport.env"; }

lan_port_valid() {
  case "${1:-}" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "${1}" -ge "${OWLGATE_MIN_LAN_PORT}" ] && [ "${1}" -le "${OWLGATE_MAX_LAN_PORT}" ]
}

lan_port_listening() {
  local port="$1"
  command -v ss >/dev/null 2>&1 || return 1
  ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE "[:.]${port}$"
}

lan_port_owner() {
  local port="$1"
  command -v ss >/dev/null 2>&1 || return 0
  ss -ltnpH 2>/dev/null \
    | awk -v p="$port" '{ n=split($4,a,":"); if (n > 0 && a[n] == p) print }' \
    | grep -o 'users:.*' \
    | grep -o '"[^"]*"' \
    | tr -d '"' \
    | sort -u \
    | tr '\n' ',' \
    | sed 's/,$//'
}

lan_port_in_use() { lan_port_listening "$1"; }

# 载入端口：向导 > lanport.env > 默认值。$1=是否沿用文件里的旧值（config 场景留空即沿用）
lan_load() {
  local file prev=""
  file="$(lan_env_file)"
  if [ -f "$file" ]; then
    # shellcheck disable=SC1090
    . "$file" 2>/dev/null || true
    prev="${OWLGATE_LAN_PORT:-}"
  fi
  LAN_PORT_PREV="$prev"
  LAN_PORT="${wizard_lan_port:-}"
  if [ -z "$LAN_PORT" ]; then
    if [ -n "$prev" ]; then
      LAN_PORT="$prev"
    elif lan_port_valid "${TRIM_SERVICE_PORT:-}"; then
      # 旧版本装的（manifest 里没带向导变量）沿用平台记录的端口
      LAN_PORT="$TRIM_SERVICE_PORT"
    else
      LAN_PORT="$OWLGATE_DEFAULT_LAN_PORT"
    fi
  fi
}

# 等端口释放（卸载/重启后旧进程可能还没退干净）；$1=端口 $2=最多等几秒
lan_wait_free() {
  local port="$1" seconds="${2:-15}" i=0
  while [ "$i" -lt "$seconds" ]; do
    lan_port_in_use "$port" || return 0
    sleep 1
    i=$((i + 1))
  done
  return 1
}

# 校验并通过时输出为空；失败输出具体原因
lan_validate() {
  lan_port_valid "$LAN_PORT" || {
    echo "局域网直连端口无效：'${LAN_PORT}'（需 ${OWLGATE_MIN_LAN_PORT}-${OWLGATE_MAX_LAN_PORT} 的整数）"
    return 1
  }
  # 沿用旧值时不查占用（那是本应用自己占着）
  if [ "$LAN_PORT" = "${LAN_PORT_PREV:-}" ]; then
    return 0
  fi
  if lan_port_in_use "$LAN_PORT"; then
    local owner
    owner="$(lan_port_owner "$LAN_PORT")"
    if [ -n "$owner" ]; then
      echo "局域网直连端口 ${LAN_PORT} 已被占用（进程：${owner}），请换一个端口（建议 18000-18999 区间）"
    else
      echo "局域网直连端口 ${LAN_PORT} 已被占用，请换一个端口（建议 18000-18999 区间）"
    fi
    return 1
  fi
  return 0
}

lan_save() {
  local file
  file="$(lan_env_file)"
  {
    printf 'OWLGATE_LAN_PORT=%s\n' "$LAN_PORT"
  } > "$file" || return 1
  chmod 600 "$file" 2>/dev/null || true
  chown "${TRIM_UID:-0}:${TRIM_GID:-0}" "$file" 2>/dev/null || true
  lan_log "lan port saved: ${LAN_PORT}"
  return 0
}
