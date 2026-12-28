import { useEffect, useState } from 'react'
import { Clock3, Coins, Crown, Layers, Loader2, LogOut } from 'lucide-react'
import ToolNavigation from './ToolNavigation.jsx'
import HistoryButton from './HistoryButton'
import AnnouncementBar from './AnnouncementBar.jsx'
import { MEMBER_RULES } from './memberRules'

// 会员中心：账号、余额、额度、充值、订单历史、历史记录、退出/注销。登录表单在 /login。
export default function MemberPage({ navigate, historyEnabled = false, onOpenHistory }) {
  const [account, setAccount] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [plans, setPlans] = useState([])
  const [payConfigured, setPayConfigured] = useState(false)
  const [order, setOrder] = useState(null)
  const [orders, setOrders] = useState([])
  const [ledger, setLedger] = useState(null)

  const loadOrders = () => fetch('/api/member/orders').then((r) => r.json())
    .then((r) => { if (r.ok) setOrders(r.orders) }).catch(() => {})
  const loadLedger = () => fetch('/api/member/ledger').then((r) => r.json())
    .then((r) => { if (r.ok) setLedger(r) }).catch(() => {})
  const loadAccount = () => fetch('/api/auth/me').then((r) => r.json())
    .then((r) => { if (r.ok) { setAccount(r); loadOrders(); loadLedger() } else setAccount(null) })
    .catch(() => setAccount(null))
    .finally(() => setLoading(false))

  useEffect(() => {
    loadAccount()
    // 从支付宝收银台跳回：恢复待支付订单并轮询查单到账
    const pending = sessionStorage.getItem('tu_pending_order')
    if (pending) setOrder({ outTradeNo: pending, status: 'created', points: 0, amountFen: 0 })
    fetch('/api/member/plans').then((r) => r.json())
      .then((r) => { if (r.ok) { setPlans(r.plans); setPayConfigured(r.payConfigured) } }).catch(() => {})
    if (window.location.hash === '#member-rules') {
      document.getElementById('member-rules')?.scrollIntoView({ block: 'start' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const startRecharge = async (planId) => {
    setBusy('recharge'); setNotice(''); setOrder(null)
    try {
      const response = await fetch('/api/member/recharge', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || !result.ok) { setNotice(result.message || '下单失败，请稍后再试。'); return }
      sessionStorage.setItem('tu_pending_order', result.order.outTradeNo)
      setNotice('正在跳转支付宝收银台…')
      window.location.assign(result.payUrl)
    } catch { setNotice('下单失败，请稍后再试。') } finally { setBusy('') }
  }

  useEffect(() => {
    if (!order || order.status !== 'created') return undefined
    const timer = setInterval(async () => {
      try {
        const r = await (await fetch(`/api/member/orders/${order.outTradeNo}`)).json()
        if (r.ok && r.order.status !== 'created') {
          sessionStorage.removeItem('tu_pending_order')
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

  const logout = async () => {
    setBusy('logout'); setNotice('')
    try {
      await fetch('/api/auth/logout', { method: 'POST' })
      setAccount(null); setOrders([]); setOrder(null); setLedger(null)
      navigate('/login')
    } catch { setNotice('退出失败，请稍后再试。') } finally { setBusy('') }
  }

  const deleteAccount = async () => {
    if (!window.confirm('注销后邮箱等账号信息将被删除，剩余积分随账号一并失效，且不可恢复。确认注销？')) return
    setBusy('delete'); setNotice('')
    try {
      const response = await fetch('/api/auth/delete-account', { method: 'POST' })
      const result = await response.json().catch(() => ({}))
      if (response.ok && result.ok) { setAccount(null); setOrders([]); setOrder(null); setNotice('账号已注销。') }
      else setNotice(result.message || '注销失败，请稍后再试。')
    } catch { setNotice('注销失败，请稍后再试。') } finally { setBusy('') }
  }

  const orderStatusText = { created: '待支付', paid: '已支付', closed: '已关闭', refunded: '已退款', partial_refunded: '部分退款' }
  const fmtDate = (ts) => (ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '')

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
        {notice && <p role="status" className="text-xs leading-6 text-amber-800 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">{notice}</p>}

        {loading ? (
          <section className="bg-white border border-gray-200 rounded-xl p-5">
            <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />正在加载会员信息…</p>
          </section>
        ) : !account ? (
          <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-4 text-center">
            <h1 className="text-xl font-bold text-gray-900 flex items-center justify-center gap-2"><Crown className="w-5 h-5 text-indigo-500" />会员中心</h1>
            <p className="text-sm leading-6 text-gray-500">登录后查看积分余额、充值和订单记录。新邮箱注册送 {MEMBER_RULES.signupBonusPoints} 积分，注册后 {MEMBER_RULES.freeTrialDays} 天不限量。</p>
            <button type="button" onClick={() => navigate('/login')}
              className="w-full sm:w-auto px-8 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold">
              去登录 / 注册
            </button>
          </section>
        ) : (
          <>
            <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2 mr-auto"><Crown className="w-5 h-5 text-indigo-500" />会员中心</h1>
                <button type="button" onClick={onOpenHistory}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 text-sm font-semibold">
                  <Clock3 className="w-4 h-4" />历史记录{historyEnabled ? '' : '（未开启）'}
                </button>
                <button type="button" disabled={!!busy} onClick={logout}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-gray-200 bg-white text-gray-700 text-sm font-semibold disabled:opacity-60">
                  {busy === 'logout' ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}退出登录
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
                  <p className="text-xs text-gray-500">账号邮箱</p>
                  <p className="mt-1 text-base font-bold text-gray-900 break-all">{account.email}</p>
                  <p className="text-xs text-gray-500">{account.inFreeTrial ? `免费期中${account.trialEndsAt ? `，至 ${fmtDate(account.trialEndsAt)}` : ''}` : '免费期已结束'}</p>
                </div>
                <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
                  <p className="text-xs text-gray-500 flex items-center gap-1"><Coins className="w-3.5 h-3.5" />积分余额</p>
                  <p className="mt-1 text-2xl font-bold text-gray-900">{account.balance}</p>
                  <p className="text-xs text-gray-500">充值积分长期有效</p>
                </div>
                <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
                  <p className="text-xs text-gray-500 flex items-center gap-1"><Layers className="w-3.5 h-3.5" />今日免费额度</p>
                  <p className="mt-1 text-2xl font-bold text-gray-900">{account.inFreeTrial ? '不限量' : `单张 ${account.today?.singleFreeUsed ?? 0}/${MEMBER_RULES.freeSinglePerDay}`}</p>
                  <p className="text-xs text-gray-500">{account.inFreeTrial ? '免费期内不限量使用' : `批量已用 ${account.today?.batchFreeUsed ?? 0}/${MEMBER_RULES.freeBatchPerDay} 次`}</p>
                </div>
              </div>
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
                <h2 className="text-base font-bold text-gray-900">充值积分</h2>
                {payConfigured && plans.length > 0 ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap gap-2">
                      {plans.map((plan) => (
                        <button key={plan.id} type="button" disabled={!!busy} onClick={() => startRecharge(plan.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold disabled:opacity-60">
                          {busy === 'recharge' ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                          支付宝充值 {plan.label}
                        </button>
                      ))}
                    </div>
                    {order && order.status === 'created' && (
                      <p className="text-xs text-gray-500">订单 {order.outTradeNo} 待支付，支付完成后积分自动到账。</p>
                    )}
                  </div>
                ) : (
                  <button type="button" disabled
                    className="w-full py-2.5 bg-gray-100 text-gray-400 rounded-xl text-sm font-semibold cursor-not-allowed">
                    充值（支付宝支付配置中）
                  </button>
                )}
                <h3 className="text-sm font-bold text-gray-900 pt-2">充值订单</h3>
                {orders.length > 0 ? (
                  <ul className="divide-y divide-gray-100 text-sm">
                    {orders.map((o) => (
                      <li key={o.outTradeNo} className="py-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-gray-700 font-semibold">{(o.amountFen / 100).toFixed(2)} 元 / {o.points} 分</span>
                        <span className="text-xs text-gray-400">{orderStatusText[o.status] || o.status}</span>
                        <span className="text-xs text-gray-400 ml-auto">{fmtDate(o.paidAt || o.createdAt)}</span>
                        <span className="w-full text-xs text-gray-400 break-all">订单号 {o.outTradeNo}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-gray-500">暂无充值订单。</p>
                )}
              </section>

              <section id="member-rules" className="bg-white border border-gray-200 rounded-xl p-5 space-y-4 scroll-mt-24">
                <h2 className="text-base font-bold text-gray-900">会员规则</h2>
                <ul className="text-sm leading-7 text-gray-600 list-disc list-inside">
                  <li>注册送 {MEMBER_RULES.signupBonusPoints} 积分，{MEMBER_RULES.signupBonusDays} 天有效。</li>
                  <li>注册后免费期 {MEMBER_RULES.freeTrialDays} 天不限量。</li>
                  <li>免费期到期后每天：单张放大 {MEMBER_RULES.freeSinglePerDay} 张免费，首次批量免费抵扣 {MEMBER_RULES.freeBatchMaxImages} 张，失败不扣次数。</li>
                  <li>超额扣积分：单张 {MEMBER_RULES.singleCostPoints} 分/张；批量超出免费抵扣部分 {MEMBER_RULES.batchPointsPerImage} 分/张，后续批量全额计费，均按成功张数扣除、失败不扣；单次至少 {MEMBER_RULES.batchMinImages} 张、上限 {MEMBER_RULES.batchMaxImages} 张。</li>
                  <li>充值：{MEMBER_RULES.rechargeYuan} 元 = {MEMBER_RULES.rechargePoints} 积分，支付宝支付；充值积分长期有效、不过期，充值后原则上不退款（法律法规另有要求的除外）。</li>
                </ul>
                <button type="button" disabled={!!busy} onClick={deleteAccount}
                  className="text-xs font-semibold text-red-600 underline disabled:opacity-60">
                  {busy === 'delete' ? '注销中…' : '注销账号'}
                </button>
              </section>
            </div>

            <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
              <h2 className="text-base font-bold text-gray-900">积分流水</h2>
              <p className="text-sm text-gray-600">
                余额 <span className="font-bold text-gray-900">{ledger?.balance ?? account.balance}</span> 积分
                {ledger && <> · 注册赠送剩余 {ledger.bonusRemaining} 积分{ledger.bonusExpiresAt ? `，${fmtDate(ledger.bonusExpiresAt)} 到期` : ''}</>}
              </p>
              {ledger?.entries?.length > 0 ? (
                <ul className="divide-y divide-gray-100 text-sm">
                  {ledger.entries.map((e, i) => (
                    <li key={`${e.createdAt}-${i}`} className="py-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-gray-700 font-semibold">{e.kindLabel}</span>
                      <span className={e.delta >= 0 ? 'text-emerald-600 font-semibold' : 'text-red-600 font-semibold'}>
                        {e.delta >= 0 ? '+' : ''}{e.delta}
                      </span>
                      {e.expiresAt && <span className="text-xs text-gray-400">{fmtDate(e.expiresAt)} 到期</span>}
                      <span className="text-xs text-gray-400 ml-auto">{fmtDate(e.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-gray-500">暂无积分流水。</p>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  )
}
