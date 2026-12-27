import { useEffect, useState } from 'react'
import { Crown, Loader2, Mail } from 'lucide-react'
import ToolNavigation from './ToolNavigation.jsx'
import HistoryButton from './HistoryButton'
import AnnouncementBar from './AnnouncementBar.jsx'
import { MEMBER_RULES, isValidEmail } from './memberRules'

// 邮箱登录/注册单独一页；已登录直接进会员中心
export default function LoginPage({ navigate, historyEnabled = false, onOpenHistory }) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    fetch('/api/auth/me').then((r) => r.json())
      .then((r) => { if (r.ok) navigate('/member'); else setChecking(false) })
      .catch(() => setChecking(false))
  }, [navigate])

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
      if (response.ok && result.ok) {
        if (label === 'login') { navigate('/member'); return }
        setNotice(result.message || '验证码已发送，请查收邮箱。')
        return
      }
      setNotice(result.message || '暂时不能登录。现有工具照常免费使用。')
    } catch {
      setNotice('暂时不能登录。现有工具照常免费使用。')
    } finally { setBusy('') }
  }

  return (
    <div className="min-h-screen bg-gray-50/80">
      <header className="bg-white border-b border-gray-100 px-4 sm:px-6 py-1 sticky top-0 z-10 shadow-sm">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center gap-2 sm:gap-3">
          <img src="/logo.png" alt="TU Scale" className="h-9 w-auto shrink-0 sm:h-11 lg:h-12" />
          <div className="flex flex-col min-w-0 mr-auto justify-center">
            <p className="text-lg sm:text-xl font-bold tracking-tight truncate leading-tight" style={{ color: '#8040f0' }}>TU Scale · 登录</p>
            <p className="mt-2 text-xs sm:text-sm font-semibold text-gray-400 leading-none">图片本地处理，不上传服务器</p>
          </div>
          <ToolNavigation active="member" navigate={navigate} />
          <HistoryButton enabled={historyEnabled} onOpen={onOpenHistory} />
        </div>
      </header>

      <main className="max-w-xl mx-auto px-4 py-6 pb-20 space-y-5">
        <AnnouncementBar navigate={navigate} />
        <section className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
          <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2"><Crown className="w-5 h-5 text-indigo-500" />邮箱登录 / 注册</h1>
          <p className="text-sm leading-6 text-gray-500">新邮箱验证通过即自动注册，送 {MEMBER_RULES.signupBonusPoints} 积分（{MEMBER_RULES.signupBonusDays} 天有效），注册后 {MEMBER_RULES.freeTrialDays} 天不限量。</p>
          {checking ? (
            <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />正在确认登录状态…</p>
          ) : (
            <>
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
            </>
          )}
          {notice && <p role="status" className="text-xs leading-6 text-amber-800 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">{notice}</p>}
          <p className="text-xs leading-6 text-gray-500">登录即同意<a className="text-indigo-700 underline" href="/privacy" target="_blank" rel="noopener noreferrer">隐私政策</a>。图片仍在浏览器本地处理，不上传服务器。</p>
        </section>
      </main>
    </div>
  )
}
