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
7. 备份：定期 `mysqldump tu_scale_member` 存服务器外（账号账本丢了无法恢复）。

## 注意
- MySQL 不开放公网端口；安全组不要放行 3306/8787。
- 隐私政策按腾讯云国内存储写，与实现一致后才宣传账号开通。
