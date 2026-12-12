(() => {
  const attach = frame => {
    let observer;
    frame.addEventListener('load', () => {
      observer?.disconnect();
      try {
        const page = frame.contentDocument?.querySelector('main');
        if (!page) return;
        const fit = () => { frame.style.height = Math.ceil(page.getBoundingClientRect().height + 2) + 'px'; };
        observer = new ResizeObserver(fit);
        observer.observe(page);
        fit();
      } catch { /* The frame may temporarily be on another origin. */ }
    });
  };
  const scan = root => root.querySelectorAll('iframe[data-atelier-frame]').forEach(attach);
  scan(document);
  document.addEventListener('shopify:section:load', event => scan(event.target));
})();
