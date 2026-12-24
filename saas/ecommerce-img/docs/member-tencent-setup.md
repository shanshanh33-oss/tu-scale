# 会员账号开通清单（腾讯云版，代码已就绪，差部署配置）

选型：账号/积分存腾讯云同机 MySQL 容器（现有轻量服务器，不新增云费用；内存占用约 300–500MB，部署前确认余量），
后端 Node 容器 `member-api`，Nginx 转发 `/api/auth/`，发信 Resend 免费版 3000 封/月。
不用 Cloudflare D1；Cloudflare 只留静态备份与匿名统计。

## 部署（需站长扫码登录腾讯云后执行，未经批准不发布）
1. resend.com 注册，添加域名 tu-scale.cn，按提示加 DNS 记录验证，建发送权限 API Key（不要发聊天里）。
2. 服务器 edge 目录 `.env` 填：`MYSQL_ROOT_PASSWORD`、`MYSQL_PASSWORD`（自设强密码）、`RESEND_API_KEY`。
3. 把 `server/member-api/` 放到 edge 目录下，`docker-compose.member.yml` 的两个 service 并入现有 Compose。
4. Nginx 站点配置加（在静态站 server 块内）：
   ```nginx
   location /api/auth/ {
     proxy_pass http://member-api:8787;
     proxy_set_header Host $host;
     proxy_set_header X-Real-IP $remote_addr;
   }
   ```
   注意：现有 /api/stats 等仍在 Cloudflare Pages，只转发 /api/auth/，不要整段 /api/ 转发。
5. `docker compose up -d member-db member-api`，后端启动自动建表。
6. 验证：`curl https://www.tu-scale.cn/api/auth/health` 返回 configured:true；
   /member 用站长邮箱实测注册，收到验证码、登录后余额 50。
7. 备份：定期 `mysqldump tu_scale_member` 存服务器外（账号账本丢了无法恢复）。

## 注意
- MySQL 不开放公网端口；安全组不要放行 3306/8787。
- 隐私政策按腾讯云国内存储写，与实现一致后才宣传账号开通。
