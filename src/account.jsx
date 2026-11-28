import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, Check, CheckCircle2, ChevronRight, Eye, EyeOff, FileImage, FileText,
  Film, Fingerprint, Laptop, LoaderCircle, LockKeyhole, LogOut, Moon, Palette, Settings2,
  ShieldCheck, Sun, UserRound, X } from 'lucide-react';
import { DEFAULT_PREFERENCES, TONES, themeValues } from '../shared/preferences.js';

const LOGIN_TRANSITION_MS = 700;

export async function accountRequest(route, options = {}) {
  let response;
  try {
    response = await fetch(route, { ...options, headers: { 'X-Forma-Request': '1', ...options.headers } });
  } catch { throw new Error('无法连接本地服务，请确认网站已经启动。'); }
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) {
    if (data.code === 'AUTH_REQUIRED') window.dispatchEvent(new Event('hantrans:signout'));
    const error = new Error(data.error || '操作失败，请重试。');
    error.code = data.code;
    error.status = response.status;
    throw error;
  }
  return data;
}
const jsonRequest = (route, body, method = 'POST') => accountRequest(route, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

function useAppearance(preferences) {
  useLayoutEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    function apply() {
      const dark = preferences.appearance === 'dark' || (preferences.appearance === 'system' && query.matches);
      const values = themeValues(preferences, dark);
      const root = document.documentElement;
      root.dataset.appearance = dark ? 'dark' : 'light';
      root.dataset.motion = preferences.reduceMotion ? 'reduced' : 'full';
      for (const [key, value] of Object.entries({ '--accent': values.accent, '--accent-soft': values.soft,
        '--accent-ink': values.ink, '--accent-foreground': values.foreground, '--accent-rgb': values.rgb })) root.style.setProperty(key, value);
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#12171e' : '#f5f7fa');
    }
    apply(); query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, [preferences]);
}

export function Avatar({ user, className = '', size = 32 }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [user.avatarUrl]);
  return <span className={`user-avatar ${className}`} style={{ '--avatar-size': `${size}px` }}>
    {user.avatarUrl && !failed ? <img src={user.avatarUrl} alt={`${user.username}的头像`} onError={() => setFailed(true)} />
      : <span aria-hidden="true">{Array.from(user.username)[0]?.toLocaleUpperCase()}</span>}
  </span>;
}

export function AccountGate({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [hasAccounts, setHasAccounts] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [entering, setEntering] = useState(false);
  useAppearance(user?.preferences || DEFAULT_PREFERENCES);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    accountRequest('/api/auth/session', { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setUser(data.user); setHasAccounts(data.hasAccounts); setLoading(false);
    }).catch(error => { if (!controller.signal.aborted) { setError(error.message); setLoading(false); } });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    const signout = () => { setUser(null); setHasAccounts(true); setEntering(false); };
    window.addEventListener('hantrans:signout', signout);
    return () => window.removeEventListener('hantrans:signout', signout);
  }, []);
  useEffect(() => { if (!entering) return; const timer = setTimeout(() => setEntering(false), LOGIN_TRANSITION_MS); return () => clearTimeout(timer); }, [entering]);
  useEffect(() => {
    if (!user?.id) return;
    const tabId = crypto.randomUUID();
    const presence = active => accountRequest('/api/account/presence', { method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tabId, active }) }).catch(() => {});
    const ping = () => presence(true);
    const leave = () => presence(false);
    void ping();
    const timer = setInterval(ping, 15000);
    window.addEventListener('pagehide', leave); window.addEventListener('pageshow', ping); window.addEventListener('focus', ping);
    return () => { clearInterval(timer); window.removeEventListener('pagehide', leave); window.removeEventListener('pageshow', ping); window.removeEventListener('focus', ping); void leave(); };
  }, [user?.id]);
  if (loading || error) return <div className="startup-screen"><img src="/hantrans-icon.jpeg" alt="HanTrans" width="54" height="54" />
    {error ? <><p>{error}</p><button className="secondary-button" onClick={() => setAttempt(value => value + 1)}>重新连接</button></> : <LoaderCircle className="spin" size={19} aria-label="正在连接" />}
  </div>;
  if (!user) return <LoginScreen hasAccounts={hasAccounts} onAuthenticated={account => {
    const reduced = account.preferences.reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setUser(account); setHasAccounts(true); setEntering(!reduced);
  }} />;
  async function logout() {
    await accountRequest('/api/auth/logout', { method: 'POST' });
    setUser(null); setHasAccounts(true); setEntering(false);
  }
  return <div className="authenticated-view" style={{ '--login-duration': `${LOGIN_TRANSITION_MS}ms` }}>
    {children({ user, onUserChange: setUser, onLogout: logout, entering })}
    {entering && <LoginTransition />}
  </div>;
}

