import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { createNameTrail, liveTrail, particlePose, TRAIL_TEXT } from './spectrum-trail.js';
import { createNameCloudAtlas, paintNameCloud } from './name-cloud-atlas.js';
import { createClickRipple, liveClickRipples, paintClickRipple, fallbackRippleColor, RIPPLE_HUE_STEP } from './spectrum-click-ripple.js';
import { preloadLogoCinema } from './logo-cinema-assets.js';
import './spectrum-easter-egg.css';

const BACKGROUNDS = { image: 'backgroundImage', size: 'backgroundSize', position: 'backgroundPosition',
  repeat: 'backgroundRepeat', origin: 'backgroundOrigin', clip: 'backgroundClip', attachment: 'backgroundAttachment' };
const VARIABLES = [...Object.keys(BACKGROUNDS).map(key => `--spectrum-bg-${key}`), '--spectrum-delay'];
const SKIP = 'script,style,noscript,svg,canvas,option,[data-spectrum-ignore]';

function useSpectrumText(until, paused, onComplete) {
  const timing = useRef({ started: Date.now(), pausedAt: null, pausedMs: 0 });
  useLayoutEffect(() => {
    const root = document.documentElement, records = new Map(), dirty = new Set();
    const previous = root.getAttribute('data-spectrum');
    let frame = 0, refreshAll = false;

    function mark(element) {
      if (!(element instanceof HTMLElement) || records.has(element) || element.closest(SKIP)) return;
      const style = getComputedStyle(element);
      if (style.display === 'contents') return;
      const record = { attribute: element.getAttribute('data-spectrum-text'),
        variables: VARIABLES.map(name => [name, element.style.getPropertyValue(name), element.style.getPropertyPriority(name)]) };
      records.set(element, record);
      for (const [key, property] of Object.entries(BACKGROUNDS)) element.style.setProperty(`--spectrum-bg-${key}`, style[property]);
      const time = timing.current;
      element.style.setProperty('--spectrum-delay', `${-((time.pausedAt ?? Date.now()) - time.started - time.pausedMs)}ms`);
      element.setAttribute('data-spectrum-text', '');
    }
    function restore(element, record) {
      for (const [name, value, priority] of record.variables) {
        if (value) element.style.setProperty(name, value, priority); else element.style.removeProperty(name);
      }
      if (record.attribute === null) element.removeAttribute('data-spectrum-text'); else element.setAttribute('data-spectrum-text', record.attribute);
      // Do not leave an empty inline-style attribute on originally unstyled text.
      if (!element.style.length) element.removeAttribute('style');
    }
    function collect(node) {
      if (node.nodeType === Node.TEXT_NODE) { if (node.textContent.trim()) mark(node.parentElement); return; }
      if (!(node instanceof HTMLElement) || node.closest(SKIP)) return;
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode())) if (text.textContent.trim()) mark(text.parentElement);
      for (const element of [node, ...node.querySelectorAll('input,textarea,select')]) {
        if (element.matches('textarea,select') || element.tagName === 'INPUT'
          && !['hidden', 'checkbox', 'radio', 'file', 'range', 'color', 'image'].includes(element.type)) mark(element);
      }
    }
    function flush() {
      frame = 0;
      for (const [element, record] of records) if (!element.isConnected) { restore(element, record); records.delete(element); }
      if (refreshAll) {
        // Read the actual theme without the temporary foreground layer applied.
        root.removeAttribute('data-spectrum');
        for (const element of records.keys()) {
          const style = getComputedStyle(element);
          for (const [key, property] of Object.entries(BACKGROUNDS)) element.style.setProperty(`--spectrum-bg-${key}`, style[property]);
        }
        root.setAttribute('data-spectrum', ''); refreshAll = false;
      }
      for (const node of dirty) if (node.isConnected) collect(node);
      dirty.clear();
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(flush); };
    collect(document.body);
    root.setAttribute('data-spectrum', '');
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        if (mutation.type === 'characterData') dirty.add(mutation.target);
        else for (const node of mutation.addedNodes) dirty.add(node);
      }
      schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    const themeObserver = new MutationObserver(() => { refreshAll = true; schedule(); });
    themeObserver.observe(root, { attributes: true, attributeFilter: ['data-appearance', 'style'] });
    return () => {
      observer.disconnect(); themeObserver.disconnect();
      cancelAnimationFrame(frame);
      if (previous === null) root.removeAttribute('data-spectrum'); else root.setAttribute('data-spectrum', previous);
      for (const [element, record] of records) restore(element, record);
      records.clear(); dirty.clear();
    };
  }, []);
  useLayoutEffect(() => {
    const time = timing.current, now = Date.now(), root = document.documentElement;
    if (paused && time.pausedAt === null) time.pausedAt = now;
    else if (!paused && time.pausedAt !== null) { time.pausedMs += now - time.pausedAt; time.pausedAt = null; }
    root.toggleAttribute('data-spectrum-paused', paused);
    return () => root.removeAttribute('data-spectrum-paused');
  }, [paused]);
  useLayoutEffect(() => {
    if (paused) return;
    let timer = 0;
    function checkDeadline() {
      clearTimeout(timer);
      const remaining = until - Date.now();
      if (remaining <= 0) onComplete(); else timer = setTimeout(checkDeadline, remaining);
    }
    checkDeadline();
    document.addEventListener('visibilitychange', checkDeadline);
    window.addEventListener('focus', checkDeadline); window.addEventListener('pageshow', checkDeadline);
    return () => {
      clearTimeout(timer); document.removeEventListener('visibilitychange', checkDeadline);
      window.removeEventListener('focus', checkDeadline); window.removeEventListener('pageshow', checkDeadline);
    };
  }, [until, paused, onComplete]);
}

