# 会员账号开通清单（腾讯云版，代码已就绪，差部署配置）

选型：账号/积分存腾讯云同机 MySQL 容器（现有轻量服务器，不新增云费用；内存占用约 300–500MB，部署前确认余量），
后端 Node 容器 `member-api`，Nginx 转发 `/api/auth/` 与 `/api/member/`，发信 Resend 免费版 3000 封/月。
支付宝电脑网站支付充值已接（APPID 2021007137661018，电脑网站支付已开通）：下单跳转收银台、异步通知 RSA2 验签到账、查单补账；积分长期有效原则上不退款，退款接口保留不展示。微信商户号 1013573246 已开通但未接入（需认证服务号/小程序 AppID，年费 300 元，暂缓）。
不用 Cloudflare D1；Cloudflare 只留静态备份与匿名统计。

## 部署（需站长扫码登录腾讯云后执行，未经批准不发布）
1. resend.com 注册，添加域名 tu-scale.cn，按提示加 DNS 记录验证，建发送权限 API Key（不要发聊天里）。
2. 服务器 edge 目录 `.env` 填：`MYSQL_ROOT_PASSWORD`、`MYSQL_PASSWORD`（自设强密码）、`RESEND_API_KEY`，
   以及支付宝 `ALIPAY_PRIVATE_KEY`（应用私钥，开放平台生成密钥对时保存的那个）、
   `ALIPAY_PUBLIC_KEY`（支付宝公钥，开放平台应用「开发设置-接口加签方式」里查看）。
   填裸 base64 串或完整 PEM 均可；也可放文件 edge/alipay/app_private_key.pem 与 alipay_public_key.pem。
   私钥只放服务器，不进仓库、不发聊天。APPID 已写死 2021007137661018（可用 ALIPAY_APP_ID 覆盖）。
   充值档位默认 9.9 元=100 分，可用 `ALIPAY_RECHARGE_PLANS` JSON 配置多档。
3. 把 `server/member-api/` 放到 edge 目录下，`docker-compose.member.yml` 的两个 service 并入现有 Compose。
4. Nginx 站点配置加（在静态站 server 块内）：
   ```nginx
   location /api/auth/ {
     proxy_pass http://member-api:8787;
     proxy_set_header Host $host;
     proxy_set_header X-Real-IP $remote_addr;
   }
   location /api/member/ {
     proxy_pass http://member-api:8787;
     proxy_set_header Host $host;
     proxy_set_header X-Real-IP $remote_addr;
   }
   ```
   注意：现有 /api/stats 等仍在 Cloudflare Pages，只转发 /api/auth/ 与 /api/member/，不要整段 /api/ 转发。支付宝异步通知地址为 https://www.tu-scale.cn/api/member/pay/notify，须公网可达；同步跳回 /member。
5. `docker compose up -d member-db member-api`，后端启动自动建表。
6. 验证：`curl https://www.tu-scale.cn/api/auth/health` 返回 configured:true、payConfigured:true；
   /member 用站长邮箱实测注册，收到验证码、登录后余额 50；
   充值 9.9 元跳转支付宝实测到账 100 分（积分长期有效、原则上不退款，不做退款实测）。
7. 备份：见下节每日自动备份，并定期把备份拷到服务器外（账号账本丢了无法恢复）。

## 数据库每日备份（服务器上执行一次装好）

MySQL 容器名按 Compose 服务名 `member-db` 找（实际容器名带项目前缀，用 `docker ps --filter name=member-db` 确认）；
密码只用容器内环境变量，不写进命令和脚本：

```bash
mkdir -p /opt/tuscale/backups
cat > /opt/tuscale/backup-member-db.sh <<'EOS'
#!/bin/bash
set -e
CID=$(docker ps -q --filter name=member-db | head -1)
[ -n "$CID" ] || { echo "member-db container not found" >&2; exit 1; }
OUT="/opt/tuscale/backups/tu_scale_member-$(date +%F).sql.gz"
docker exec "$CID" sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers tu_scale_member' | gzip > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
find /opt/tuscale/backups -name 'tu_scale_member-*.sql.gz' -mtime +7 -delete
EOS
chmod +x /opt/tuscale/backup-member-db.sh
/opt/tuscale/backup-member-db.sh && ls -lh /opt/tuscale/backups/
# 每日凌晨 3:17 自动跑（保留最近 7 天）
(crontab -l 2>/dev/null | grep -v backup-member-db; echo '17 3 * * * /opt/tuscale/backup-member-db.sh >> /opt/tuscale/backups/backup.log 2>&1') | crontab -
```

恢复（慎用，会覆盖现库）：`gunzip -c /opt/tuscale/backups/tu_scale_member-YYYY-MM-DD.sql.gz | docker exec -i <member-db容器> sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" tu_scale_member'`

## 注意
- MySQL 不开放公网端口；安全组不要放行 3306/8787。
- 隐私政策按腾讯云国内存储写，与实现一致后才宣传账号开通。

## 逐页静态 HTML 与 nginx 配合（2026-12-28）

构建产物除 `index.html` 外还有 `image-compress.html`、`product-image.html`、`pdf-tools.html`、
`contact.html`、`member.html`、`login.html`，各页 title/description/canonical 独立（member/login 为 noindex）。
静态站 server 块需把无后缀路由指向对应文件，未知路径保持 404，不要把未知路径跳首页：

```nginx
location = /image-compress { try_files /image-compress.html =404; }
location = /product-image  { try_files /product-image.html =404; }
location = /pdf-tools      { try_files /pdf-tools.html =404; }
location = /contact        { try_files /contact.html =404; }
location = /member         { try_files /member.html =404; }
location = /login          { try_files /login.html =404; }
location = /privacy        { try_files /privacy.html =404; }
location / {
  try_files $uri $uri/ =404;
}
```

注意：旧的 `location = /member`、`/login` SPA 回退到 `/index.html` 的写法要换成上面对应文件；
旧路径 301（`/format-converter`→`/image-compress`、`/pdf-extractor`→`/pdf-tools`）保持不变。

## 发布流程防资源 404（每次部署必做）

2026-12-28 验收发现 HTML 引用的 JS/CSS 线上 404、页面只剩标题，健康接口正常也掩盖不了。
以后每次部署按此清单走，任一步失败不宣布发布成功：

1. 用同一次构建的完整 `dist` 部署：`index.html`、全部逐页 `.html`、`assets/` 全部 JS/CSS/chunk 一起覆盖，
   不只复制 HTML、不只传入口 JS；旧 assets 文件先保留，避免缓存旧 HTML 引用失效。
2. 部署后跑检查脚本（逐页提取资源引用并递归查动态 chunk，验 200 + MIME，未知路径验 404）：
   `python3 scripts/check-release.py https://www.tu-scale.cn`
3. 脚本全绿后，再用无缓存/新访客窗口真实打开 `/`、`/image-compress`、`/product-image`、
   `/pdf-tools`、`/contact`、`/member`，确认页面渲染、控件可点、无资源 404。
4. 后端改动同步后确认 `/api/auth/health` 正常；前端与后端版本要在报告里写清提交号。
