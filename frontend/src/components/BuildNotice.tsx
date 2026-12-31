import { useEffect, useState } from 'react';

// A preview rebuild swaps hashed worker/WASM URLs. An already-open case must
// not be refreshed automatically: it can still hold unsaved mesh changes.
export function BuildNotice() {
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
    if (!import.meta.env.PROD || !entry || !/^https?:$/.test(location.protocol)) return;
    const controller = new AbortController();
    let pending = false;
    const check = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const res = await fetch(location.pathname, {
          mode:'same-origin', cache:'no-store', redirect:'error', signal:controller.signal,
        });
        if (!res.ok || !res.headers.get('X-Aibo-Preview')) return;
        const html = await res.text();
        const script = html.match(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/i)?.[1];
        if (script && new URL(script, location.href).href !== entry) setUpdated(true);
      } catch {
        // A brief rebuild/offline interval is not proof of a new version.
      } finally { pending = false; }
    };
    window.addEventListener('focus', check);
    window.addEventListener('vite:preloadError', check);
    document.addEventListener('visibilitychange', check);
    void check();
    return () => {
      controller.abort();
      window.removeEventListener('focus', check);
      window.removeEventListener('vite:preloadError', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return updated ? <aside className="build-notice" role="status">
    工作台已更新，旧页面可能无法生成模型。请先保存当前修改。
    <a href={location.href} target="_blank" rel="noopener">打开新版</a>
    <button onClick={() => setUpdated(false)} aria-label="关闭更新提示">×</button>
  </aside> : null;
}
