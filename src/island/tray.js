'use strict';
// ---------- file tray ----------
const EXT_COLOR = [
  [/^(png|jpe?g|gif|webp|svg|bmp|heic|ico)$/, '#ff9fd1'], [/^(mp4|mov|mkv|avi|webm)$/, '#c49bff'], [/^(mp3|wav|flac|m4a|ogg)$/, '#6ee7a0'],
  [/^(pdf)$/, '#ff7a7a'], [/^(docx?|odt|rtf|txt|md)$/, '#7fb2ff'], [/^(xlsx?|csv|ods)$/, '#5fd38d'], [/^(pptx?|key)$/, '#ffb066'],
  [/^(zip|rar|7z|tar|gz)$/, '#e8d27a'], [/^(exe|msi|bat|cmd|ps1)$/, '#9b9ba3'], [/^(js|ts|rs|py|json|html|css|go|java|cs|c|cpp)$/, '#7ee0e0']
];
const fileSize = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? Math.round(b / 1e3) + ' KB' : b + ' B';
const SHELF_ICONS = {
  open: '<svg viewBox="0 0 24 24"><path d="M14 3h7v7M21 3l-9 9M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'
};
function renderShelf() {
  $('#shelfCount').textContent = SHELF.length ? SHELF.length : '';
  if (!SHELF.length) {
    $('#shelfList').innerHTML = `<div class="drop"><b>${dragging ? 'Solte aqui' : 'Bandeja vazia'}</b>Arraste arquivos para a ilha e pegue de volta depois, arrastando para onde quiser.</div>`;
    return;
  }
  $('#shelfList').innerHTML = `<div class="files-grid">${SHELF.map(f => {
    const ext = f.dir ? 'pasta' : (f.name.includes('.') ? f.name.split('.').pop().toLowerCase() : '');
    const color = f.dir ? '#f0d66e' : (EXT_COLOR.find(([re]) => re.test(ext))?.[1] || '#9b9ba3');
    return `<div class="file${f.missing ? ' missing' : ''}" data-file="${esc(f.id)}" title="${esc(f.path)}">
      <div class="ext" style="--x:${color}">${f.dir ? '' : esc(ext.slice(0, 4))}</div>
      <b>${esc(f.name)}</b><span>${f.missing ? 'não encontrado' : f.dir ? 'pasta' : fileSize(f.size)}</span>
      <div class="acts">
        <button data-fact="open" title="Abrir">${SHELF_ICONS.open}</button>
        <button data-fact="reveal" title="Mostrar na pasta">${SHELF_ICONS.folder}</button>
        <button data-fact="remove" title="Tirar da bandeja">${ICON.x}</button>
      </div></div>`;
  }).join('')}</div>
  <div class="foot"><span>${dragging ? 'Solte para adicionar' : 'Arraste um arquivo para fora para usar'}</span><button data-shelf-clear>Limpar bandeja</button></div>`;
}

// ---------- clipboard ----------
function renderClips() {
  if (!CLIPS.length) {
    $('#clipList').innerHTML = `<div class="empty"><b>Nenhuma cópia ainda</b>Copie um texto (Ctrl+C) e ele aparece aqui. Fica só na memória, nunca no disco.</div>`;
    return;
  }
  $('#clipList').innerHTML = `<div class="clips">${CLIPS.map(c => `<div class="clip" data-clip="${c.id}" title="Clique para copiar de novo">
      <p>${esc(c.text.length > 400 ? c.text.slice(0, 400) + '…' : c.text)}</p><span>${ago(c.at)}</span>
      <button class="x" data-clip-remove="${c.id}" title="Apagar">${ICON.x}</button></div>`).join('')}</div>
    <div class="foot"><span>${CLIPS.length} cópia${CLIPS.length > 1 ? 's' : ''} · clique para copiar</span><button data-clip-clear>Limpar</button></div>`;
}

