import { useEffect, useState } from 'react'
import { Coins, Crown, Layers, Loader2, Mail, QrCode } from 'lucide-react'
import QRCode from 'qrcode'
import ToolNavigation from './ToolNavigation.jsx'
import HistoryButton from './HistoryButton'
import AnnouncementBar from './AnnouncementBar.jsx'
import { MEMBER_RULES, isValidEmail } from './memberRules'

export default function MemberPage({ navigate, historyEnabled = false, onOpenHistory }) {
  const [email, setEmail] = useState('')
  const [account, setAccount] = useState(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [plans, setPlans] = useState([])
  const [payConfigured, setPayConfigured] = useState(false)
  const [order, setOrder] = useState(null)
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [orders, setOrders] = useState([])

  const loadOrders = () => fetch('/api/member/orders').then((r) => r.json())
    .then((r) => { if (r.ok) setOrders(r.orders) }).catch(() => {})

  useEffect(() => {
    fetch('/api/auth/me').then((r) => r.json()).then((r) => { if (r.ok) { setAccount(r); loadOrders() } }).catch(() => {})
    fetch('/api/member/plans').then((r) => r.json())
      .then((r) => { if (r.ok) { setPlans(r.plans); setPayConfigured(r.payConfigured) } }).catch(() => {})
    if (window.location.hash === '#member-rules') {
      document.getElementById('member-rules')?.scrollIntoView({ block: 'start' })
    }
  }, [])

  const callAuth = async (path, payload, label) => {
    if (!isValidEmail(email)) { setNotice('请填写正确的邮箱。'); return }
    setBusy(label); setNotice('')
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const result = await response.json().catch(() => ({}))
      if (response.ok && result.ok) { setNotice(result.message || '操作成功。'); if (result.email) setAccount(result); return }
      setNotice(result.message || '暂时不能登录。现有工具照常免费使用。')
    } catch {
      setNotice('暂时不能登录。现有工具照常免费使用。')
    } finally { setBusy('') }
  }

  const startRecharge = async (planId) => {
    setBusy('recharge'); setNotice(''); setOrder(null); setQrDataUrl('')
    try {
      const response = await fetch('/api/member/recharge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || !result.ok) { setNotice(result.message || '下单失败，请稍后再试。'); return }
      setOrder(result.order)
      setQrDataUrl(await QRCode.toDataURL(result.order.codeUrl, { width: 220, margin: 1 }))
      setNotice('请用微信扫码支付，支付后积分自动到账。')
    } catch { setNotice('下单失败，请稍后再试。') } finally { setBusy('') }
  }

  useEffect(() => {
    if (!order || order.status !== 'created') return undefined
    const timer = setInterval(async () => {
      try {
        const r = await (await fetch(`/api/member/orders/${order.outTradeNo}`)).json()
        if (r.ok && r.order.status !== 'created') {
          setOrder(r.order)
          if (r.order.status === 'paid') {
            setNotice(`充值成功，${r.order.points} 积分已到账。`)
            setAccount((prev) => (prev ? { ...prev, balance: r.balance } : prev))
            loadOrders()
          }
        }
      } catch { /* 继续轮询 */ }
    }, 3000)
    return () => clearInterval(timer)
  }, [order])

  const requestRefund = async (outTradeNo) => {
    if (!window.confirm('按未使用积分比例原路退回微信，确认退款？')) return
    setBusy('refund'); setNotice('')
    try {
      const response = await fetch(`/api/member/orders/${outTradeNo}/refund`, { method: 'POST' })
      const result = await response.json().catch(() => ({}))
      setNotice(result.message || (result.ok ? '退款已申请。' : '退款失败，请稍后再试。'))
      if (result.ok) {
        if (typeof result.balance === 'number') setAccount((prev) => (prev ? { ...prev, balance: result.balance } : prev))
        loadOrders()
      }
    } catch { setNotice('退款失败，请稍后再试。') } finally { setBusy('') }
  }

  const orderStatusText = { created: '待支付', paid: '已支付', closed: '已关闭', refunded: '已退款', partial_refunded: '部分退款' }

  return (
    <div className="min-h-screen bg-gray-50/80">
      <header className="bg-white border-b border-gray-100 px-4 sm:px-6 py-1 sticky top-0 z-10 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center gap-2 sm:gap-3">
          <img src="/logo.png" alt="TU Scale" className="h-9 w-auto shrink-0 sm:h-11 lg:h-12" />
          <div className="flex flex-col min-w-0 mr-auto justify-center">
            <p className="text-lg sm:text-xl font-bold tracking-tight truncate leading-tight" style={{ color: '#8040f0' }}>TU Scale · 会员中心</p>
            <p className="mt-2 text-xs sm:text-sm font-semibold text-gray-400 leading-none">图片本地处理，不上传服务器</p>
          </div>
          <ToolNavigation active="member" navigate={navigate} />
          <HistoryButton enabled={historyEnabled} onOpen={onOpenHistory} />
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-6 pb-20 space-y-5">
        <AnnouncementBar navigate={navigate} />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
            <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2"><Crown className="w-5 h-5 text-indigo-500" />邮箱登录 / 注册</h1>
            <p className="text-sm leading-6 text-gray-500">新邮箱验证通过即自动注册，送 {MEMBER_RULES.signupBonusPoints} 积分（{MEMBER_RULES.signupBonusDays} 天有效）。</p>
            <label className="block space-y-2">
              <span className="text-sm font-semibold text-gray-800">邮箱</span>
              <input value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" autoComplete="email"
                placeholder="you@example.com"
                className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10" />
            </label>
            <label className="block space-y-2">
              <span className="text-sm font-semibold text-gray-800">邮箱验证码</span>
              <div className="flex gap-2">
                <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code"
                  placeholder="6 位验证码"
                  className="min-w-0 flex-1 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/10" />
                <button type="button" disabled={!!busy}
                  onClick={() => callAuth('/api/auth/send-code', { email: email.trim() }, 'code')}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-semibold disabled:opacity-60">
                  {busy === 'code' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}获取验证码
                </button>
              </div>
            </label>
            <button type="button" disabled={!!busy}
              onClick={() => callAuth('/api/auth/login', { email: email.trim(), code: code.trim() }, 'login')}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold disabled:opacity-60">
              {busy === 'login' ? '登录中…' : '登录 / 注册'}
            </button>
            {notice && <p role="status" className="text-xs leading-6 text-amber-800 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">{notice}</p>}
            <p className="text-xs leading-6 text-gray-500">登录即同意<a className="text-indigo-700 underline" href="/privacy" target="_blank" rel="noopener noreferrer">隐私政策</a>。图片仍在浏览器本地处理，不上传服务器。</p>
          </section>

          <section id="member-rules" className="bg-white border border-gray-200 rounded-xl p-5 space-y-4 scroll-mt-24">
            <h2 className="text-base font-bold text-gray-900">会员中心 · 会员规则</h2>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
                <p className="text-xs text-gray-500 flex items-center gap-1"><Coins className="w-3.5 h-3.5" />积分余额</p>
                <p className="mt-1 text-2xl font-bold text-gray-900">{account ? account.balance : '--'}</p>
                <p className="text-xs text-gray-500">{account ? account.email : '登录后显示'}</p>
              </div>
              <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
                <p className="text-xs text-gray-500 flex items-center gap-1"><Layers className="w-3.5 h-3.5" />到期后每日免费</p>
                <p className="mt-1 text-2xl font-bold text-gray-900">单张 {MEMBER_RULES.freeSinglePerDay} 张</p>
                <p className="text-xs text-gray-500">批量 {MEMBER_RULES.freeBatchPerDay} 次≤{MEMBER_RULES.freeBatchMaxImages} 张</p>
              </div>
            </div>
            <ul className="text-sm leading-7 text-gray-600 list-disc list-inside">
              <li>注册送 {MEMBER_RULES.signupBonusPoints} 积分，{MEMBER_RULES.signupBonusDays} 天有效。</li>
              <li>注册后免费期 {MEMBER_RULES.freeTrialDays} 天不限量（待最终确认）。</li>
              <li>免费期到期后每天：单张放大 {MEMBER_RULES.freeSinglePerDay} 张、批量 {MEMBER_RULES.freeBatchPerDay} 次（≤{MEMBER_RULES.freeBatchMaxImages} 张）免费，失败不扣次数。</li>
              <li>超额扣积分：单张 {MEMBER_RULES.singleCostPoints} 分/张；批量 {MEMBER_RULES.batchPointsPerImage} 分/张，按上传数量算，单次上限 {MEMBER_RULES.batchMaxImages} 张。</li>
              <li>充值：{MEMBER_RULES.rechargeYuan} 元 = {MEMBER_RULES.rechargePoints} 积分，微信扫码支付；未使用积分可按比例原路退款。</li>
            </ul>
            {account && payConfigured && plans.length > 0 ? (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {plans.map((plan) => (
                    <button key={plan.id} type="button" disabled={!!busy} onClick={() => startRecharge(plan.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold disabled:opacity-60">
                      {busy === 'recharge' ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4" />}
                      微信充值 {plan.label}
                    </button>
                  ))}
                </div>
                {order && qrDataUrl && order.status === 'created' && (
                  <div className="flex flex-col items-center gap-2 rounded-xl border border-gray-200 bg-gray-50 p-4">
                    <img src={qrDataUrl} alt="微信支付二维码" className="w-[220px] h-[220px]" />
                    <p className="text-xs text-gray-500">微信扫码支付 {(order.amountFen / 100).toFixed(2)} 元 · 订单 {order.outTradeNo}</p>
                  </div>
                )}
                {orders.length > 0 && (
                  <ul className="divide-y divide-gray-100 text-sm">
                    {orders.map((o) => (
                      <li key={o.outTradeNo} className="py-2 flex items-center gap-2">
                        <span className="text-gray-700">{(o.amountFen / 100).toFixed(2)} 元 / {o.points} 分</span>
                        <span className="text-xs text-gray-400">{orderStatusText[o.status] || o.status}</span>
                        {(o.status === 'paid' || o.status === 'partial_refunded') && (
                          <button type="button" disabled={!!busy} onClick={() => requestRefund(o.outTradeNo)}
                            className="ml-auto text-xs font-semibold text-indigo-700 underline disabled:opacity-60">退款</button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <button type="button" disabled
                className="w-full py-2.5 bg-gray-100 text-gray-400 rounded-xl text-sm font-semibold cursor-not-allowed">
                {account ? '充值（微信支付配置中）' : '登录后可充值'}
              </button>
            )}
          </section>
        </div>
      </main>
    </div>
  )
}