function LoginTransition() {
  return <div className="login-success-transition" role="status" aria-label="登录成功，正在进入工作台">
    <div className="login-water-ripples" aria-hidden="true">
      <span className="water-ripple login-water-ripple ripple-primary" />
      <span className="water-ripple login-water-ripple ripple-secondary" />
    </div>
    <div className="login-logo-motion" aria-hidden="true">
      <div className="login-logo-frame">
        <img src="/hantrans-icon.jpeg" alt="" width="96" height="96" />
      </div>
    </div>
    <span className="login-transition-wordmark">HanTrans</span>
  </div>;
}

export function PasswordField({ id, label, value, onChange, autoComplete = 'current-password', minLength, placeholder, disabled }) {
  const [visible, setVisible] = useState(false);
  return <div className="account-field"><label htmlFor={id}>{label}</label><div className="account-input password-input"><LockKeyhole size={17} strokeWidth={1.6} />
    <input id={id} type={visible ? 'text' : 'password'} autoComplete={autoComplete} value={value} onChange={onChange}
      minLength={minLength} maxLength={128} required placeholder={placeholder} disabled={disabled} />
    <button type="button" className="password-visibility" onClick={() => setVisible(value => !value)} aria-label={`${visible ? '隐藏' : '显示'}${label}`}>
      {visible ? <EyeOff size={17} /> : <Eye size={17} />}
    </button>
  </div></div>;
}

