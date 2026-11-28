import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { preloadLogoCinema } from './logo-cinema-assets.js';
import { createLogoCinemaRenderer } from './logo-cinema-renderer.js';
import { CINEMA_PHASES, CINEMA_QUOTE, CINEMA_TOTAL_MS } from './logo-cinema-timeline.js';
import { smoothstep } from './spectrum-trail.js';
import './logo-cinema.css';

export function LogoCinema({ reduceMotion, remaining, onComplete, onFailure }) {
  const dialog = useRef(null), canvas = useRef(null), completed = useRef(false);
  const finish = useCallback(() => { if (!completed.current) { completed.current = true; onComplete(); } }, [onComplete]);

  useLayoutEffect(() => {
    const node = dialog.current, focus = document.activeElement;
    const overflow = document.body.style.overflow, padding = document.body.style.paddingRight;
    const gutter = window.innerWidth - document.documentElement.clientWidth;
    if (gutter) document.body.style.paddingRight = `${parseFloat(getComputedStyle(document.body).paddingRight) + gutter}px`;
    document.body.style.overflow = 'hidden'; node.showModal(); node.focus({ preventScroll: true });
    return () => {
      node.close(); document.body.style.overflow = overflow; document.body.style.paddingRight = padding;
      if (focus?.isConnected) focus.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const surface = canvas.current, context = surface.getContext('2d', { alpha: true, desynchronized: true });
    if (!context) { onFailure(); return; }
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0, disposed = false, renderer = null, assets = null, resizePending = true;
    let elapsed = 0, last = performance.now(), width = 0, height = 0, dpr = 1;
    const quiet = () => reduceMotion || media.matches;
    function resize() {
      resizePending = false; width = window.innerWidth; height = window.innerHeight;
      dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
      surface.width = Math.ceil(width * dpr); surface.height = Math.ceil(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (assets) renderer = createLogoCinemaRenderer({ createCanvas: (w, h) => {
        const node = document.createElement('canvas'); node.width = w; node.height = h; return node;
      }, Path: Path2D, logo: assets.logo, width, height, pixelRatio: dpr,
        fontFamily: getComputedStyle(document.documentElement).fontFamily });
    }
    function draw(now) {
      frame = 0;
      if (disposed || document.hidden) return;
      try { if (resizePending) resize(); } catch { onFailure(); return; }
      const delta = Math.max(0, now - last); last = now;
      elapsed = renderer ? elapsed + delta : Math.min(CINEMA_PHASES[0].duration, elapsed + delta);
      let phase;
      if (renderer) {
        try { phase = renderer.draw(context, elapsed, quiet()); } catch { onFailure(); return; }
      }
      else {
        context.clearRect(0, 0, width, height);
        context.fillStyle = `rgba(0,0,0,${smoothstep(0, CINEMA_PHASES[0].duration, elapsed)})`;
        context.fillRect(0, 0, width, height); phase = { name: 'loading' };
      }
      dialog.current.dataset.phase = phase.name;
      dialog.current.dataset.typingPart = phase.typingPart || '';
      dialog.current.dataset.caretVisible = String(Boolean(phase.caretVisible));
      dialog.current.dataset.duration = String(quiet() ? 3600 : CINEMA_TOTAL_MS);
      if (phase.name === 'done') { finish(); return; }
      frame = requestAnimationFrame(draw);
    }
    function scheduleResize() { resizePending = true; }
    function visibility() {
      cancelAnimationFrame(frame); frame = 0; last = performance.now();
      if (!document.hidden) frame = requestAnimationFrame(draw);
    }
    preloadLogoCinema().then(result => {
      if (disposed) return;
      assets = result; resize(); last = performance.now();
    }).catch(() => { if (!disposed) onFailure(); });
    frame = requestAnimationFrame(draw);
    window.addEventListener('resize', scheduleResize);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      disposed = true; cancelAnimationFrame(frame);
      window.removeEventListener('resize', scheduleResize); document.removeEventListener('visibilitychange', visibility);
      renderer = null; assets = null;
    };
  }, [reduceMotion, finish, onFailure]);

  return <dialog ref={dialog} className="logo-cinema" data-spectrum-ignore data-remaining={remaining}
    aria-label="HanTrans 彩蛋动画" tabIndex={-1} onCancel={event => { event.preventDefault(); finish(); }}>
    <canvas ref={canvas} aria-hidden="true" />
    <p className="cinema-accessible">{CINEMA_QUOTE} 可按 Esc 跳过动画，返回工作台。</p>
  </dialog>;
}