// ---------- network ----------
const NET_ICONS = {
  wifi: '<svg viewBox="0 0 24 24"><path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M2 9a15 15 0 0 1 20 0M12 20h.01"/></svg>',
  wifiOff: '<svg viewBox="0 0 24 24"><path d="M2 2l20 20M8.5 16a5 5 0 0 1 7 0M5 12.5a10 10 0 0 1 5-2.7M2 9a15 15 0 0 1 4.2-2.8M14.5 9.6a10 10 0 0 1 4.5 2.9M10.7 5.1A15 15 0 0 1 22 9M12 20h.01"/></svg>',
  cable: '<svg viewBox="0 0 24 24"><rect x="6" y="3" width="12" height="9" rx="1.5"/><path d="M9 3v3M12 3v3M15 3v3M12 12v4M8 21h8M12 16v5"/></svg>',
  bt: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10-5 5V2l5 5L7 17"/></svg>'
};
function netIcon() {
  if (!NET || !NET.online) return NET_ICONS.wifiOff;
  return NET.wired ? NET_ICONS.cable : NET_ICONS.wifi;
}
function renderNet() {
  $('#netBtn').innerHTML = netIcon();
  if (!NET) { $('#netBox').innerHTML = '<div class="empty">Lendo a rede…</div>'; return; }
  const n = NET;
  const wifiText = n.wifi == null ? (n.online ? `Sem Wi‑Fi neste PC · ${esc(n.network)}` : 'Sem Wi‑Fi neste PC') : !n.wifi ? 'Desligado' : n.wired ? esc(n.network) : n.network ? esc(n.network) : 'Ligado, sem rede';
  const btText = n.bluetooth == null ? 'Indisponível neste PC' : !n.bluetooth ? 'Desligado' : n.devices.length ? esc(n.devices.join(', ')) : 'Nenhum dispositivo conectado';
  $('#netBox').innerHTML = `<div class="netcards">
    <div class="ncard"><div class="top"><div class="ic ${n.online ? 'on' : ''}">${n.wired ? NET_ICONS.cable : n.wifi ? NET_ICONS.wifi : NET_ICONS.wifiOff}</div>
      <div class="tx"><b>${n.wifi == null ? 'Rede' : 'Wi‑Fi'}</b><span>${wifiText}</span></div>
      ${n.wifi == null ? '' : `<label class="sw"><input type="checkbox" data-radio="wifi" ${n.wifi ? 'checked' : ''}></label>`}</div>
      <button class="link" data-netset="${n.wifi == null ? 'network' : 'wifi'}">${n.wifi == null ? 'Configurações de rede' : 'Redes Wi‑Fi'}</button></div>
    <div class="ncard"><div class="top"><div class="ic ${n.bluetooth ? 'on' : ''}">${NET_ICONS.bt}</div>
      <div class="tx"><b>Bluetooth</b><span>${btText}</span></div>
      ${n.bluetooth == null ? '' : `<label class="sw"><input type="checkbox" data-radio="bluetooth" ${n.bluetooth ? 'checked' : ''}></label>`}</div>
      <button class="link" data-netset="bluetooth">Dispositivos Bluetooth</button></div>
  </div>`;
}

// ---------- your own sites and programs ----------
function renderLinks() {
  const links = S?.cfg.apps.links ? (S.cfg.links || []) : [];
  const html = links.map((l, i) => {
    const icon = LINK_ICONS.get(l.target);
    if (icon === undefined) fetchLinkIcon(l.target);
    const letter = esc((l.name || l.target).replace(/^https?:\/\/(www\.)?/, '').charAt(0).toUpperCase());
    return `<button data-link="${i}" title="${esc(l.name || l.target)}">${icon ? `<img src="${esc(icon)}" alt="">` : letter}</button>`;
  }).join('');
  if ($('#links').innerHTML !== html) $('#links').innerHTML = html;
  // the island grows with the links so the clock and the gear keep their room
  $('#island').style.setProperty('--links-w', links.length ? links.length * 31 + 12 + 'px' : '0px');
}
// target -> data URL, or null when it has none (then the letter stays)
const LINK_ICONS = new Map();
async function fetchLinkIcon(target) {
  LINK_ICONS.set(target, null);
  try {
    const url = await invoke('link_icon', { target });
    if (url) { LINK_ICONS.set(target, await centerIcon(url)); renderLinks(); }
  } catch {}
}

// Windows hands program icons inside a bigger, mostly empty square, often not in its middle, and some
// favicons carry uneven margins: cut the empty border away and put the drawing in the middle of a square
function centerIcon(url) {
  return new Promise(done => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h || w > 512 || h > 512) return done(url);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        const a = g.getImageData(0, 0, w, h).data;
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          if (a[(y * w + x) * 4 + 3] > 16) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        }
        if (x1 < 0) return done(url);
        const bw = x1 - x0 + 1, bh = y1 - y0 + 1, side = Math.max(bw, bh);
        const o = document.createElement('canvas'); o.width = side; o.height = side;
        o.getContext('2d').drawImage(c, x0, y0, bw, bh, (side - bw) / 2, (side - bh) / 2, bw, bh);
        done(o.toDataURL('image/png'));
      } catch { done(url); }
    };
    img.onerror = () => done(url);
    img.src = url;
  });
}