function LoginScreen({ hasAccounts, onAuthenticated }) {
  const [mode, setMode] = useState(hasAccounts ? 'login' : 'register');
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState('idle');
  const [verification, setVerification] = useState({ phase: 'loading' });
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const [website, setWebsite] = useState('');
  const registering = mode === 'register';
  const busy = phase !== 'idle';
  useEffect(() => {
    if (!registering) return;
    const controller = new AbortController();
    const worker = new Worker(new URL('./registration-worker.js', import.meta.url), { type: 'module' });
    let expiry;
    setVerification({ phase: 'loading' });
    accountRequest('/api/auth/registration-challenge', { signal: controller.signal }).then(challenge => {
      if (controller.signal.aborted) return;
      expiry = setTimeout(() => setChallengeAttempt(value => value + 1), challenge.expiresInMs - 1000);
      worker.onmessage = ({ data }) => {
        if (controller.signal.aborted) return;
        setVerification(data.error ? { phase: 'error' } : { phase: 'ready', id: challenge.id, proof: data.proof });
        worker.terminate();
      };
      worker.onerror = () => { if (!controller.signal.aborted) setVerification({ phase: 'error' }); };
      worker.postMessage(challenge);
    }).catch(() => { if (!controller.signal.aborted) setVerification({ phase: 'error' }); });
    return () => { controller.abort(); clearTimeout(expiry); worker.terminate(); };
  }, [registering, challengeAttempt]);
  async function submit(event) {
    event.preventDefault(); setError('');
    if (registering && secret !== confirmation) { setError('两次输入的密码不一致。'); return; }
    if (registering && verification.phase !== 'ready') { setError('请等待安全校验完成。'); return; }
    setPhase('submitting');
    try {
      const data = await jsonRequest(`/api/auth/${registering ? 'register' : 'login'}`, { username: name, password: secret, remember,
        ...(registering ? { verification: { id: verification.id, proof: verification.proof }, website } : {}) });
      onAuthenticated(data.user);
    } catch (error) { setError(error.message); setPhase('idle'); if (registering) setChallengeAttempt(value => value + 1); }
  }
  function switchMode() { setMode(registering ? 'login' : 'register'); setError(''); setSecret(''); setConfirmation(''); }
  return <main className={`auth-screen phase-${phase}`}>
    <div className="auth-ambient ambient-one" aria-hidden="true" /><div className="auth-ambient ambient-two" aria-hidden="true" />
    <div className="auth-stage">
      <section className="auth-showcase" aria-label="HanTrans">
        <div className="auth-wordmark"><img src="/hantrans-icon.jpeg" alt="" width="34" height="34" /><span>HanTrans</span></div>
        <div className="auth-sculpture" aria-hidden="true">
          <div className="sculpture-halo" /><div className="sculpture-orbit orbit-one" /><div className="sculpture-orbit orbit-two" />
          <div className="glass-sheet sheet-back" /><div className="glass-sheet sheet-middle" />
          <div className="glass-sheet sheet-front"><img src="/hantrans-icon.jpeg" alt="" /><span className="glass-reflection" /></div>
          <div className="floating-format format-image"><FileImage size={19} strokeWidth={1.5} /><span>PNG</span></div>
          <div className="floating-format format-video"><Film size={18} strokeWidth={1.5} /><span>MP4</span></div>
          <div className="floating-format format-document"><FileText size={18} strokeWidth={1.5} /><span>PDF</span></div>
          <div className="sculpture-shadow" />
        </div>
        <div className="auth-showcase-caption"><span>HanTrans</span><p>文件格式转换工作台</p></div>
        <div className="auth-local-note"><ShieldCheck size={14} strokeWidth={1.5} />在本机处理你的文件</div>
      </section>
      <section className="auth-login-panel" aria-labelledby="auth-title">
        <div className="auth-panel-content">
          <div className="auth-form-mark"><Fingerprint size={25} strokeWidth={1.35} /></div>
          <h1 id="auth-title">{registering ? '创建你的账户' : '欢迎回来'}</h1>
          <p className="auth-description">{registering ? '设置登录信息，开启你的工作台。' : '登录 HanTrans，继续处理文件。'}</p>
          <form className="auth-form" onSubmit={submit}>
            <div className="account-field"><label htmlFor="auth-username">用户名</label><div className="account-input"><UserRound size={17} strokeWidth={1.6} />
              <input id="auth-username" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false}
                value={name} onChange={event => setName(event.target.value)} minLength={2} maxLength={24} required placeholder="输入用户名" disabled={busy} />
            </div></div>
            <PasswordField id="auth-password" label="密码" value={secret} onChange={event => setSecret(event.target.value)}
              autoComplete={registering ? 'new-password' : 'current-password'} minLength={registering ? 8 : undefined} placeholder={registering ? '至少 8 个字符' : '输入密码'} disabled={busy} />
            {registering && <PasswordField id="auth-confirmation" label="确认密码" value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="new-password" placeholder="再次输入密码" disabled={busy} />}
            {registering && <><div className="registration-trap" aria-hidden="true"><label>网站<input name="website" value={website} onChange={event => setWebsite(event.target.value)} tabIndex={-1} autoComplete="off" /></label></div><div className="registration-check" role="status">{verification.phase === 'ready' ? <><ShieldCheck size={16} />安全校验已完成</> : verification.phase === 'error' ? <><AlertCircle size={16} />安全校验暂不可用<button type="button" onClick={() => setChallengeAttempt(value => value + 1)}>重试</button></> : <><LoaderCircle size={16} className="spin" />安全校验中…</>}</div></>}
            <label className="remember-account"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} disabled={busy} /><span>保持登录</span></label>
            {error && <div className="account-feedback error" role="alert"><AlertCircle size={16} /><span>{error}</span></div>}
            <button type="submit" className="auth-submit primary-button" disabled={busy || registering && verification.phase !== 'ready'}>
              {phase === 'submitting' ? <><LoaderCircle size={18} className="spin" />{registering ? '正在创建' : '正在登录'}</>
                  : registering ? '创建账户' : '登录'}
            </button>
          </form>
          <div className="auth-switch"><span>{registering ? '已有账户？' : '还没有账户？'}</span><button type="button" onClick={switchMode} disabled={busy}>{registering ? '登录' : '创建账户'}</button></div>
          <p className="auth-device-note">账户和设置保存在这台电脑上</p>
        </div>
      </section>
    </div>
  </main>;
}

