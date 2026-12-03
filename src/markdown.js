'use strict';
// AI output is untrusted. Insert sanitized nodes after the surrounding UI is built.
window.IlhaMarkdown = (() => {
  const escape = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const elements = ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'ul', 'ol', 'li', 'h3', 'blockquote', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td'];
  const parser = new marked.Marked({
    gfm: true,
    breaks: true,
    renderer: {
      // Raw HTML is source text, never an instruction to create UI or load resources.
      html({ text }) { return escape(text); },
      heading({ tokens }) { return `<h3>${this.parser.parseInline(tokens)}</h3>`; },
      // Keep the label without allowing navigation out of the island or remote images.
      link({ tokens }) { return this.parser.parseInline(tokens); },
      image({ text }) { return escape(text); },
      checkbox({ checked }) { return checked ? '☑ ' : '☐ '; }
    }
  });
  let purifier;
  const loadPurifier = () => purifier ??= (window.DOMPurify
    ? Promise.resolve(window.DOMPurify)
    : import('./vendor/purify.es.mjs').then(module => module.default));

  async function renderInto(element, source) {
    const text = String(source ?? '');
    element.classList.add('markdown');
    // Remains readable if the parser or fallback fails to load.
    element.textContent = text;
    try {
      const html = parser.parse(text);
      if ('setHTML' in Element.prototype) {
        element.setHTML(html, { sanitizer: { elements, attributes: [] } });
      } else {
        const clean = await loadPurifier();
        const fragment = clean.sanitize(html, {
          ALLOWED_TAGS: [...elements, '#text'], ALLOWED_ATTR: [],
          ALLOW_ARIA_ATTR: false, ALLOW_DATA_ATTR: false, KEEP_CONTENT: false,
          RETURN_DOM_FRAGMENT: true
        });
        element.replaceChildren(fragment);
      }
    } catch { /* retain the text fallback */ }
  }
  return { renderInto };
})();
