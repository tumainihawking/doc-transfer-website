import { parseLogoSvg } from './vector-logo.js';

let pending;
export function preloadLogoCinema() {
  if (pending) return pending;
  pending = fetch('/portrait_logo.svg', { signal: AbortSignal.timeout(8000) }).then(async response => {
    if (!response.ok) throw new Error('Unable to load vector logo');
    return { logo: parseLogoSvg(await response.text()) };
  }).catch(error => { pending = null; throw error; });
  return pending;
}
