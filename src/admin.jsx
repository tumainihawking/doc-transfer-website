import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Eye, FileText, FolderOpen, HardDrive, KeyRound, LoaderCircle, RefreshCw, Search, ShieldCheck, Trash2, UsersRound, X } from 'lucide-react';
import { accountRequest, Avatar, PasswordField } from './account.jsx';
import { formatBytes, RETENTION_MINUTES } from '../shared/formats.js';
import { FilePreviewDialog } from './file-preview.jsx';
import './admin.css';

const request = (route, body, method = 'POST') => accountRequest(route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const date = value => value ? new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value)) : '暂无记录';
const statusText = { queued: '排队中', converting: '转换中', done: '已完成', error: '转换失败', cancelled: '已取消', orphaned: '未关联' };

export function AdminView({ user }) {
  const [tab, setTab] = useState('users');
  const [users, setUsers] = useState([]);
  const [files, setFiles] = useState([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [selectedUsers, setSelectedUsers] = useState(new Set());
  const [action, setAction] = useState(null);
  const [viewFile, setViewFile] = useState(null);
  const mounted = useRef(true);
  const refreshingRef = useRef(false);
  const reloadRequested = useRef(false);
  const load = useCallback(async () => {
    if (refreshingRef.current) { reloadRequested.current = true; return; }
    refreshingRef.current = true; setRefreshing(true);
    try {
      const [accounts, storage] = await Promise.all([accountRequest('/api/admin/users'), accountRequest('/api/admin/files')]);
      if (!mounted.current) return;
      setUsers(accounts.users); setFiles(storage.files); setError('');
      setSelected(current => new Set([...current].filter(id => storage.files.some(file => file.id === id))));
      setSelectedUsers(current => new Set([...current].filter(id => id !== user.id && accounts.users.some(account => account.id === id))));
    } catch (error) { if (mounted.current) setError(error.message); }
    finally {
      refreshingRef.current = false;
      if (mounted.current) {
        setLoading(false); setRefreshing(false);
        if (reloadRequested.current) { reloadRequested.current = false; void load(); }
      }
    }
  }, [user.id]);
  useEffect(() => {
    mounted.current = true; void load();
    const timer = setInterval(load, 10000);
    return () => { mounted.current = false; clearInterval(timer); };
  }, [load]);
  useEffect(() => { if (!feedback) return; const timer = setTimeout(() => setFeedback(''), 5000); return () => clearTimeout(timer); }, [feedback]);
  function changeTab(next) { setTab(next); setQuery(''); setFilter('all'); setSelectedUsers(new Set()); }
  const search = query.trim().toLocaleLowerCase();
  const shownUsers = users.filter(account => `${account.username} ${account.lastIp || ''} ${account.registrationIp || ''}`.toLocaleLowerCase().includes(search)
    && (filter === 'all' || filter === 'online' && account.online || filter === 'disabled' && account.disabled));
  const selectableUsers = shownUsers.filter(account => account.id !== user.id);
  const allUsersSelected = selectableUsers.length > 0 && selectableUsers.every(account => selectedUsers.has(account.id));
  const shownFiles = files.filter(file => `${file.name} ${file.username} ${file.resultName || ''}`.toLocaleLowerCase().includes(search)
    && (filter === 'all' || filter === 'active' && ['queued', 'converting'].includes(file.status) || filter === 'done' && file.status === 'done'));
  const stats = [
    { label: '注册用户', value: users.length, icon: UsersRound },
    { label: '当前在线', value: users.filter(account => account.online).length, icon: ShieldCheck },
    { label: '正在转换', value: files.filter(file => ['queued', 'converting'].includes(file.status)).length, icon: RefreshCw },
    { label: '文件占用', value: formatBytes(files.reduce((total, file) => total + file.storedBytes, 0)), icon: HardDrive },
  ];
  function toggle(id) { setSelected(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
  function toggleUser(id) {
    if (id === user.id) return;
    setSelectedUsers(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  async function perform(password, currentPassword, onProgress) {
    if (action.kind === 'own-password') {
      await request('/api/account/password', { currentPassword, newPassword: password });
      setFeedback('你的密码已修改，其他设备的登录已退出。');
    } else if (action.kind === 'password') {
      await request(`/api/admin/users/${action.user.id}/password`, { newPassword: password });
      setFeedback('密码已修改，该用户的现有登录已退出。');
    } else if (action.kind === 'delete-user') {
      await accountRequest(`/api/admin/users/${action.user.id}`, { method: 'DELETE' });
      setFeedback('用户及其转换文件已删除。');
    } else if (action.kind === 'delete-users') {
      if (action.users.some(account => account.id === user.id)) throw new Error('不能删除当前管理员账户。');
      const failed = [];
      let completed = 0;
      for (let index = 0; index < action.users.length; index++) {
        const account = action.users[index];
        try {
          await accountRequest(`/api/admin/users/${account.id}`, { method: 'DELETE' }); completed++;
        } catch (error) {
          if (error.status === 404) completed++;
          else {
            failed.push({ account, error });
            if ([401, 403].includes(error.status)) {
              failed.push(...action.users.slice(index + 1).map(account => ({ account, error })));
              break;
            }
          }
        }
        onProgress?.({ current: index + 1, total: action.users.length });
      }
      setSelectedUsers(new Set(failed.map(item => item.account.id)));
      if (failed.length) {
        await load();
        setAction({ kind: 'delete-users', users: failed.map(item => item.account) });
        setFeedback(completed ? `已删除 ${completed} 位用户，未完成的用户仍保持选中。` : '');
        throw new Error(`${failed.length} 位用户未能删除。${failed[0].account.username}：${failed[0].error.message}`);
      }
      setFeedback(`所选 ${completed} 位用户及其转换文件已删除。`);
      setFeedback(`所选 ${completed} 位用户及其转换文件已删除。`);
    } else if (action.kind === 'status') {
      await request(`/api/admin/users/${action.user.id}/status`, { disabled: !action.user.disabled }, 'PATCH');
      setFeedback(action.user.disabled ? '账户已启用。' : '账户已停用，现有登录和进行中的转换已停止。');
    } else {
      const results = await Promise.allSettled(action.files.map(file => accountRequest(`/api/admin/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' })));
      const failed = results.filter(result => result.status === 'rejected' && result.reason.status !== 404);
      await load();
      if (failed.length) throw new Error(`${failed.length} 项未能删除，请刷新后重试。`);
      setSelected(new Set()); setFeedback('所选文件与转换记录已删除。');
    }
    setAction(null); await load();
  }
  return <div className="admin-page">
    <header className="admin-heading"><div><span className="admin-eyebrow"><ShieldCheck size={14} />管理员</span><h1>管理中心</h1><p>查看用户，管理转换文件。</p></div>
      <button className="secondary-button admin-refresh" onClick={load} disabled={refreshing}><RefreshCw size={16} className={refreshing ? 'spin' : ''} /><span>刷新</span></button>
    </header>
    <div className="admin-stats">{stats.map(({ label, value, icon: Icon }) => <div className="admin-stat" key={label}><span>{label}<Icon size={17} /></span><strong>{loading ? '—' : value}</strong></div>)}</div>
    {error && <div className="admin-feedback error" role="alert"><AlertCircle size={17} />{error}<button onClick={load}>重试</button></div>}
    {feedback && <div className="admin-feedback" role="status"><Check size={17} />{feedback}</div>}
    <section className="admin-card" aria-label="管理员工作台">
      <div className="admin-card-top"><div className="admin-tabs" role="tablist" aria-label="管理分类">
        <button role="tab" aria-selected={tab === 'users'} aria-controls="admin-panel" onClick={() => changeTab('users')}><UsersRound size={16} />用户<span>{users.length}</span></button>
        <button role="tab" aria-selected={tab === 'files'} aria-controls="admin-panel" onClick={() => changeTab('files')}><FolderOpen size={16} />转换文件<span>{files.length}</span></button>
      </div><span className="admin-live-note">每 10 秒更新</span></div>
      <div className="admin-toolbar"><label className="admin-search"><Search size={17} /><input aria-label={tab === 'users' ? '搜索用户' : '搜索文件或用户'} placeholder={tab === 'users' ? '搜索用户名' : '搜索文件名、用户名'} value={query} onChange={event => { setQuery(event.target.value); setSelectedUsers(new Set()); }} /></label>
        <div className="select-wrap admin-filter"><select aria-label={tab === 'users' ? '筛选用户' : '筛选文件'} value={filter} onChange={event => { setFilter(event.target.value); setSelectedUsers(new Set()); }}><option value="all">全部{tab === 'users' ? '用户' : '文件'}</option>{tab === 'users' ? <><option value="online">当前在线</option><option value="disabled">已停用</option></> : <><option value="active">处理中</option><option value="done">已完成</option></>}</select></div>
      </div>
      {tab === 'users' && shownUsers.length > 0 && <div className={`admin-user-selection ${selectedUsers.size ? 'has-selection' : ''}`}>
        <label className="admin-user-select-all"><input type="checkbox" aria-label="选择当前列表全部用户" disabled={!selectableUsers.length} checked={allUsersSelected}
          ref={node => { if (node) node.indeterminate = !allUsersSelected && selectableUsers.some(account => selectedUsers.has(account.id)); }}
          onChange={event => setSelectedUsers(event.target.checked ? new Set(selectableUsers.map(account => account.id)) : new Set())} /><span>全选当前列表</span></label>
        {selectedUsers.size > 0 && <><span className="admin-user-selection-count">已选 {selectedUsers.size} 位</span><div><button onClick={() => setSelectedUsers(new Set())}>取消选择</button><button className="admin-danger-text" aria-label="批量删除用户" onClick={() => setAction({ kind: 'delete-users', users: shownUsers.filter(account => selectedUsers.has(account.id) && account.id !== user.id) })}><Trash2 size={15} />删除所选</button></div></>}
      </div>}
      {tab === 'files' && selected.size > 0 && <div className="admin-selection"><span>已选择 {selected.size} 项</span><div><button onClick={() => setSelected(new Set())}>取消选择</button><button className="admin-danger-text" onClick={() => setAction({ kind: 'files', files: files.filter(file => selected.has(file.id)) })}><Trash2 size={15} />删除所选</button></div></div>}
      <div id="admin-panel" role="tabpanel" className="admin-panel">
        {loading ? <div className="admin-empty"><LoaderCircle className="spin" size={25} /><p>正在载入</p></div> : tab === 'users' ? shownUsers.length ? <div className="admin-table-scroll"><table className="admin-table users-table"><thead><tr><th>用户</th><th>状态</th><th>最近活动</th><th>用户 IP</th><th>今日上传</th><th className="admin-actions-column">操作</th></tr></thead><tbody>
          {shownUsers.map(account => <tr key={account.id} data-user-id={account.id}><td><div className="admin-user-cell"><input type="checkbox" aria-label={`选择用户 ${account.username}`} disabled={account.id === user.id} checked={selectedUsers.has(account.id)} onChange={() => toggleUser(account.id)} title={account.id === user.id ? '当前管理员无法选择' : `选择 ${account.username}`} /><div className="admin-user"><Avatar user={{ ...account, avatarUrl: null }} size={36} /><div><strong>{account.username}{account.role === 'admin' && <span className="admin-role-tag">管理员</span>}</strong><small>注册于 {date(account.createdAt)}</small></div></div></div></td>
            <td><span className={`admin-state ${account.disabled ? 'disabled' : account.online ? 'online' : 'offline'}`} title="在线状态依据最近 60 秒内的页面心跳更新">{account.disabled ? '已停用' : account.online ? '在线' : '离线'}</span></td>
            <td><span className="admin-date">{date(account.lastSeenAt)}</span></td><td><div className="admin-user-ip"><span title="最近活动 IP">{account.lastIp || '暂无记录'}</span><small>注册：{account.registrationIp || '暂无记录'}</small></div></td><td className="admin-numeric">{formatBytes(account.todayBytes)}</td>
            <td><div className="admin-row-actions"><button title="修改密码" aria-label={`修改 ${account.username} 的密码`} onClick={() => setAction({ kind: account.id === user.id ? 'own-password' : 'password', user: account })}><KeyRound size={15} /><span>修改密码</span></button>{account.id === user.id ? <span className="admin-self">当前账户</span> : <button className={account.disabled ? '' : 'admin-danger-text'} onClick={() => setAction({ kind: 'status', user: account })}>{account.disabled ? '启用' : '停用'}</button>}{account.id !== user.id && <button className="admin-danger-text" aria-label={`删除用户 ${account.username}`} onClick={() => setAction({ kind: 'delete-user', user: account })}><Trash2 size={15} /><span>删除用户</span></button>}</div></td></tr>)}
        </tbody></table></div> : <Empty text="没有符合条件的用户" /> : shownFiles.length ? <div className="admin-table-scroll"><table className="admin-table files-table"><thead><tr><th className="admin-check"><input type="checkbox" aria-label="选择当前列表全部文件" checked={shownFiles.length > 0 && shownFiles.every(file => selected.has(file.id))} onChange={event => setSelected(current => { const next = new Set(current); for (const file of shownFiles) { if (event.target.checked) next.add(file.id); else next.delete(file.id); } return next; })} /></th><th>文件</th><th>上传用户</th><th>状态</th><th>占用空间</th><th>保留至</th><th className="admin-actions-column">操作</th></tr></thead><tbody>
          {shownFiles.map(file => <tr key={file.id} data-file-id={file.id}><td className="admin-check"><input type="checkbox" aria-label={`选择 ${file.name}`} checked={selected.has(file.id)} onChange={() => toggle(file.id)} /></td><td><div className="admin-file"><span className="admin-file-icon"><FileText size={20} strokeWidth={1.6} /></span><div><strong title={file.name}>{file.name}</strong><small title={file.resultName || ''}>{file.resultName || (file.target ? `输出为 ${file.target.toUpperCase()}` : '历史临时文件')}</small></div></div></td><td><span className="admin-owner">{file.username}</span></td><td><span className={`admin-state file-${file.status}`}>{statusText[file.status] || file.status}</span></td><td className="admin-numeric">{formatBytes(file.storedBytes)}</td><td><span className="admin-date">{['error', 'cancelled'].includes(file.status) ? '文件已清理' : file.expiresAt ? date(file.expiresAt) : file.loose ? '自动清理' : `完成后 ${RETENTION_MINUTES} 分钟`}</span></td><td><div className="admin-file-actions"><button className="admin-file-view" disabled={!file.storedBytes || ['error', 'cancelled'].includes(file.status)} aria-label={`查看 ${file.name}`} onClick={() => setViewFile(file)}><Eye size={16} />查看</button><button className="admin-delete" aria-label={`删除 ${file.name}`} title="删除文件" onClick={() => setAction({ kind: 'files', files: [file] })}><Trash2 size={17} /></button></div></td></tr>)}
        </tbody></table></div> : <Empty text={query || filter !== 'all' ? '没有符合条件的文件' : '暂无转换文件'} />}
      </div>
      <footer className="admin-card-footer"><span>{tab === 'users' ? `${shownUsers.length} 位用户` : `${shownFiles.length} 条记录`}</span><span>{tab === 'users' ? '在线状态可能有短暂延迟' : `转换完成后保留 ${RETENTION_MINUTES} 分钟`}</span></footer>
    </section>
    {action && <AdminDialog action={action} close={() => setAction(null)} perform={perform} />}
    {viewFile && <FilePreviewDialog file={files.find(file => file.id === viewFile.id) || viewFile} close={() => setViewFile(null)} />}
  </div>;
}

function Empty({ text }) { return <div className="admin-empty"><FolderOpen size={29} strokeWidth={1.3} /><p>{text}</p></div>; }

function AdminDialog({ action, close, perform }) {
  const dialog = useRef(null);
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null);
  const ownPassword = action.kind === 'own-password';
  const resetting = action.kind === 'password' || ownPassword;
  const batchUsers = action.kind === 'delete-users';
  const deletingUser = action.kind === 'delete-user' || batchUsers;
  const deleting = action.kind === 'files' || deletingUser;
  const title = resetting ? '修改密码' : batchUsers ? '批量删除用户' : deletingUser ? '删除用户' : deleting ? '删除转换文件' : action.user.disabled ? '启用账户' : '停用账户';
  useEffect(() => { const node = dialog.current; node.showModal(); return () => node.close(); }, []);
  async function submit(event) {
    event.preventDefault(); setError('');
    if (resetting && password !== confirmation) { setError('两次输入的密码不一致。'); return; }
    setBusy(true); setProgress(null);
    try { await perform(password, currentPassword, setProgress); }
    catch (error) { setError(error.message); setBusy(false); }
  }
  return <dialog ref={dialog} className="admin-dialog" aria-labelledby="admin-dialog-title" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={submit}><button type="button" className="icon-button admin-dialog-close" aria-label="关闭管理弹窗" onClick={close} disabled={busy}><X size={19} /></button>
      <span className={`admin-dialog-icon ${deleting ? 'danger' : ''}`}>{resetting ? <KeyRound size={23} /> : deleting ? <Trash2 size={23} /> : <ShieldCheck size={23} />}</span>
      <h2 id="admin-dialog-title">{title}</h2>
      <p>{resetting ? ownPassword ? '输入当前密码，再设置新密码。其他设备上的登录将退出。' : `为 ${action.user.username} 设置新密码，无需用户的原密码。该用户现有登录将退出。`
        : batchUsers ? `将永久删除以下 ${action.users.length} 位用户的账户、头像和所有转换文件，停止其上传和转换，并退出现有登录。此操作无法撤销。`
        : deletingUser ? `将永久删除 ${action.user.username} 的账户、头像和所有转换文件，并退出其现有登录。此操作无法撤销。`
        : deleting ? `将删除 ${action.files.length} 项的原文件、转换结果和记录，进行中的转换也会停止。`
          : action.user.disabled ? `${action.user.username} 将恢复登录和转换权限。` : `${action.user.username} 将无法登录，现有登录和进行中的转换也会停止。`}</p>
      {action.kind === 'files' && <ul className="admin-delete-list">{action.files.slice(0, 3).map(file => <li key={file.id}>{file.name}</li>)}{action.files.length > 3 && <li>以及其他 {action.files.length - 3} 项</li>}</ul>}
      {batchUsers && <ul className="admin-delete-list admin-delete-users-list" aria-label="将删除的用户">{action.users.map(account => <li key={account.id}>{account.username}</li>)}</ul>}
      {resetting && <div className="admin-password-fields">{ownPassword && <PasswordField id="admin-current-password" label="当前密码" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} disabled={busy} />}<PasswordField id="admin-new-password" label="新密码" autoComplete="new-password" minLength={8} value={password} onChange={event => setPassword(event.target.value)} disabled={busy} /><PasswordField id="admin-confirm-password" label="确认新密码" autoComplete="new-password" minLength={8} value={confirmation} onChange={event => setConfirmation(event.target.value)} disabled={busy} /></div>}
      {error && <div className="admin-feedback error" role="alert"><AlertCircle size={16} />{error}</div>}
      <div className="admin-dialog-actions"><button type="button" className="secondary-button" disabled={busy} onClick={close}>取消</button><button className={deleting || action.kind === 'status' && !action.user.disabled ? 'admin-danger-button' : 'primary-button'} disabled={busy} type="submit">{busy && <LoaderCircle className="spin" size={16} />}{busy && batchUsers ? `正在删除 ${progress?.current || 0}/${progress?.total || action.users.length}` : title}</button></div>
    </form>
  </dialog>;
}
