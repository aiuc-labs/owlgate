#!/bin/bash
# fnos-doctor.sh — 一眼看清 OwlGate 在飞牛上的关键位置和状态（只读，不改任何东西）
#
# 用法（NAS 上 root）：bash /vol1/@appcenter/cc.aiuc.owlgate/scripts/fnos-doctor.sh
set -u

APP="${OWLGATE_APP_DIR:-/vol1/@appcenter/cc.aiuc.owlgate}"
VAR="${OWLGATE_VAR_DIR:-/vol1/@appdata/cc.aiuc.owlgate}"
HOME_DIR="${OWLGATE_HOME_DIR:-/vol1/@apphome/cc.aiuc.owlgate}"
NODE="${OWLGATE_NODE:-/var/apps/nodejs_v22/target/bin/node}"

echo "== 版本 =="
grep -E '^version' /var/apps/cc.aiuc.owlgate/manifest 2>/dev/null || echo "(未安装)"
appcenter-cli status cc.aiuc.owlgate 2>/dev/null || true

echo
echo "== 加密密钥 =="
for f in "$VAR/encryption.env" "$VAR/ENCRYPTION-KEY.txt" "$HOME_DIR/OWLGATE-ENCRYPTION-KEY.txt" "$VAR/data/encryption.key"; do
  if [ -s "$f" ]; then
    echo "OK   $f  ($(stat -c '%s bytes %a' "$f"))"
  elif [ "$f" = "$VAR/data/encryption.key" ]; then
    echo "info $f（旧版存放位置，密钥现在在 encryption.env，属正常）"
  else
    echo "MISS $f"
  fi
done
if [ -s "$VAR/encryption.env" ]; then
  k=$(sed -n 's/^OWLGATE_ENCRYPTION_KEY=//p' "$VAR/encryption.env" | tr -d '[:space:]')
  echo "env 中密钥长度: ${#k}（正常 64）"
fi

echo
echo "== 监听 =="
ss -ltnp 2>/dev/null | grep -E ':19080|:18200' || echo "(没有 19080/18200 监听)"
ls -l /var/apps/cc.aiuc.owlgate/target/app.sock 2>/dev/null || echo "(缺 app.sock)"

echo
echo "== 账号 =="
if [ -s "$VAR/data/owlgate.db" ] && [ -x "$NODE" ]; then
  APP="$APP" DB="$VAR/data/owlgate.db" "$NODE" -e '
  const fs = require("fs"), path = require("path");
  (async () => {
    const S = require(path.join(process.env.APP, "server/node_modules/sql.js"));
    const SQL = await S({ locateFile: (f) => path.join(process.env.APP, "server/node_modules/sql.js/dist/", f) });
    const db = new SQL.Database(fs.readFileSync(process.env.DB));
    const r = db.exec("SELECT username, role, failed_login_count, locked_until, last_login_at FROM users");
    for (const row of (r[0] ? r[0].values : [])) console.log(row.join("  |  "));
  })();
  '
else
  echo "数据库不存在（全新环境）"
fi

echo
echo "== 端口配置 =="
cat "$VAR/lanport.env" 2>/dev/null || echo "(无 lanport.env，使用默认 18200)"
