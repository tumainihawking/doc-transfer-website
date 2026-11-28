import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, AudioLines, ChevronLeft, ChevronRight, Download, FileText, LoaderCircle, Minus, Plus, X } from 'lucide-react';
import { accountRequest } from './account.jsx';
import { formatBytes, RETENTION_MINUTES } from '../shared/formats.js';
import './file-preview.css';

async function previewResponse(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event('hantrans:signout'));
    let message = '无法加载预览，请下载文件查看。';
    try { message = (await response.json()).error || message; } catch { /* use the readable fallback */ }
    throw new Error(message);
  }
  return response;
}

export function FilePreviewDialog({ file, close }) {
  const dialog = useRef(null);
  const [details, setDetails] = useState(null);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);
  const asset = details?.assets.find(item => item.id === selected);
  const expiresAt = file.expiresAt || details?.expiresAt;
  useEffect(() => { const node = dialog.current; node.showModal(); return () => node.close(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    accountRequest(`/api/admin/files/${encodeURIComponent(file.id)}`, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setDetails(data); setSelected(data.assets[0]?.id || '');
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [file.id]);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  return <dialog ref={dialog} className="file-preview-dialog" aria-labelledby="file-preview-title" onCancel={event => { event.preventDefault(); close(); }}>
    <header className="file-preview-heading"><div><span>管理员查看</span><h2 id="file-preview-title">文件查看</h2><p title={file.name}>{file.name}{file.username && <> · {file.username}</>}</p></div><button className="icon-button" onClick={close} aria-label="关闭文件查看"><X size={21} /></button></header>
    {details && details.assets.length > 0 && <div className="file-preview-toolbar"><div className="file-version-tabs" role="tablist" aria-label="文件版本">{details.assets.map(item => <button type="button" key={item.id} role="tab" aria-selected={selected === item.id} title={item.name} onClick={() => setSelected(item.id)}>{item.id === 'original' ? '原文件' : item.id === 'result' ? '转换结果' : item.name}</button>)}</div>
      {asset && !expired && <a className="secondary-button file-preview-download" href={asset.downloadUrl} download><Download size={16} />下载{asset.id === 'original' ? '原文件' : asset.id === 'result' ? '结果' : '文件'}</a>}
    </div>}
    {asset && <div className="file-preview-meta"><strong title={asset.name}>{asset.name}</strong><span>{formatBytes(asset.size)}</span></div>}
    {error || expired ? <div className="file-preview-placeholder" role="alert"><AlertCircle size={28} /><p>{expired ? '文件保留期已结束，已停止访问。' : error}</p></div>
      : !details ? <div className="file-preview-placeholder"><LoaderCircle className="spin" size={27} /><p>正在加载文件</p></div>
        : !asset ? <div className="file-preview-placeholder"><FileText size={30} /><p>文件已清理，暂时没有可查看的内容。</p></div>
          : <AssetPreview key={asset.id} asset={asset} />}
    <footer className="file-preview-footer"><span>仅管理员可访问</span><span>转换结束后保留 {RETENTION_MINUTES} 分钟</span></footer>
  </dialog>;
}

function AssetPreview({ asset }) {
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [draft, setDraft] = useState('1');
  const [zoom, setZoom] = useState(100);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const image = ['image', 'pdf'].includes(asset.preview);
  const loading = image && !error && (preview?.page !== page || preview?.source !== asset.previewUrl);
  useEffect(() => {
    if (!asset.previewUrl) return;
    const controller = new AbortController(); let objectUrl;
    setError(''); setPreview(null);
    (async () => {
      const response = await previewResponse(`${asset.previewUrl}&page=${page}`, controller.signal);
      const total = Number(response.headers.get('X-Preview-Page-Count')) || 1;
      const blob = await response.blob(); if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob); setPreview({ url: objectUrl, page, source: asset.previewUrl }); setPageCount(total);
    })().catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [asset.previewUrl, page]);
  function showPage(value) {
    if (!Number.isInteger(value) || value < 1 || value > pageCount) { setDraft(String(page)); return; }
    setDraft(String(value));
    if (value !== page) { setError(''); setPage(value); }
  }
  function jump() { showPage(Number(draft)); }
  return <div className="file-preview-content">
    {image && <div className="file-preview-controls">{asset.preview === 'pdf' ? <div className="file-page-controls"><button className="icon-button" aria-label="上一页" disabled={page <= 1 || loading} onClick={() => showPage(page - 1)}><ChevronLeft size={18} /></button><label><input aria-label="预览页码" inputMode="numeric" value={draft} onChange={event => setDraft(event.target.value)} onBlur={jump} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); jump(); } }} /><span>/ {pageCount} 页</span></label><button className="icon-button" aria-label="下一页" disabled={page >= pageCount || loading} onClick={() => showPage(page + 1)}><ChevronRight size={18} /></button></div> : <span>图片预览</span>}
      <div className="file-zoom-controls"><button className="icon-button" aria-label="缩小预览" disabled={zoom <= 50} onClick={() => setZoom(zoom - 25)}><Minus size={16} /></button><button className="file-zoom-value" aria-label="重置预览缩放" onClick={() => setZoom(100)}>{zoom}%</button><button className="icon-button" aria-label="放大预览" disabled={zoom >= 200} onClick={() => setZoom(zoom + 25)}><Plus size={16} /></button></div>
    </div>}
    {error ? <div className="file-preview-placeholder" role="alert"><AlertCircle size={28} /><p>{error}</p><span>可以下载文件后查看。</span></div>
      : loading ? <div className="file-preview-placeholder"><LoaderCircle className="spin" size={27} /><p>正在生成预览</p></div>
        : image && preview ? <div className="file-preview-image-scroll"><div className="file-preview-image-size" style={{ width: `${zoom}%` }}><img src={preview.url} alt={`${asset.name}${asset.preview === 'pdf' ? ` 第 ${preview.page} 页` : ' 预览'}`} /></div></div>
          : asset.preview === 'video' ? <div className="file-preview-video"><video controls preload="metadata" src={asset.contentUrl} onError={() => setError('当前浏览器无法播放此视频。')} /></div>
            : asset.preview === 'audio' ? <div className="file-preview-audio"><span><AudioLines size={37} strokeWidth={1.3} /></span><p>{asset.name}</p><audio controls preload="metadata" src={asset.contentUrl} onError={() => setError('当前浏览器无法播放此音频。')} /></div>
              : <div className="file-preview-placeholder"><FileText size={34} strokeWidth={1.4} /><p>此格式请下载后查看</p><span>原文件内容会完整保留。</span></div>}
  </div>;
}
