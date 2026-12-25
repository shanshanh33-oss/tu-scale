# 会员账号开通清单（腾讯云版，代码已就绪，差部署配置）

选型：账号/积分存腾讯云同机 MySQL 容器（现有轻量服务器，不新增云费用；内存占用约 300–500MB，部署前确认余量），
后端 Node 容器 `member-api`，Nginx 转发 `/api/auth/` 与 `/api/member/`，发信 Resend 免费版 3000 封/月。
微信支付 Native 扫码充值已接（商户号 1013573246）：下单二维码、回调验签解密到账、查单补账、未用积分按比例退款。
不用 Cloudflare D1；Cloudflare 只留静态备份与匿名统计。

## 部署（需站长扫码登录腾讯云后执行，未经批准不发布）
1. resend.com 注册，添加域名 tu-scale.cn，按提示加 DNS 记录验证，建发送权限 API Key（不要发聊天里）。
2. 服务器 edge 目录 `.env` 填：`MYSQL_ROOT_PASSWORD`、`MYSQL_PASSWORD`（自设强密码）、`RESEND_API_KEY`，
   以及微信支付 `WECHAT_APP_ID`（商户号绑定的服务号/小程序/网站应用 AppID）、`WECHAT_API_V3_KEY`（32 位，站长已设）、
   `WECHAT_CERT_SERIAL`（商户证书序列号）、`WECHAT_PUBLIC_KEY_ID`（微信支付公钥 ID，商户平台 API 安全页查看）。
   证书文件放 edge/wechat/：`apiclient_key.pem`（商户私钥，站长 Mac 证书文件夹里）、
   `pubkey.pem`（微信支付公钥，商户平台 API 安全页下载/复制保存）。私钥只放服务器，不进仓库、不发聊天。
   充值档位默认 9.9 元=100 分，可用 `WECHAT_RECHARGE_PLANS` JSON 配置多档。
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
   注意：现有 /api/stats 等仍在 Cloudflare Pages，只转发 /api/auth/ 与 /api/member/，不要整段 /api/ 转发。微信回调地址为 https://www.tu-scale.cn/api/member/pay/notify 与 .../refund-notify，须公网可达。
5. `docker compose up -d member-db member-api`，后端启动自动建表。
6. 验证：`curl https://www.tu-scale.cn/api/auth/health` 返回 configured:true、payConfigured:true；
   /member 用站长邮箱实测注册，收到验证码、登录后余额 50；
   充值 9.9 元扫码实测到账 100 分，再申请退款验证按未用比例原路退回。
7. 备份：定期 `mysqldump tu_scale_member` 存服务器外（账号账本丢了无法恢复）。

## 注意
- MySQL 不开放公网端口；安全组不要放行 3306/8787。
- 隐私政策按腾讯云国内存储写，与实现一致后才宣传账号开通。
