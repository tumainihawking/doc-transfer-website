import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AudioLines, Check, ChevronDown, ChevronRight, Download,
  FileImage, FileText, Film, Grid2X2, HardDrive, History, Info, Layers3,
  LoaderCircle, LockKeyhole, Menu, PanelLeftClose, PanelLeftOpen, Plus, Settings2, RotateCcw, Search, ShieldCheck, SlidersHorizontal,
  Sparkles, Trash2, Upload, X, Zap, CheckCircle2, AlertCircle } from 'lucide-react';
import { CATEGORY_LABELS, DEFAULT_OPTIONS, FORMATS, MAX_FILES, MAX_FILE_SIZE, MAX_FILE_SIZE_MB, RETENTION_MINUTES, acceptForCategory,
  defaultTarget, formatBytes, formatFromName, maxInputSize, targetsFor } from '../shared/formats.js';
import { AccountGate, Avatar, SettingsDialog, accountRequest } from './account.jsx';
import { AdminView } from './admin.jsx';
import { PortraitEasterEgg } from './portrait-easter-egg.jsx';
import { SpectrumEasterEgg } from './spectrum-easter-egg.jsx';
import { SidebarSelection } from './sidebar-selection.jsx';
import { LogoCinema } from './logo-cinema.jsx';
import { createSpectrumClock, pauseSpectrumClock, resumeSpectrumClock, spectrumRemaining } from './spectrum-clock.js';
import './styles.css';
import './account.css';
import './login-motion.css';

const ICONS = { all: Grid2X2, audio: AudioLines, video: Film, image: FileImage, document: FileText };
const CATEGORY_NAMES = { audio: '音频', video: '视频', image: '图片', document: '文档' };
const ACTIVE = ['uploading', 'queued', 'converting'];
const STATUS = { ready: '等待转换', uploading: '正在上传', queued: '排队中', converting: '正在转换', done: '转换完成', error: '转换失败', cancelled: '已取消' };
const PRESETS = [
  { from: 'MP4', to: 'MP3', category: 'video', icon: AudioLines, description: '提取音频' },
  { from: 'PNG', to: 'JPG', category: 'image', icon: FileImage, description: '转换图片' },
  { from: 'JPG', to: 'PDF', category: 'image', icon: FileText, description: '图片转文档' },
  { from: 'PDF', to: 'Word', target: 'docx', category: 'document', icon: FileText, description: '可编辑文档' },
];

