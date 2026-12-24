# 邮箱登录开通清单（代码已就绪，差配置）

选型：Resend 免费版 3000 封/月、100 封/天（SendGrid 已无永久免费）。当前流量够用，零成本。

## 站长要做的（一次性，约 15 分钟）
1. resend.com 注册账号（可用 GitHub/Google 登录）。
2. Domains 里添加 tu-scale.cn，按它给的记录到域名 DNS 加 SPF/DKIM（几条 TXT/CNAME），等验证通过。
3. API Keys 里建一个 Key（只给发送权限）。
4. 不要把 Key 发聊天里。进 Cloudflare Pages 项目 tu-scale → Settings → Environment variables，加：
   - `RESEND_API_KEY` = 刚建的 Key
   - `MAIL_FROM` = `TU Scale <noreply@tu-scale.cn>`
5. 同项目 Settings → Functions → D1 database bindings：变量名 `MEMBER_DB`，选已建的会员 D1 库。
6. 对该 D1 执行 `migrations/0001_members.sql` 建表（旧测试表如已按手机号版建过且无真实用户，先删表重建）。
7. 重新部署后，在 /member 用自己邮箱实测注册：应收到验证码、登录后余额 50。

## 注意
- 正式站 www 由腾讯云 Nginx 提供静态页，/api 目前在 Cloudflare Pages 域名下；www 下 /api/auth/* 需另做转发或把 API 域名接上，否则正式站登录请求到不了 Functions。此项未解决前不要宣传账号已开通。
- 账号数据在 Cloudflare D1（非国内服务器），与此前「数据合规国内」要求有冲突，隐私政策已按实际写明；介意则后续迁腾讯云 MySQL。
