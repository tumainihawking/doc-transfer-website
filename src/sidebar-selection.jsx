import React, { useLayoutEffect, useRef, useState } from 'react';

export function SidebarSelection({ selection, collapsed }) {
  const indicator = useRef(null);
  const [box, setBox] = useState(null);

  useLayoutEffect(() => {
    const sidebar = indicator.current?.parentElement;
    if (!sidebar) return;
    let frame = 0;
    function measure() {
      frame = 0;
      const selected = sidebar.querySelector('.nav-item.active');
      if (!selected) { setBox(null); return; }
      const parent = sidebar.getBoundingClientRect(), target = selected.getBoundingClientRect();
      const next = { x: target.left - parent.left - sidebar.clientLeft + sidebar.scrollLeft,
        y: target.top - parent.top - sidebar.clientTop + sidebar.scrollTop,
        width: target.width, height: target.height };
      setBox(previous => previous && Object.keys(next).every(key => Math.abs(next[key] - previous[key]) < .1) ? previous : next);
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(measure); }
    // Initial placement happens before paint. Subsequent target changes retarget
    // the same CSS transition, including when a second click arrives mid-slide.
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    for (const element of [sidebar, ...sidebar.querySelectorAll('.nav-item')]) observer?.observe(element);
    window.addEventListener('resize', schedule);
    return () => { observer?.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('resize', schedule); };
  }, [selection, collapsed]);

  return <div ref={indicator} hidden={!box} className="sidebar-selection" aria-hidden="true" data-spectrum-ignore
    style={box ? { width: box.width, height: box.height, transform: `translate3d(${box.x}px, ${box.y}px, 0)` } : undefined} />;
}
