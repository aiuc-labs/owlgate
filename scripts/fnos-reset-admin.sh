#!/bin/bash
# fnos-reset-admin.sh — fnOS 上解锁 / 重置 OwlGate 管理员口令（不改其它数据）
#
# 用法（NAS 上以 root 运行）：
#   bash fnos-reset-admin.sh <用户名> <新口令>
#
# 场景：登录提示「Account locked until ...」、连续输错被锁 30 分钟、或忘记口令。
# 脚本会先停应用（sql.js 运行中会用内存快照覆盖库文件），改库后重新启动。
set -u

APP="${OWLGATE_APP_DIR:-/vol1/@appcenter/cc.aiuc.owlgate}"
VAR="${OWLGATE_VAR_DIR:-/vol1/@appdata/cc.aiuc.owlgate}"
NODE="${OWLGATE_NODE:-/var/apps/nodejs_v22/target/bin/node}"
U="${1:-}"
P="${2:-}"

if [ -z "$U" ] || [ -z "$P" ]; then
  echo "用法: bash $0 <用户名> <新口令（至少 8 位）>" >&2
  exit 1
fi
[ ${#P} -ge 8 ] || { echo "口令至少 8 位" >&2; exit 1; }

DB="${VAR}/data/owlgate.db"
[ -s "$DB" ] || { echo "找不到数据库 ${DB}" >&2; exit 1; }
[ -x "$NODE" ] || { echo "找不到 node 运行时 ${NODE}" >&2; exit 1; }

echo "停止应用 ..."
appcenter-cli stop cc.aiuc.owlgate >/dev/null 2>&1 || true
sleep 2

U="$U" P="$P" APP="$APP" DB="$DB" "$NODE" -e '
const fs = require("fs");
const path = require("path");
const APP = process.env.APP;
const DB = process.env.DB;
const U = process.env.U;
const P = process.env.P;
(async () => {
  const initSqlJs = require(path.join(APP, "server/node_modules/sql.js"));
  const bcrypt = require(path.join(APP, "server/node_modules/bcryptjs"));
  const SQL = await initSqlJs({ locateFile: (f) => path.join(APP, "server/node_modules/sql.js/dist/", f) });
  const db = new SQL.Database(fs.readFileSync(DB));
  const row = db.exec("SELECT username FROM users WHERE username = ?", [U]);
  if (!row.length) {
    console.error("用户不存在: " + U + "（现有用户见下方列表）");
    const all = db.exec("SELECT username, role FROM users");
    console.log(JSON.stringify(all[0] ? all[0].values : []));
    process.exit(2);
  }
  const hash = await bcrypt.hash(P, 12);
  db.run("UPDATE users SET password_hash = ?, failed_login_count = 0, locked_until = NULL WHERE username = ?", [hash, U]);
  fs.writeFileSync(DB, Buffer.from(db.export()));
  console.log("已重置口令并解锁: " + U);
})();
'
rc=$?
if [ $rc -ne 0 ]; then
  echo "修改失败（rc=${rc}），应用保持停止状态，请检查后重试" >&2
  exit $rc
fi

echo "启动应用 ..."
appcenter-cli start cc.aiuc.owlgate >/dev/null 2>&1 || true
sleep 3
appcenter-cli status cc.aiuc.owlgate 2>/dev/null || true
echo "完成：用 ${U} 和新口令登录 https://<NAS>:5667/app/cc.aiuc.owlgate/"