export function SettingsDialog({ user, onUserChange, onLogout, close }) {
  const dialog = useRef(null);
  const avatarInput = useRef(null);
  const [tab, setTab] = useState('profile');
  const [name, setName] = useState(user.username);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [customColor, setCustomColor] = useState(themeValues(user.preferences).accent);
  useEffect(() => { const node = dialog.current; node.showModal(); return () => node.close(); }, []);
  useEffect(() => setName(user.username), [user.username]);
  function changeTab(next) { setTab(next); setFeedback(null); }
  const report = (message, kind = 'success') => setFeedback({ message, kind });
  async function execute(operation) {
    setBusy(true); setFeedback(null);
    try { await operation(); }
    catch (error) { report(error.message, 'error'); }
    finally { setBusy(false); }
  }
  function saveName(event) {
    event.preventDefault();
    execute(async () => {
      const data = await jsonRequest('/api/account', { username: name }, 'PATCH'); onUserChange(data.user); report('账户信息已保存。');
    });
  }
  function savePassword(event) {
    event.preventDefault();
    if (newPassword !== confirmation) { report('两次输入的新密码不一致。', 'error'); return; }
    execute(async () => {
      await jsonRequest('/api/account/password', { currentPassword, newPassword });
      setCurrentPassword(''); setNewPassword(''); setConfirmation(''); report('密码已更新，其他登录会话已退出。');
    });
  }
  function uploadAvatar(event) {
    const file = event.target.files[0]; event.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { report('头像最大 5 MB。', 'error'); return; }
    execute(async () => {
      const form = new FormData(); form.append('avatar', file);
      const data = await accountRequest('/api/account/avatar', { method: 'POST', body: form }); onUserChange(data.user); report('头像已更新。');
    });
  }
  function removeAvatar() {
    execute(async () => { const data = await accountRequest('/api/account/avatar', { method: 'DELETE' }); onUserChange(data.user); report('已恢复默认头像。'); });
  }
  function savePreferences(patch) {
    const previous = user;
    execute(async () => {
      onUserChange({ ...user, preferences: { ...user.preferences, ...patch } });
      try {
        const data = await jsonRequest('/api/account/preferences', patch, 'PATCH');
        onUserChange(data.user); report('外观设置已保存。');
      } catch (error) {
        if (error.code !== 'AUTH_REQUIRED') onUserChange(previous);
        throw error;
      }
    });
  }

  const preferences = user.preferences;
  const tabs = [{ id: 'profile', name: '账户资料', icon: UserRound }, { id: 'security', name: '密码与安全', icon: LockKeyhole }, { id: 'appearance', name: '外观', icon: Palette }];
  return <dialog ref={dialog} className="settings-dialog" aria-label="设置" onClose={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="settings-layout">
      <aside className="settings-navigation"><div className="settings-dialog-title"><Settings2 size={20} strokeWidth={1.6} /><h2>设置</h2></div>
        <div className="settings-account-summary"><Avatar user={user} size={40} /><span><strong>{user.username}</strong><small>个人账户</small></span></div>
        <nav role="tablist" aria-label="设置分类">{tabs.map(({ id, name, icon: Icon }) => <button key={id} role="tab" type="button" aria-selected={tab === id}
          aria-controls={`settings-${id}`} className={tab === id ? 'active' : ''} onClick={() => changeTab(id)}><Icon size={17} strokeWidth={1.6} /><span>{name}</span></button>)}</nav>
        <button type="button" className="logout-button" disabled={busy} onClick={() => execute(async () => { await onLogout(); close(); })}><LogOut size={17} />退出登录</button>
      </aside>
      <section className="settings-content" role="tabpanel" id={`settings-${tab}`}>
        <button className="icon-button settings-close" aria-label="关闭设置" onClick={close}><X size={20} /></button>
        <div className="settings-content-heading"><h2>{tabs.find(t => t.id === tab).name}</h2><p>{tab === 'profile' ? '管理显示在工作台中的个人信息。' : tab === 'security' ? '更新你的登录密码。' : '按你的习惯，调整工作台的样子。'}</p></div>
        {tab === 'profile' && <><div className="avatar-setting-row"><div className="avatar-edit-control"><Avatar user={user} size={76} /><button type="button" className="avatar-camera" aria-label="上传头像" onClick={() => avatarInput.current?.click()} disabled={busy}><Camera size={15} /></button></div>
          <div><button className="secondary-button small-button" type="button" onClick={() => avatarInput.current?.click()} disabled={busy}>更换头像</button>{user.avatarUrl && <button className="text-button remove-avatar" type="button" onClick={removeAvatar} disabled={busy}>移除</button>}<p>JPG、PNG 或 WebP，最大 5 MB</p></div>
          <input ref={avatarInput} id="account-avatar-upload" type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={uploadAvatar} />
        </div><form onSubmit={saveName} className="profile-form"><div className="account-field"><label htmlFor="settings-username">用户名</label><div className="account-input"><UserRound size={17} /><input id="settings-username" autoComplete="username" value={name} onChange={event => setName(event.target.value)} minLength={2} maxLength={24} required disabled={busy} /></div><small>用于登录和右上角显示。</small></div><div className="settings-save-row"><button className="primary-button" type="submit" disabled={busy || name.trim() === user.username}>{busy ? <LoaderCircle size={16} className="spin" /> : null}保存更改</button></div></form></>}
        {tab === 'security' && <form onSubmit={savePassword} className="security-form"><PasswordField id="current-password" label="当前密码" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} disabled={busy} placeholder="输入当前密码" />
          <PasswordField id="new-password" label="新密码" value={newPassword} onChange={event => setNewPassword(event.target.value)} minLength={8} autoComplete="new-password" disabled={busy} placeholder="至少 8 个字符" />
          <PasswordField id="confirm-new-password" label="确认新密码" value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="new-password" disabled={busy} placeholder="再次输入新密码" />
          <div className="settings-save-row"><button className="primary-button" type="submit" disabled={busy}>{busy ? <LoaderCircle size={16} className="spin" /> : null}更新密码</button></div></form>}
        {tab === 'appearance' && <div className="appearance-settings"><fieldset className="appearance-fieldset"><legend>显示模式</legend><div className="appearance-modes">{[{ id: 'light', name: '浅色', icon: Sun }, { id: 'dark', name: '深色', icon: Moon }, { id: 'system', name: '跟随系统', icon: Laptop }].map(({ id, name, icon: Icon }) => <button key={id} type="button" disabled={busy} aria-pressed={preferences.appearance === id} className={preferences.appearance === id ? 'selected' : ''} onClick={() => savePreferences({ appearance: id })}><span className={`appearance-preview preview-${id}`}><i /><b /><em /></span><span><Icon size={14} />{name}</span>{preferences.appearance === id && <Check size={14} className="appearance-selected-check" />}</button>)}</div></fieldset>
          <fieldset className="appearance-fieldset"><legend>主题色调</legend><div className="theme-tones">{TONES.map(tone => <button key={tone.id} type="button" className={preferences.tone === tone.id ? 'selected' : ''} aria-label={tone.name} aria-pressed={preferences.tone === tone.id} disabled={busy} onClick={() => savePreferences({ tone: tone.id })}><span style={{ background: tone.accent }}>{preferences.tone === tone.id && <Check size={16} />}</span><small>{tone.name}</small></button>)}</div><div className="custom-color-control"><label htmlFor="custom-accent">自定义色调</label><div><input id="custom-accent" type="color" aria-label="自定义主题颜色" value={customColor} onChange={event => setCustomColor(event.target.value)} disabled={busy} /><code>{customColor.toUpperCase()}</code><button type="button" className="text-button" disabled={busy} onClick={() => savePreferences({ tone: 'custom', accent: customColor })}>应用</button></div></div></fieldset>
          <label className="motion-preference"><span><strong>减少动态效果</strong><small>简化登录与页面切换动画。</small></span><span className="preference-switch"><input type="checkbox" checked={preferences.reduceMotion} onChange={event => savePreferences({ reduceMotion: event.target.checked })} disabled={busy} /><i /></span></label>
          <p className="appearance-save-note">外观偏好会自动保存到你的账户。</p>
        </div>}
        {feedback && <div className={`account-feedback ${feedback.kind}`} role="status">{feedback.kind === 'error' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}<span>{feedback.message}</span></div>}
      </section>
    </div>
  </dialog>;
}