function useSpectrumCanvas(canvasRef, colorRef, until, paused, reduceMotion) {
  const saved = useRef({ atlas: null, clickIndex: 0 });
  useEffect(() => {
    if (paused) return;
    const canvas = canvasRef.current, context = canvas.getContext('2d', { alpha: true, desynchronized: true });
    if (!context) return;
    const root = document.documentElement, media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const contrast = window.matchMedia('(forced-colors: active)');
    let frame = 0, themeFrame = 0, particles = [], previous = null, dpr = 1, atlas = saved.current.atlas;
    let ripples = [];
    let width = 0, height = 0;
    const still = () => reduceMotion || media.matches || contrast.matches;
    const colorCanvas = document.createElement('canvas'); colorCanvas.width = colorCanvas.height = 1;
    const colorPaint = colorCanvas.getContext('2d', { willReadFrequently: true });

    function makeAtlas() {
      if (still()) return;
      const color = getComputedStyle(root).getPropertyValue('--accent').trim() || '#00bcda';
      if (atlas?.color === color && atlas.dpr === dpr) return;
      atlas = createNameCloudAtlas((width, height) => {
        const element = document.createElement('canvas'); element.width = width; element.height = height;
        return element;
      }, color, dpr);
      saved.current.atlas = atlas;
      canvas.dataset.trailColor = color;
    }
    function scheduleTheme() {
      if (!themeFrame) themeFrame = requestAnimationFrame(() => { themeFrame = 0; makeAtlas(); });
    }
    function clear() {
      cancelAnimationFrame(frame); frame = 0; particles = []; ripples = []; previous = null;
      canvas.dataset.rippleCount = '0';
      context.clearRect(0, 0, width, height);
    }
    function resize() {
      clear(); dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
      width = window.innerWidth; height = window.innerHeight;
      canvas.width = Math.ceil(width * dpr); canvas.height = Math.ceil(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0); makeAtlas();
    }
    function raise() {
      if (typeof canvas.showPopover !== 'function') return;
      try {
        if (canvas.matches(':popover-open')) canvas.hidePopover();
        canvas.showPopover();
      } catch { /* The ordinary fixed canvas is the fallback on older browsers. */ }
    }
    function draw(now) {
      frame = 0;
      context.clearRect(0, 0, width, height);
      if (still() || !atlas || Date.now() >= until || document.hidden) { clear(); return; }
      ripples = liveClickRipples(ripples, now);
      if (canvas.dataset.rippleCount !== String(ripples.length)) canvas.dataset.rippleCount = String(ripples.length);
      const gain = 1 / Math.sqrt(Math.max(1, ripples.length));
      for (const ripple of ripples) paintClickRipple(context, ripple, now, { width, height }, gain);
      particles = liveTrail(particles, now);
      for (const particle of particles) {
        const pose = particlePose(particle, now);
        paintNameCloud(context, atlas, pose, particle.variant);
      }
      context.globalAlpha = 1;
      if (particles.length || ripples.length) frame = requestAnimationFrame(draw);
    }
    function click(event) {
      if (still() || Date.now() >= until || document.hidden || event.button !== 0 || !event.detail) return;
      const probe = colorRef.current, index = saved.current.clickIndex++, now = performance.now();
      const accent = getComputedStyle(root).getPropertyValue('--accent').trim();
      probe.style.setProperty('--click-hue', String(index % 20 * RIPPLE_HUE_STEP));
      probe.style.setProperty('--click-fallback', fallbackRippleColor(accent, index));
      colorPaint.clearRect(0, 0, 1, 1);
      colorPaint.fillStyle = getComputedStyle(probe).color; colorPaint.fillRect(0, 0, 1, 1);
      const color = Array.from(colorPaint.getImageData(0, 0, 1, 1).data).slice(0, 3);
      const ripple = createClickRipple({ x: event.clientX, y: event.clientY }, { width, height }, index, now, color);
      ripples = liveClickRipples([...ripples, ripple], now);
      canvas.dataset.rippleHue = String(ripple.hue);
      canvas.dataset.rippleColor = `rgb(${color.join(',')})`;
      canvas.dataset.rippleOrigin = `${ripple.x},${ripple.y}`;
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function move(event) {
      if (still() || Date.now() >= until || document.hidden || event.pointerType === 'touch') return;
      const point = { x: event.clientX, y: event.clientY }, now = performance.now();
      const additions = createNameTrail(previous, point, now);
      if (!additions.length) return;
      previous = point; particles = liveTrail([...particles, ...additions], now);
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function leave(event) { if (!event.relatedTarget) previous = null; }
    function visibility() { if (document.hidden) clear(); }
    function motionChange() { if (still()) clear(); else makeAtlas(); }
    resize(); raise();
    const dialogs = new MutationObserver(mutations => {
      if (mutations.some(mutation => mutation.type === 'attributes' && mutation.target.tagName === 'DIALOG'
        || [...mutation.addedNodes].some(node => node.nodeType === 1 && (node.matches('dialog') || node.querySelector('dialog'))))) raise();
    });
    dialogs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    const theme = new MutationObserver(scheduleTheme);
    theme.observe(root, { attributes: true, attributeFilter: ['data-appearance', 'style'] });
    window.addEventListener('click', click, { passive: true, capture: true });
    window.addEventListener('pointermove', move, { passive: true, capture: true });
    window.addEventListener('pointerout', leave, { passive: true });
    window.addEventListener('resize', resize);
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', visibility);
    media.addEventListener('change', motionChange); contrast.addEventListener('change', motionChange);
    return () => {
      clear(); cancelAnimationFrame(themeFrame); dialogs.disconnect(); theme.disconnect();
      window.removeEventListener('click', click, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerout', leave);
      window.removeEventListener('resize', resize);
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', visibility);
      media.removeEventListener('change', motionChange); contrast.removeEventListener('change', motionChange);
      try { if (canvas.matches(':popover-open')) canvas.hidePopover(); } catch { /* Already detached. */ }
      atlas = null;
    };
  }, [canvasRef, colorRef, until, paused, reduceMotion]);
}

export function SpectrumEasterEgg({ until, paused = false, reduceMotion, onComplete }) {
  const canvas = useRef(null);
  const color = useRef(null);
  useSpectrumText(until, paused, onComplete);
  useSpectrumCanvas(canvas, color, until, paused, reduceMotion);
  useEffect(() => { void preloadLogoCinema().catch(() => {}); }, []);
  return <>
    <span ref={color} className="spectrum-ripple-color" aria-hidden="true" data-spectrum-ignore />
    <canvas ref={canvas} className="spectrum-trail" popover="manual" aria-hidden="true" data-spectrum-ignore data-trail-text={TRAIL_TEXT} data-spectrum-until={until} data-spectrum-paused={paused} />
    <span className="spectrum-announcement" data-spectrum-ignore role="status">炫彩彩蛋已开启，一分钟后自动恢复。</span>
  </>;
}