function Logo() {
  return <div className="brand"><img src="/hantrans-icon.jpeg" alt="" width="42" height="42" /><span>HanTrans</span></div>;
}
function App({ user, onUserChange, onLogout, entering }) {
  const [category, setCategory] = useState('all');
  const [view, setView] = useState('convert');
  const [items, setItems] = useState([]);
  const [history, setHistory] = useState([]);
  const [health, setHealth] = useState(null);
  const [online, setOnline] = useState(null);
  const [options, setOptions] = useState({ ...DEFAULT_OPTIONS });
  const [outputFormat, setOutputFormat] = useState('auto');
  const [preset, setPreset] = useState(null);
  const [modal, setModal] = useState(null);
  const [notice, setNotice] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [starting, setStarting] = useState(false);
  const [zipping, setZipping] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [portraitOpen, setPortraitOpen] = useState(false);
  const [spectrum, setSpectrum] = useState(null);
  const [cinemaOpen, setCinemaOpen] = useState(false);
  const finishSpectrum = useCallback(() => { setSpectrum(null); setCinemaOpen(false); }, []);
  const startSpectrum = useCallback(() => { setPortraitOpen(false); setSpectrum(createSpectrumClock(Date.now())); }, []);
  const finishCinema = useCallback(() => {
    const now = Date.now();
    setCinemaOpen(false); setSpectrum(current => resumeSpectrumClock(current, now));
  }, []);
  const input = useRef(null);
  const requests = useRef(new Map());
  const cancelled = useRef(new Set());
  const previews = useRef(new Map());
  const dragDepth = useRef(0);
  const toast = useCallback((text, kind = 'success') => setNotice({ text, kind, time: Date.now() }), []);
  const cinemaFailed = useCallback(() => { finishCinema(); toast('动画资源暂时未能加载，已返回工作台。', 'error'); }, [finishCinema, toast]);

  useEffect(() => {
    let disposed = false;
    async function check() {
      try {
        const response = await fetch('/api/health', { signal: AbortSignal.timeout(6000) });
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!disposed) { setHealth(result); setOnline(result.status === 'ready'); }
      } catch { if (!disposed) setOnline(false); }
    }
    async function refresh() {
      try {
        const response = await fetch('/api/jobs', { signal: AbortSignal.timeout(6000) });
        if (response.status === 401) { window.dispatchEvent(new Event('hantrans:signout')); return; }
        if (!response.ok) return;
        const records = await response.json();
        if (disposed) return;
        setHistory(records.reverse());
        const map = new Map(records.map(j => [j.id, j]));
        setItems(current => current.map(item => {
          if (!item.serverId) return item;
          const job = map.get(item.serverId);
          return job ? { ...item, status: job.status, progress: job.progress, message: job.message,
            error: job.error, resultName: job.resultName, resultSize: job.resultSize } : { ...item, status: 'error', error: '文件已删除或过期，请重新上传。' };
        }));
      } catch { /* Connection feedback is provided by the health check. */ }
    }
    void check(); void refresh();
    const healthTimer = setInterval(check, 15000);
    const timer = setInterval(refresh, 1300);
    return () => { disposed = true; clearInterval(timer); clearInterval(healthTimer); };
  }, []);
  useEffect(() => { if (!notice) return; const id = setTimeout(() => setNotice(null), 4500); return () => clearTimeout(id); }, [notice]);
  useEffect(() => () => { for (const url of previews.current.values()) URL.revokeObjectURL(url); for (const request of requests.current.values()) request.abort(); }, []);

  const updateItem = (id, update) => setItems(current => current.map(item => item.id === id ? { ...item, ...update } : item));
  const busy = starting || items.some(i => ACTIVE.includes(i.status));
  const ready = items.filter(i => ['ready', 'error', 'cancelled'].includes(i.status) && i.file);
  const completed = items.filter(i => i.status === 'done');
  const selectedCategory = preset?.category ?? category;
  const wordSelected = outputFormat === 'docx' || items.some(item => item.target === 'docx');
  const textSelected = outputFormat === 'txt' || items.some(item => item.target === 'txt');
  const markdownSelected = outputFormat === 'md' || items.some(item => item.target === 'md' || item.format.id === 'md');
  const textInput = items.some(item => ['txt', 'md'].includes(item.format.id));
  const heifSelected = ['heic', 'heif'].includes(outputFormat) || items.some(item => ['heic', 'heif'].includes(item.format.id) || ['heic', 'heif'].includes(item.target));
  const pdfInput = !items.length || items.some(item => item.format.id === 'pdf');
  const stillImageSelected = items.some(item => ['gif', 'webp', 'avif'].includes(item.format.id) || item.target === 'gif');
  const iconSelected = outputFormat === 'ico' || items.some(item => item.target === 'ico');

  function navigate(nextCategory) {
    setCategory(nextCategory); setView('convert'); setPreset(null); setSidebarOpen(false);
  }
  function openLogo() {
    if (cinemaOpen) return;
    const now = Date.now();
    if (spectrumRemaining(spectrum, now) > 0) {
      setSpectrum(current => pauseSpectrumClock(current, now)); setCinemaOpen(true);
    } else {
      setSpectrum(null); setSidebarOpen(false); setPortraitOpen(true);
    }
  }
  function addFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    const next = [];
    const errors = [];
    for (const file of files) {
      if (items.length + next.length >= MAX_FILES) { errors.push(`每批最多添加 ${MAX_FILES} 个文件`); break; }
      const format = formatFromName(file.name);
      if (!format) { errors.push(`不支持 ${file.name} 的文件格式`); continue; }
      if (file.size === 0) { errors.push(`${file.name} 是空文件`); continue; }
      if (file.size > maxInputSize(format)) { errors.push(`${file.name} 超过 ${Math.round(maxInputSize(format) / 1024 ** 2)} MB`); continue; }
      if (preset && format.id !== preset.from.toLowerCase() && !(preset.from === 'JPG' && format.id === 'jpeg')) {
        errors.push(`当前快捷转换需要 ${preset.from} 文件`); continue;
      }
      if (!preset && category !== 'all' && format.category !== category) {
        errors.push(`请添加${CATEGORY_NAMES[category]}文件，或切换到全部文件`); continue;
      }
      if (items.some(i => i.file?.name === file.name && i.file?.size === file.size && i.file?.lastModified === file.lastModified)
        || next.some(i => i.file.name === file.name && i.file.size === file.size && i.file.lastModified === file.lastModified)) {
        errors.push(`${file.name} 已在列表中`); continue;
      }
      const id = crypto.randomUUID();
      let preview;
      if (['jpg', 'jpeg', 'png', 'webp', 'avif'].includes(format.id)) { preview = URL.createObjectURL(file); previews.current.set(id, preview); }
      const target = preset ? preset.target || preset.to.toLowerCase() : (targetsFor(format).some(f => f.id === outputFormat) ? outputFormat : defaultTarget(format));
      next.push({ id, file, name: file.name, format, preview, target, status: 'ready', progress: 0 });
    }
    setItems(current => [...current, ...next]);
    if (next.length) setView('convert');
    if (errors.length) toast(errors.length > 1 ? `${errors[0]}（另有 ${errors.length - 1} 项）` : errors[0], 'error');
  }

  function submitFile(item) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      requests.current.set(item.id, xhr);
      const form = new FormData();
      form.append('file', item.file);
      form.append('target', item.target);
      form.append('options', JSON.stringify(options));
      xhr.open('POST', '/api/jobs');
      xhr.setRequestHeader('X-Forma-Request', '1');
      xhr.timeout = 10 * 60 * 1000;
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) updateItem(item.id, { uploadProgress: Math.round(event.loaded / event.total * 100) });
      };
      xhr.onload = () => {
        requests.current.delete(item.id);
        let data;
        try { data = JSON.parse(xhr.responseText); } catch { return reject(new Error('服务返回异常，请检查转换服务是否启动。')); }
        if (xhr.status >= 400) return reject(new Error(data.error || '文件上传失败'));
        updateItem(item.id, { serverId: data.id, status: data.status, progress: data.progress, message: data.message });
        resolve(data);
      };
      xhr.onerror = () => { requests.current.delete(item.id); reject(new Error('连接中断，请确认本地转换服务已启动。')); };
      xhr.ontimeout = () => { requests.current.delete(item.id); reject(new Error('上传超时，请尝试较小的文件。')); };
      xhr.onabort = () => { requests.current.delete(item.id); reject(new DOMException('已取消', 'AbortError')); };
      xhr.send(form);
    });
  }
  async function runBatch(rows = ready) {
    if (!online) { toast('转换服务未连接，请在项目目录运行 npm start。', 'error'); return; }
    if (!rows.length) { input.current?.click(); return; }
    setStarting(true);
    for (const row of rows) cancelled.current.delete(row.id);
    for (const item of rows) {
      if (cancelled.current.has(item.id)) continue;
      updateItem(item.id, { status: 'uploading', uploadProgress: 0, progress: 0, error: null });
      try { await submitFile(item); }
      catch (error) { updateItem(item.id, { status: error.name === 'AbortError' ? 'cancelled' : 'error', error: error.message }); }
    }
    setStarting(false);
  }
  async function cancelItem(item, remove = false) {
    cancelled.current.add(item.id);
    requests.current.get(item.id)?.abort();
    if (item.serverId) {
      try {
        const response = await fetch(`/api/jobs/${item.serverId}`, { method: 'DELETE', headers: { 'X-Forma-Request': '1' } });
        if (!response.ok && response.status !== 404) throw new Error();
      } catch { toast('未能取消服务端任务，请检查连接。', 'error'); }
    }
    if (remove) {
      const url = previews.current.get(item.id);
      if (url) { URL.revokeObjectURL(url); previews.current.delete(item.id); }
      setItems(current => current.filter(i => i.id !== item.id));
    } else updateItem(item.id, { status: 'cancelled', progress: 0 });
  }
  async function clearItems() {
    for (const item of items) await cancelItem(item, true);
  }
  function selectOutput(target) {
    setOutputFormat(target); setModal(null);
    setItems(current => current.map(item => !ACTIVE.includes(item.status) && item.status !== 'done'
      && targetsFor(item.format).some(f => f.id === target) ? { ...item, target, status: 'ready', error: null } : item));
    if (items.length) toast('已应用到兼容的待转换文件');
  }
  async function downloadAll(records = completed.map(i => ({ ...i, id: i.serverId }))) {
    setZipping(true);
    try {
      const response = await fetch('/api/downloads', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forma-Request': '1' },
        body: JSON.stringify({ ids: records.map(j => j.id) }) });
      if (!response.ok) { const error = await response.json(); throw new Error(error.error); }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'HanTrans-converted.zip'; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) { toast(error.message || '下载失败，请重试。', 'error'); }
    finally { setZipping(false); }
  }

  const accept = preset ? `.${preset.from.toLowerCase()}${preset.from === 'JPG' ? ',.jpeg' : ''}`
    : acceptForCategory(category);
  const hint = preset ? `添加 ${preset.from} 文件，转换为 ${preset.to}` : category === 'all' ? '支持音频、视频、图片与文档' : `添加${CATEGORY_NAMES[category]}文件，选择需要的输出格式`;

  async function toggleSidebar() {
    try {
      const data = await accountRequest('/api/account/preferences', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sidebarCollapsed: !user.preferences.sidebarCollapsed }) });
      onUserChange(data.user);
    } catch (error) { toast(error.message, 'error'); }
  }

  return <div inert={entering} className={`app-shell ${user.preferences.sidebarCollapsed ? 'sidebar-collapsed' : ''} ${entering ? 'workspace-arrival' : ''}`}>
    {sidebarOpen && <button className="sidebar-scrim" aria-label="关闭菜单" onClick={() => setSidebarOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? 'is-open' : ''}`}>
      <SidebarSelection selection={`${view}:${category}`} collapsed={user.preferences.sidebarCollapsed} />
      <button className="brand-button" aria-label="HanTrans" onClick={openLogo}><Logo /></button>
      <div className="nav-label">工作台</div>
      <nav className="main-nav" aria-label="文件类型">
        {Object.keys(CATEGORY_LABELS).map(key => {
          const Icon = ICONS[key];
          return <button key={key} aria-label={key === 'all' ? '所有转换' : `${CATEGORY_NAMES[key]}转换`} title={key === 'all' ? '所有转换' : `${CATEGORY_NAMES[key]}转换`} aria-current={view === 'convert' && category === key ? 'page' : undefined} className={`nav-item ${view === 'convert' && category === key ? 'active' : ''}`} onClick={() => navigate(key)}>
            <Icon size={19} strokeWidth={1.7} /><span>{key === 'all' ? '所有转换' : `${CATEGORY_NAMES[key]}转换`}</span>
            {key === 'all' && <span className="nav-count">{FORMATS.length}</span>}
          </button>;
        })}
      </nav>
      <div className="nav-divider" />
      <button aria-current={view === 'history' ? 'page' : undefined} className={`nav-item ${view === 'history' ? 'active' : ''}`} onClick={() => { setView('history'); setSidebarOpen(false); }}>
        <History size={19} strokeWidth={1.7} /><span>转换记录</span>{history.length > 0 && <span className="history-count">{history.length}</span>}
      </button>
      <button className="nav-item" onClick={() => setModal('formats')}><Layers3 size={19} strokeWidth={1.7} /><span>支持的格式</span></button>
      {user.role === 'admin' && <><div className="nav-divider" /><button className={`nav-item ${view === 'admin' ? 'active' : ''}`} aria-current={view === 'admin' ? 'page' : undefined} aria-label="管理中心" title="管理中心" onClick={() => { setView('admin'); setSidebarOpen(false); }}><ShieldCheck size={19} strokeWidth={1.7} /><span>管理中心</span></button></>}
      <div className="sidebar-bottom">
        <button className="nav-item settings-trigger" aria-label="设置" title="设置" onClick={() => { setModal('settings'); setSidebarOpen(false); }}><Settings2 size={19} strokeWidth={1.6} /><span>设置</span></button>
        <button className="sidebar-collapse" aria-label={user.preferences.sidebarCollapsed ? '展开边栏' : '收起边栏'} title={user.preferences.sidebarCollapsed ? '展开边栏' : '收起边栏'} onClick={toggleSidebar}>{user.preferences.sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}<span>{user.preferences.sidebarCollapsed ? '展开边栏' : '收起边栏'}</span></button>
      </div>
    </aside>

    <div className="main-shell">
      <header className="topbar">
        <div className="breadcrumb"><button className="mobile-menu icon-button" aria-label="打开菜单" onClick={() => setSidebarOpen(true)}><Menu size={21} /></button><button className="mobile-brand" onClick={openLogo}>HanTrans</button><span className="desktop-context">工作台</span><ChevronRight className="desktop-context" size={14} /><strong className="desktop-context">{view === 'admin' ? '管理中心' : view === 'history' ? '转换记录' : CATEGORY_LABELS[category]}</strong></div>
        <div className="topbar-actions"><span className={`engine-status ${online === false ? 'offline' : ''}`} role="status"><HardDrive size={14} />{online === null ? '正在连接' : online ? '本地服务已连接' : '转换服务未连接'}</span><button className="user-menu" aria-label="账户设置" onClick={() => setModal('settings')}><Avatar user={user} size={30} /><span>{user.username}</span><ChevronDown size={14} /></button></div>
      </header>

      <main className="workspace">
        {view === 'convert' ? <>
          <section className="page-heading"><h1>文件转换</h1><p>添加文件，选择需要的格式。</p></section>

          <section className="converter-card" aria-label="文件转换工作台">
            <div className="file-workspace">
              <div className="card-heading"><h2>添加文件</h2><span>最多 {MAX_FILES} 个文件</span></div>
              <div className="file-tabs" role="tablist" aria-label="选择文件类型">
                {Object.keys(CATEGORY_LABELS).map(key => {
                  const Icon = ICONS[key];
                  return <button key={key} role="tab" aria-selected={category === key} className={category === key ? 'selected' : ''} onClick={() => { setCategory(key); setPreset(null); }}><Icon size={16} />{CATEGORY_LABELS[key]}</button>;
                })}
              </div>
              {preset && <div className="preset-banner"><Sparkles size={15} /><span>快捷转换：{preset.from} 转 {preset.to}</span><button className="icon-button" onClick={() => setPreset(null)} aria-label="取消快捷转换"><X size={15} /></button></div>}
              <div className={`dropzone ${dragging ? 'dragging' : ''} ${items.length ? 'compact' : ''}`}
                onDragEnter={event => { event.preventDefault(); dragDepth.current++; setDragging(true); }}
                onDragOver={event => event.preventDefault()}
                onDragLeave={event => { event.preventDefault(); if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } }}
                onDrop={event => { event.preventDefault(); dragDepth.current = 0; setDragging(false); addFiles(event.dataTransfer.files); }}>
                <input ref={input} type="file" id="file-upload" aria-label="添加待转换文件" tabIndex={-1} multiple accept={accept} onChange={event => { addFiles(event.target.files); event.target.value = ''; }} className="file-input" />
                {items.length ? <button className="add-more" onClick={() => input.current?.click()}><Plus size={19} /> 添加更多文件<span>或拖拽文件到这里</span></button> : <>
                  <div className="upload-glyph" aria-hidden="true"><Upload size={28} strokeWidth={1.4} /></div>
                  <h3>{dragging ? '松开鼠标，添加文件' : '将文件拖放到这里'}</h3><p>{hint}</p>
                  <button className="primary-button choose-button" onClick={() => input.current?.click()}><Plus size={19} />选择文件</button>
                  <div className="upload-limits">单个文件最大 {MAX_FILE_SIZE_MB} MB<span />每批最多 {MAX_FILES} 个文件</div>
                </>}
              </div>
              {items.length > 0 && <div className="queue-section"><div className="queue-title"><span>已添加 <strong>{items.length}</strong> 个文件 <span className="queue-size">{formatBytes(items.reduce((sum, i) => sum + i.file.size, 0))}</span></span><button disabled={starting} className="text-button" onClick={clearItems}><Trash2 size={14} />清空列表</button></div><div className="file-list">{items.map(item => <FileRow key={item.id} item={item} update={update => updateItem(item.id, update)} remove={() => cancelItem(item, true)} cancel={() => cancelItem(item)} retry={() => runBatch([item])} busy={busy} />)}</div></div>}
              <div className="supported-line"><ShieldCheck size={15} /><span>安全保障中</span><button onClick={() => setModal('formats')}>查看全部格式<ChevronRight size={13} /></button></div>
            </div>

            <aside className="settings-panel" aria-label="转换设置"><div className="settings-title"><SlidersHorizontal size={18} /><h2>转换设置</h2><button className="icon-button reset-button" title="恢复默认设置" aria-label="恢复默认设置" disabled={busy} onClick={() => { setOptions({ ...DEFAULT_OPTIONS }); setOutputFormat('auto'); setPreset(null); setItems(current => current.map(item => ['ready', 'error', 'cancelled'].includes(item.status) ? { ...item, target: defaultTarget(item.format), status: 'ready', error: null } : item)); toast('已恢复默认设置'); }}><RotateCcw size={15} /></button></div>
              <div className="setting-field"><label>输出格式 <span>应用到兼容文件</span></label><button disabled={busy} className="format-selector" onClick={() => setModal('target')}><span className={`format-mini ${outputFormat === 'auto' ? 'auto' : ''}`}>{outputFormat === 'auto' ? <Sparkles size={16} /> : outputFormat.toUpperCase()}</span><span>{outputFormat === 'auto' ? '自动匹配' : FORMATS.find(f => f.id === outputFormat)?.name || outputFormat.toUpperCase()}<small>{outputFormat === 'auto' ? '根据文件类型自动匹配' : FORMATS.find(f => f.id === outputFormat)?.description}</small></span><ChevronDown size={16} /></button></div>
              {wordSelected && <p className="word-mode-note">导出可编辑的 Word 文档。Markdown 保留基础结构；PDF 扫描页不识别文字，复杂版式可能需要调整。</p>}
              {textSelected && <p className="word-mode-note">导出 UTF-8 纯文本，不保留版式；PDF 仅提取已有文字，不含 OCR。</p>}
              {markdownSelected && <p className="word-mode-note">支持标题、列表、表格、引用和代码块；外链图片保留说明文字。PDF 导出仅提取文字，不还原版式。</p>}
              {(textInput || markdownSelected || outputFormat === 'txt' || selectedCategory === 'document') && <p className="word-mode-note">TXT / Markdown 输入最多 5 MB，支持 UTF-8、UTF-16 和 GB18030。</p>}
              {heifSelected && <p className="word-mode-note">HEIC / HEIF 按主图转换，导出为 8 位静态照片，不保留 Live Photo、景深或 HDR 辅助信息。</p>}
              {stillImageSelected && <p className="word-mode-note">动态图像按首帧转换，GIF 输出为静态图片。</p>}
              {iconSelected && <p className="word-mode-note">ICO 输出为 256 × 256 像素，保留完整图片，以透明背景补齐。</p>}
              <div className="setting-field"><label>转换品质<Info size={14}><title>有损图片与视频的压缩等级；无损格式不受此选项影响。</title></Info></label><div className="quality-segment">{[['small', '小巧'], ['balanced', '均衡'], ['high', '高品质']].map(([value, label]) => <button disabled={busy} key={value} className={options.quality === value ? 'active' : ''} onClick={() => setOptions(o => ({ ...o, quality: value }))}>{label}</button>)}</div><p className="field-caption">{options.quality === 'high' ? '更高画质，文件通常更大' : options.quality === 'small' ? '减小体积，适当降低画质' : '兼顾画质与文件大小'}</p></div>
              <details className="advanced-settings"><summary><span>高级设置</span><ChevronDown size={15} /></summary><div className="advanced-fields">
                {(selectedCategory === 'all' || ['audio', 'video'].includes(selectedCategory)) && <><SelectField label="音频比特率" value={options.audioBitrate} disabled={busy} onChange={value => setOptions(o => ({ ...o, audioBitrate: value }))} choices={['128', '192', '256', '320'].map(v => [v, `${v} kbps`])} /><p className="micro-caption">用于有损音频与视频音轨</p></>}
                {(selectedCategory === 'all' || selectedCategory === 'video') && <SelectField label="视频分辨率" value={options.resolution} disabled={busy} onChange={value => setOptions(o => ({ ...o, resolution: value }))} choices={[["original", "保持原始"], ['1080', '最高 1080p'], ['720', '最高 720p'], ['480', '最高 480p']]} />}
                {['all', 'image', 'document'].includes(selectedCategory) && <SelectField label="图片宽度" value={options.imageWidth} disabled={busy} onChange={value => setOptions(o => ({ ...o, imageWidth: value }))} choices={[["original", "保持原始"], ['2560', '最大 2560 px'], ['1920', '最大 1920 px'], ['1280', '最大 1280 px'], ['640', '最大 640 px']]} />}
                {['all', 'document'].includes(selectedCategory) && pdfInput && <><SelectField label="PDF 页码" value={options.pdfPages} disabled={busy} onChange={value => setOptions(o => ({ ...o, pdfPages: value }))} choices={[["all", wordSelected ? "全部页面（一个 Word 文档）" : textSelected ? "全部页面（一个 TXT 文件）" : markdownSelected ? "全部页面（一个 Markdown 文件）" : "全部页面（多页打包）"], ['first', '仅第一页']]} />{((!textSelected && !markdownSelected) || items.some(item => item.format.id === 'pdf' && !['txt', 'md'].includes(item.target))) && <SelectField label="PDF 渲染清晰度" value={options.pdfDpi} disabled={busy} onChange={value => setOptions(o => ({ ...o, pdfDpi: value }))} choices={[["72", "标准 · 72 DPI"], ['144', '清晰 · 144 DPI'], ['216', '精细 · 216 DPI']]} />}</>}
              </div></details>
              <label className="toggle-row"><span>保留文件元数据<small>保留 EXIF 与媒体标签</small></span><input type="checkbox" disabled={busy} checked={options.keepMetadata} onChange={event => setOptions(o => ({ ...o, keepMetadata: event.target.checked }))} /><span className="toggle-track" /></label>
              <div className="settings-bottom">
                {completed.length > 0 && <button className="secondary-button download-all" disabled={zipping} onClick={() => downloadAll()}>{zipping ? <LoaderCircle size={17} className="spin" /> : <Download size={17} />}下载已完成文件 ({completed.length})</button>}
                <button className="primary-button convert-button" onClick={() => runBatch()} disabled={busy || (items.length > 0 && ready.length === 0) || online === false}>{busy ? <LoaderCircle size={18} className="spin" /> : <Zap size={18} />}{busy ? '正在转换中…' : ready.length ? `开始转换${ready.length > 1 ? ` (${ready.length})` : ''}` : completed.length ? '转换已完成' : '开始转换'}</button><p className="button-caption"><LockKeyhole size={12} />转换结果保留 {RETENTION_MINUTES} 分钟</p>
              </div>
            </aside>
          </section>

          <section className="presets-section"><div className="section-heading"><h2>常用转换</h2><button className="text-button" onClick={() => setModal('formats')}>全部格式<ChevronRight size={14} /></button></div><div className="presets-grid">{PRESETS.map(p => {
            const Icon = p.icon;
            return <button className={`preset-card ${preset?.from === p.from ? 'is-selected' : ''}`} key={p.from} onClick={() => { setPreset(p); setCategory(p.category); setOutputFormat(p.target || p.to.toLowerCase()); setItems(current => current.map(i => ['ready', 'error', 'cancelled'].includes(i.status) && i.format.id === p.from.toLowerCase() ? { ...i, target: p.target || p.to.toLowerCase(), status: 'ready' } : i)); toast(`已选择 ${p.from} 转 ${p.to}，添加文件即可开始`); }}><span className="preset-icon"><Icon size={21} strokeWidth={1.6} /></span><span><strong>{p.from}<span className="preset-to">转</span>{p.to}</strong><small>{p.description}</small></span><ChevronRight className="preset-chevron" size={16} /></button>;
          })}</div></section>

        </> : view === 'admin' && user.role === 'admin' ? <AdminView user={user} /> : <HistoryView records={history} goBack={() => navigate('all')} downloadAll={() => downloadAll(history.filter(j => j.status === 'done').slice(0, MAX_FILES))} zipping={zipping} />}

      </main>
    </div>
    {notice && <div role="status" className={`toast ${notice.kind}`}>{notice.kind === 'error' ? <AlertCircle size={19} /> : <CheckCircle2 size={19} />}<span>{notice.text}</span><button className="icon-button" onClick={() => setNotice(null)} aria-label="关闭提示"><X size={16} /></button></div>}
    {modal === 'settings' ? <SettingsDialog user={user} onUserChange={onUserChange} onLogout={onLogout} close={() => setModal(null)} /> : modal && <AppModal kind={modal} close={() => setModal(null)} selectOutput={selectOutput} selected={outputFormat} />}
    {portraitOpen && <PortraitEasterEgg reduceMotion={user.preferences.reduceMotion} close={() => setPortraitOpen(false)} activateSpectrum={startSpectrum} />}
    {spectrum && <SpectrumEasterEgg until={spectrum.until} paused={spectrum.pausedAt !== null} reduceMotion={user.preferences.reduceMotion} onComplete={finishSpectrum} />}
    {cinemaOpen && <LogoCinema reduceMotion={user.preferences.reduceMotion} remaining={spectrum.remaining} onComplete={finishCinema} onFailure={cinemaFailed} />}
  </div>;
}

function SelectField({ label, value, choices, onChange, disabled }) {
  return <label className="select-field"><span>{label}</span><span className="select-wrap"><select aria-label={label} value={value} onChange={e => onChange(e.target.value)} disabled={disabled}>{choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select><ChevronDown size={14} /></span></label>;
}

function FileRow({ item, update, remove, cancel, retry, busy }) {
  const Icon = ICONS[item.format.category];
  const active = ACTIVE.includes(item.status);
  const percentage = item.status === 'uploading' ? item.uploadProgress || 0 : Math.floor(item.progress || 0);
  return <article className={`file-row ${item.status}`}>
    <div className={`file-thumb ${item.format.category}`}>{item.preview ? <img src={item.preview} alt="" /> : <Icon size={24} strokeWidth={1.5} />}</div>
    <div className="file-info"><strong title={item.name}>{item.name}</strong><div className="file-meta"><span>{formatBytes(item.file.size)}</span><span>·</span><span className={`row-status ${item.status}`}>{item.status === 'done' && <Check size={12} />}{active ? item.message || STATUS[item.status] : STATUS[item.status]}{active && item.status !== 'queued' ? ` ${percentage}%` : ''}</span></div>{item.error && item.status === 'error' && <p className="file-error">{item.error}</p>}{active && <div className={`progress-track ${item.status === 'queued' ? 'queued' : ''}`}><span style={{ width: `${percentage}%` }} /></div>}</div>
    <span className="file-convert-label">转换为</span><div className="row-target"><select aria-label={`${item.name} 输出格式`} value={item.target} disabled={active || item.status === 'done'} onChange={e => update({ target: e.target.value, status: 'ready', error: null })}>{targetsFor(item.format).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select><ChevronDown size={13} /></div>
    {item.status === 'done' ? <a className="row-download icon-button" href={`/api/jobs/${item.serverId}/download`} download title={`下载 ${item.resultName}`} aria-label={`下载 ${item.name}`}><Download size={18} /></a>
      : ['error', 'cancelled'].includes(item.status) ? <button className="icon-button retry-button" disabled={busy} title="重新转换" aria-label={`重试 ${item.name}`} onClick={retry}><RotateCcw size={17} /></button>
        : active ? <button className="icon-button" onClick={cancel} title="取消转换" aria-label={`取消 ${item.name}`}><X size={17} /></button>
          : <span className="row-action-spacer" />}
    <button className="icon-button remove-file" onClick={remove} title="移除文件" aria-label={`移除 ${item.name}`}><Trash2 size={16} /></button>
  </article>;
}

function HistoryView({ records, goBack, downloadAll, zipping }) {
  return <div className="history-page"><div className="history-page-heading"><div><h1>转换记录</h1><p>转换结果保留 {RETENTION_MINUTES} 分钟，记得及时下载。</p></div><button className="secondary-button" onClick={goBack}><Plus size={17} />新建转换</button></div>{records.length ? <section className="history-card"><div className="history-card-heading"><h2>最近的转换 <span>{records.length}</span></h2><button className="text-button" disabled={zipping || !records.some(j => j.status === 'done')} onClick={downloadAll}><Download size={16} />{zipping ? '正在打包…' : records.filter(job => job.status === 'done').length > MAX_FILES ? `下载最近 ${MAX_FILES} 个` : '下载全部已完成文件'}</button></div><div className="history-table">{records.map(j => <div className="history-row" key={j.id}><span className="history-file-icon"><FileText size={22} strokeWidth={1.5} /></span><div className="history-file-info"><strong title={j.name}>{j.name}</strong><span>{new Date(j.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} · 输出为 {j.target.toUpperCase()}{j.resultSize ? ` · ${formatBytes(j.resultSize)}` : ''}</span>{j.error && <span className="file-error">{j.error}</span>}</div><span className={`history-status ${j.status}`}>{j.status === 'done' ? <CheckCircle2 size={15} /> : ACTIVE.includes(j.status) ? <LoaderCircle className="spin" size={15} /> : <AlertCircle size={15} />}{STATUS[j.status]}</span>{j.status === 'done' ? <a className="secondary-button small-button" href={`/api/jobs/${j.id}/download`} download><Download size={15} />下载</a> : <span className="history-action-spacer" />}</div>)}</div></section> : <section className="empty-history"><span><History size={36} strokeWidth={1.2} /></span><h2>还没有转换记录</h2><p>已完成的转换会显示在这里。</p><button className="primary-button" onClick={goBack}><Plus size={17} />添加文件</button></section>}</div>;
}

function AppModal({ kind, close, selectOutput, selected }) {
  const ref = useRef(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('all');
  useEffect(() => { const dialog = ref.current; dialog.showModal(); return () => dialog.close(); }, []);
  const filtered = FORMATS.filter(f => (kind !== 'target' || !f.inputOnly) && (tab === 'all' || f.category === tab) && `${f.name} ${f.description}`.toLowerCase().includes(query.toLowerCase()));
  return <dialog ref={ref} className="modal format-modal" aria-label={kind === 'target' ? '选择输出格式' : '支持的格式'} onClose={close} onClick={event => { if (event.target === event.currentTarget) close(); }}><div className="modal-inner"><div className="modal-heading"><h2>{kind === 'target' ? '选择输出格式' : '支持的格式'}</h2><button className="icon-button" aria-label="关闭弹窗" onClick={close}><X size={21} /></button></div>
    <p className="modal-description">{kind === 'target' ? '应用到兼容的待转换文件，也可以分别设置。' : `音频、视频、图片和文档，共 ${FORMATS.length} 种格式。`}</p>
    <div className="format-search"><Search size={18} /><input autoFocus placeholder="搜索格式，如 MP3、PNG、PDF…" aria-label="搜索格式" value={query} onChange={event => setQuery(event.target.value)} /></div>
    <div className="modal-tabs">{Object.keys(CATEGORY_LABELS).map(key => <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>{key === 'all' ? '全部' : CATEGORY_LABELS[key]}</button>)}</div>
    <div className="format-grid">{filtered.map(format => { const Icon = ICONS[format.category]; return <button key={format.id} className={`format-option ${selected === format.id && kind === 'target' ? 'selected' : ''}`} onClick={() => { if (kind === 'target') selectOutput(format.id); }} disabled={kind === 'formats'}><span className="format-option-icon"><Icon size={20} strokeWidth={1.6} /></span><span><strong>{format.name}{format.inputOnly && <em>仅导入</em>}{format.outputOnly && <em>仅导出</em>}</strong><small>{format.description}</small></span>{selected === format.id && kind === 'target' && <Check size={17} />}</button>; })}{!filtered.length && <p className="no-formats">没有找到这个格式。</p>}</div>
    <div className="format-footnote"><Info size={15} /><p>RAW 仅导入，Word 仅导出。TXT / Markdown 支持文档转换；PSD 为单图层，SVG 嵌入图片；动图和多页图片仅读取首帧或主图。</p></div>
  </div></dialog>;
}

createRoot(document.getElementById('root')).render(<AccountGate>{props => <App {...props} />}</AccountGate>);
