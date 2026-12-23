const PX_PER_MM = 3.7795;
let state = {
  pageW: 210, pageH: 297, cols: 2, rows: 4,
  marginTop: 10, marginRight: 10, marginBottom: 10, marginLeft: 10, gap: 5,
  badgeW: 86, badgeH: 54, badgeBg: '#ffffff',
  sizeMode: 'auto', elements: [], selectedId: null, currentRecord: 0,
  csvData: [], csvHeaders: [], snap: false, zoom: 1,
  duplex: false, duplexLayout: 'horizontal', currentSide: 'front', designs: { front: [], back: [] }
};

let canvasScale = 1, badgeWpx = 0, badgeHpx = 0, isDragging = false, dragOffX = 0, dragOffY = 0;
const canvas = document.getElementById('badge-canvas');
const ctx = canvas.getContext('2d');
const imageCache = {}, qrCache = new Map();

function wrapTextToLines(text, maxWidth, measureFn) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let cur = '';
    for (const w of para.split(' ')) {
      const test = cur + (cur ? ' ' : '') + w;
      if (measureFn(test) > maxWidth && cur) { lines.push(cur); cur = w; }
      else cur = test;
    }
    lines.push(cur);
  }
  return lines;
}

// Replace {{field}} placeholders. With a record, missing fields print blank
// rather than the raw placeholder; without one (design mode) they stay visible.
function fillVars(text, record) {
  return String(text || '').replace(/\{\{(.+?)\}\}/g, (m, k) => {
    if (!record) return m;
    k = k.trim();
    // Eventbrite guests have a full name; walk-ins and CSV guests may only have the two halves
    return record[k] || (k === 'name' ? recordName(record) : '');
  });
}

function textFont(el, size) { return `${el.fontStyle||''} ${el.fontWeight||'normal'} ${size}px ${el.fontFamily||'sans-serif'}`; }

// "Fit" text shrinks to stay on one line within the element width (long names)
function fittedFontSize(el, text, mctx) {
  let size = el.fontSize || 14;
  mctx.font = textFont(el, size);
  if (el.fit) { while (size > 6 && mctx.measureText(text).width > el.w) { size -= 0.5; mctx.font = textFont(el, size); } }
  return size;
}

let gmOnDismiss = null;  // called when the generic modal is cancelled/closed without confirming

function closeGenericModal() {
  document.getElementById('generic-modal-overlay').style.display = 'none';
  const cb = gmOnDismiss; gmOnDismiss = null;
  if (cb) cb();
}

// Opens the shared modal. The confirm handler runs after the modal closes, so it
// can open another modal (e.g. "overwrite?") without that one being hidden.
function openGenericModal(title, message, { input = null, cancel = true, okLabel = 'Confirm', danger = false, onConfirm = null } = {}) {
  document.getElementById('gm-title').textContent = title;
  document.getElementById('gm-message').textContent = message;
  const inputEl = document.getElementById('gm-input');
  document.getElementById('gm-input-wrap').style.display = input === null ? 'none' : 'block';
  if (input !== null) inputEl.value = input;
  document.getElementById('gm-cancel-btn').style.display = cancel ? 'inline-flex' : 'none';
  const btn = document.getElementById('gm-confirm-btn');
  btn.textContent = okLabel;
  btn.className = 'btn ' + (danger ? 'danger' : 'primary');
  const confirm = () => {
    gmOnDismiss = null;
    closeGenericModal();
    if (onConfirm) onConfirm(inputEl.value);
  };
  btn.onclick = confirm;
  inputEl.onkeydown = e => { if (e.key === 'Enter') confirm(); };
  // Anything still waiting on the modal this one replaces counts as dismissed
  const replaced = gmOnDismiss; gmOnDismiss = null;
  if (replaced) replaced();
  document.getElementById('generic-modal-overlay').style.display = 'flex';
  setTimeout(() => (input !== null ? inputEl : btn).focus(), 50);
}

function showConfirm(title, message, onConfirm, okLabel = 'Confirm', danger = false) {
  openGenericModal(title, message, { okLabel, danger, onConfirm });
}

function showPrompt(title, message, defaultValue, onConfirm, okLabel = 'OK') {
  openGenericModal(title, message, { input: defaultValue || '', okLabel, onConfirm });
}

function showAlert(title, message) {
  openGenericModal(title, message, { cancel: false, okLabel: 'OK' });
}

// Promise versions: resolve true/value on confirm, false/null when dismissed
function askConfirm(title, message, okLabel = 'Confirm', danger = false) {
  return new Promise(resolve => {
    openGenericModal(title, message, { okLabel, danger, onConfirm: () => resolve(true) });
    gmOnDismiss = () => resolve(false);
  });
}
function askText(title, message, defaultValue = '', okLabel = 'OK') {
  return new Promise(resolve => {
    openGenericModal(title, message, { input: defaultValue, okLabel, onConfirm: v => resolve(v) });
    gmOnDismiss = () => resolve(null);
  });
}

function setSide(side) {
  if (state.currentSide === side) return;
  state.designs[state.currentSide] = [...state.elements];
  state.currentSide = side;
  state.elements = [...(state.designs[side] || [])];
  state.selectedId = null;
  document.getElementById('side-btn-front').classList.toggle('active', side === 'front');
  document.getElementById('side-btn-back').classList.toggle('active', side === 'back');
  redraw(); renderLayers(); renderProps(); updateStatus(); saveToLocal();
}

function copySide() {
  const otherSide = state.currentSide === 'front' ? 'back' : 'front';
  state.designs[otherSide] = JSON.parse(JSON.stringify(state.elements));
  showToast(`Copied ${state.currentSide} design to the ${otherSide}.`);
  saveToLocal();
}

function flipBack() {
  state.elements.forEach(el => {
    el.x = badgeWpx - el.x - el.w;
    if (el.type === 'text') {
      if (el.align === 'left') el.align = 'right';
      else if (el.align === 'right') el.align = 'left';
    }
  });
  redraw(); renderProps(); saveToLocal();
}

function updateDuplexUI() {
  document.getElementById('side-switcher').style.display = state.duplex ? 'block' : 'none';
  document.getElementById('duplex-layout-row').style.display = state.duplex ? 'flex' : 'none';
  if (!state.duplex && state.currentSide === 'back') { setSide('front'); }
  document.getElementById('side-btn-front').classList.toggle('active', state.currentSide !== 'back');
  document.getElementById('side-btn-back').classList.toggle('active', state.currentSide === 'back');
}

function updatePage() {
  state.pageW = +document.getElementById('page-w').value || 210;
  state.pageH = +document.getElementById('page-h').value || 297;
  state.cols = Math.max(1, Math.floor(+document.getElementById('cols').value) || 1);
  state.rows = Math.max(1, Math.floor(+document.getElementById('rows').value) || 1);
  state.marginTop = +document.getElementById('margin-t').value || 0;
  state.marginRight = +document.getElementById('margin-r').value || 0;
  state.marginBottom = +document.getElementById('margin-b').value || 0;
  state.marginLeft = +document.getElementById('margin-l').value || 0;
  state.gap = +document.getElementById('gap').value || 0;
  state.sizeMode = document.getElementById('size-mode').value;
  state.duplexLayout = document.getElementById('duplex-layout').value;

  const wInput = document.getElementById('badge-w'), hInput = document.getElementById('badge-h');
  if (state.sizeMode === 'auto') {
    state.badgeW = (state.pageW - state.marginLeft - state.marginRight - (state.cols - 1) * state.gap) / state.cols;
    state.badgeH = (state.pageH - state.marginTop - state.marginBottom - (state.rows - 1) * state.gap) / state.rows;
    wInput.value = state.badgeW.toFixed(1); hInput.value = state.badgeH.toFixed(1);
    wInput.disabled = true; hInput.disabled = true;
  } else {
    state.badgeW = +wInput.value || 86; state.badgeH = +hInput.value || 54;
    wInput.disabled = false; hInput.disabled = false;
  }

  state.badgeBg = document.getElementById('badge-bg').value;
  document.getElementById('orient-portrait').classList.toggle('active', state.pageH >= state.pageW);
  document.getElementById('orient-landscape').classList.toggle('active', state.pageW > state.pageH);
  document.getElementById('badge-portrait').classList.toggle('active', state.badgeH > state.badgeW);
  document.getElementById('badge-landscape').classList.toggle('active', state.badgeW >= state.badgeH);

  document.getElementById('summary-text').innerHTML = `Page: ${state.pageW}×${state.pageH} mm<br>Grid: ${state.cols} cols × ${state.rows} rows<br>Badge: ${state.badgeW.toFixed(1)}×${state.badgeH.toFixed(1)} mm`;

  const area = document.getElementById('canvas-area');
  if (area && area.clientWidth > 0) {
    const scaleX = (area.clientWidth - 80) / (state.badgeW * PX_PER_MM);
    const scaleY = (area.clientHeight - 80) / (state.badgeH * PX_PER_MM);
    canvasScale = Math.min(scaleX, scaleY, 1) * state.zoom;
    badgeWpx = Math.round(state.badgeW * PX_PER_MM);
    badgeHpx = Math.round(state.badgeH * PX_PER_MM);
    canvas.width = badgeWpx; canvas.height = badgeHpx;
    canvas.style.width = Math.round(badgeWpx * canvasScale) + 'px';
    canvas.style.height = Math.round(badgeHpx * canvasScale) + 'px';
    document.getElementById('zoom-label').textContent = Math.round(canvasScale * 100) + '%';
  }
  document.getElementById('sb-size').textContent = state.badgeW.toFixed(1) + '×' + state.badgeH.toFixed(1) + ' mm';
  updateLayoutPreview(); redraw(); saveToLocal();
}

// ─── SHEET LAYOUT ───────────────────────────────────────────────
// One place decides which badge goes where, so the preview, sheet printing and PDF
// export always agree. Double-sided badges sit next to each other (or one above the
// other) to be folded; a column or row left without a partner stays empty.
function sheetPairing(d) {
  if (!d.duplex) return 'single';
  const across = d.cols >= 2, down = d.rows >= 2;
  if (d.duplexLayout === 'vertical') return down ? 'vertical' : across ? 'horizontal' : 'pages';
  return across ? 'horizontal' : down ? 'vertical' : 'pages';
}

function badgesPerSheet(d) {
  switch (sheetPairing(d)) {
    case 'horizontal': return Math.floor(d.cols / 2) * d.rows;
    case 'vertical': return d.cols * Math.floor(d.rows / 2);
    case 'pages': return 0.5; // one badge fills the sheet: front, then back on the next
    default: return d.cols * d.rows;
  }
}

function sheetCount(d, records) { return Math.ceil(records / badgesPerSheet(d)); }

// → [{ slot, recordIdx, side }] for one sheet
function sheetSlots(d, sheet, records) {
  const mode = sheetPairing(d), per = badgesPerSheet(d), out = [];
  if (mode === 'pages') return [{ slot: 0, recordIdx: Math.floor(sheet / 2), side: sheet % 2 ? 'back' : 'front' }];
  for (let k = 0; k < per && sheet * per + k < records; k++) {
    const recordIdx = sheet * per + k;
    if (mode === 'single') { out.push({ slot: k, recordIdx, side: 'front' }); continue; }
    let front, back;
    if (mode === 'horizontal') {
      const pairs = Math.floor(d.cols / 2);
      front = Math.floor(k / pairs) * d.cols + (k % pairs) * 2;
      back = front + 1;
    } else {
      front = Math.floor(k / d.cols) * 2 * d.cols + (k % d.cols);
      back = front + d.cols;
    }
    out.push({ slot: front, recordIdx, side: 'front' }, { slot: back, recordIdx, side: 'back' });
  }
  return out;
}

// Top-left corner of a slot, in mm
function slotPosition(d, slot) {
  return {
    x: d.marginLeft + (slot % d.cols) * (d.badgeW + d.gap),
    y: d.marginTop + Math.floor(slot / d.cols) * (d.badgeH + d.gap),
  };
}

function updateLayoutPreview() {
  const outline = document.getElementById('page-outline');
  if (!outline || outline.parentElement.clientWidth === 0) return;
  const scale = Math.min((outline.parentElement.clientWidth-80)/state.pageW, (outline.parentElement.clientHeight-80)/state.pageH);
  outline.style.width = (state.pageW * scale) + 'px'; outline.style.height = (state.pageH * scale) + 'px';
  let h = '';
  const bpp = state.cols * state.rows;
  const sides = Object.fromEntries(sheetSlots(state, 0, bpp).map(s => [s.slot, s.side.toUpperCase()]));
  for (let i=0; i<bpp; i++) {
      const r = Math.floor(i / state.cols), c = i % state.cols;
      const x = state.marginLeft + c*(state.badgeW+state.gap), y = state.marginTop + r*(state.badgeH+state.gap);
      const fits = (x+state.badgeW <= state.pageW-state.marginRight+0.1) && (y+state.badgeH <= state.pageH-state.marginBottom+0.1);
      const label = state.duplex ? (sides[i] || '') : '';
      h += `<div class="badge-slot" style="left:${x*scale}px; top:${y*scale}px; width:${state.badgeW*scale}px; height:${state.badgeH*scale}px; border-color:${fits?'var(--accent)':'var(--danger)'}">${label}</div>`;
  }
  h += `<div style="position:absolute; border:1px dashed rgba(255,0,0,0.3); left:${state.marginLeft*scale}px; top:${state.marginTop*scale}px; right:${state.marginRight*scale}px; bottom:${state.marginBottom*scale}px; pointer-events:none"></div>`;
  outline.innerHTML = h;
}

function setOrientation(o) {
  const w = +document.getElementById('page-w').value, h = +document.getElementById('page-h').value;
  if ((o==='landscape' && h>w) || (o==='portrait' && w>h)) { document.getElementById('page-w').value = h; document.getElementById('page-h').value = w; }
  updatePage();
}

function setBadgeOrientation(o) {
  if (state.sizeMode === 'auto') {
    const c = +document.getElementById('cols').value, r = +document.getElementById('rows').value;
    const bW = (state.pageW-state.marginLeft-state.marginRight-(c-1)*state.gap)/c;
    const bH = (state.pageH-state.marginTop-state.marginBottom-(r-1)*state.gap)/r;
    if ((o==='landscape' && bH > bW) || (o==='portrait' && bW > bH)) { document.getElementById('cols').value = r; document.getElementById('rows').value = c; }
  } else {
    const w = +document.getElementById('badge-w').value, h = +document.getElementById('badge-h').value;
    if ((o==='landscape' && h>w) || (o==='portrait' && w>h)) { document.getElementById('badge-w').value = h; document.getElementById('badge-h').value = w; }
  }
  updatePage();
}

function addElement(type) {
  const cx = badgeWpx/2, cy = badgeHpx/2;
  let count = 1, name = type + '_' + count;
  while(state.elements.find(e => e.name === name)) { count++; name = type + '_' + count; }
  let el = { id: Date.now(), type, x: Math.round(cx-40), y: Math.round(cy-20), w: 80, h: 40, rotation: 0, name };
  if (type==='text') el = {...el, text: 'Text', fontSize: 16, fontWeight: 'bold', color: '#1a1916', align: 'center', fontFamily: 'DM Sans, sans-serif', allCaps: false};
  else if (type==='rect' || type==='ellipse') el = {...el, fill: '#3b82f6', stroke: 'none', strokeW: 1, rx: 4};
  else if (type==='line') el = {...el, stroke: '#000000', strokeW: 2, w: 80, h: 4};
  else if (type==='qr') el = {...el, qrData: '', mappings: { firstName: '', lastName: '', org: '', title: '', tel: '', email: '' }, w: 50, h: 50};
  else if (type==='image') el = {...el, src: '', w: 50, h: 50};
  state.elements.push(el); state.selectedId = el.id;
  if(type==='text') updateProp('fontSize', el.fontSize);
  updatePage(); renderLayers(); renderProps();
}

function deleteSelected() { if (!state.selectedId) return; state.elements = state.elements.filter(e => e.id !== state.selectedId); state.selectedId = null; redraw(); renderLayers(); renderProps(); updateStatus(); saveToLocal(); }

function getVCardData(record, mappings) {
  if (!record || !mappings) return '';
  const firstName = record[mappings.firstName] || '',
        lastName = record[mappings.lastName] || '',
        org = record[mappings.org] || '',
        title = record[mappings.title] || '',
        tel = record[mappings.tel] || '',
        email = record[mappings.email] || '';
  const fn = [firstName, lastName].filter(Boolean).join(' ');
  if (!fn && !org && !title && !tel && !email) return '';

  // Commas, semicolons and line breaks separate values in a vCard ("Smith; Sons, Ltd")
  const v = s => String(s).replace(/[\\,;]/g, '\\$&').replace(/\r?\n/g, '\\n');
  let lines = ['BEGIN:VCARD', 'VERSION:3.0'];
  if (fn) lines.push(`FN:${v(fn)}`);
  if (lastName || firstName) lines.push(`N:${v(lastName)};${v(firstName)};;;`);
  if (org) lines.push(`ORG:${v(org)}`);
  if (title) lines.push(`TITLE:${v(title)}`);
  
  if (tel) {
    let t = tel.trim();
    // Converting UK 07... numbers to +44... format.
    // This is the most reliable way to stop Android from misinterpreting the number
    // as a US number and adding hyphens, while keeping the QR code generation stable.
    if (/^0\d{10}$/.test(t)) {
      t = '+44' + t.slice(1);
    }
    lines.push(`TEL;TYPE=CELL,VOICE;VALUE=text:${t}`);
  }
  
  if (email) lines.push(`EMAIL;TYPE=INTERNET,WORK:${email}`);
  lines.push('END:VCARD');
  return lines.join('\n');
}

function drawElement(el, ctx, record) {
  ctx.save();
  try {
  const cx = el.x + el.w / 2, cy = el.y + el.h / 2;
  ctx.translate(cx, cy); ctx.rotate((el.rotation || 0) * Math.PI / 180); ctx.translate(-cx, -cy);
  if (el.type === 'rect') {
    ctx.beginPath(); 
    if(el.rx) {
        const x=el.x, y=el.y, w=el.w, h=el.h, r=el.rx;
        ctx.moveTo(x+r, y); ctx.lineTo(x+w-r, y); ctx.quadraticCurveTo(x+w, y, x+w, y+r);
        ctx.lineTo(x+w, y+h-r); ctx.quadraticCurveTo(x+w, y+h, x+w-r, y+h);
        ctx.lineTo(x+r, y+h); ctx.quadraticCurveTo(x, y+h, x, y+h-r);
        ctx.lineTo(x, y+r); ctx.quadraticCurveTo(x, y, x+r, y);
    } else { ctx.rect(el.x, el.y, el.w, el.h); }
    if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
    if (el.stroke && el.stroke !== 'none') { ctx.strokeStyle = el.stroke; ctx.lineWidth = el.strokeW || 1; ctx.stroke(); }
  } else if (el.type === 'ellipse') {
    ctx.beginPath(); ctx.ellipse(el.x+el.w/2, el.y+el.h/2, el.w/2, el.h/2, 0, 0, Math.PI*2);
    if (el.fill && el.fill !== 'none') { ctx.fillStyle = el.fill; ctx.fill(); }
    if (el.stroke && el.stroke !== 'none') { ctx.strokeStyle = el.stroke; ctx.lineWidth = el.strokeW || 1; ctx.stroke(); }
  } else if (el.type === 'line') {
    ctx.beginPath(); ctx.moveTo(el.x, el.y + el.h/2); ctx.lineTo(el.x + el.w, el.y + el.h/2);
    ctx.strokeStyle = el.stroke || '#000000'; ctx.lineWidth = el.strokeW || 1; ctx.stroke();
  } else if (el.type === 'text') {
    let t = fillVars(el.text, record);
    if (el.allCaps) t = t.toUpperCase();
    const fs = fittedFontSize(el, t, ctx);
    ctx.fillStyle = el.color || '#000000'; ctx.font = textFont(el, fs);
    ctx.textAlign = el.align || 'left'; ctx.textBaseline = 'top';
    const tx = el.align==='center'?el.x+el.w/2:(el.align==='right'?el.x+el.w:el.x);
    const lines = el.fit ? [t] : wrapTextToLines(t, el.w, s => ctx.measureText(s).width);
    lines.forEach((line, i) => {
        const ly = el.y + i * (fs * 1.2); ctx.fillText(line, tx, ly);
        if(el.underline) { 
            const m = ctx.measureText(line); let ux = tx; if(el.align==='center') ux = tx-m.width/2; else if(el.align==='right') ux = tx-m.width;
            ctx.beginPath(); ctx.moveTo(ux, ly+fs*1.1); ctx.lineTo(ux+m.width, ly+fs*1.1); ctx.strokeStyle = el.color; ctx.lineWidth = Math.max(1, fs/15); ctx.stroke();
        }
    });
  } else if (el.type === 'qr') {
    let fData = el.qrData || '';
    if (el.mappings && record) {
      fData = getVCardData(record, el.mappings);
    } else if (fData.includes('{{') && record) { fData = fillVars(fData, record); }
    if (!fData || !drawQR(ctx, fData, el.x, el.y, el.w, el.h)) { ctx.strokeStyle = '#ccc'; ctx.setLineDash([2, 2]); ctx.strokeRect(el.x, el.y, el.w, el.h); ctx.setLineDash([]); }
  } else if (el.type === 'image') {
    if (el.src) {
      const img = imageCache[el.src];
      // Images from servers without CORS can be shown in the editor but would block printing
      if (img && !(img._tainted && ctx.canvas !== canvas)) ctx.drawImage(img, el.x, el.y, el.w, el.h); else if (!img) loadImageToCache(el.src);
    }
    else { ctx.strokeStyle='#ccc'; ctx.setLineDash([2, 2]); ctx.strokeRect(el.x, el.y, el.w, el.h); ctx.setLineDash([]); }
  }
  } catch(e) { console.warn('drawElement error:', e); }
  ctx.restore();
}

function redraw() {
  const rec = state.csvData[state.currentRecord];
  ctx.fillStyle = state.badgeBg; ctx.fillRect(0,0,canvas.width,canvas.height);
  state.elements.forEach(el => drawElement(el, ctx, rec));
  if (state.selectedId) {
    const el = state.elements.find(e => e.id === state.selectedId);
    if (el) { 
      ctx.save(); 
      const cx = el.x + el.w / 2, cy = el.y + el.h / 2;
      ctx.translate(cx, cy); ctx.rotate((el.rotation || 0) * Math.PI / 180); ctx.translate(-cx, -cy);
      ctx.strokeStyle = '#2a5c8a'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]); ctx.strokeRect(el.x-2, el.y-2, el.w+4, el.h+4); ctx.restore(); 
    }
  }
}

// ─── QR CODES ───────────────────────────────────────────────────
qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8']; // names aren't only ASCII

function getQR(data) {
  if (!qrCache.has(data)) {
    if (qrCache.size > 2000) qrCache.clear();
    let qr = null;
    try { qr = qrcode(0, 'M'); qr.addData(data); qr.make(); } catch (e) { qr = null; } // more than a QR code can hold
    qrCache.set(data, qr);
  }
  return qrCache.get(data);
}

// Drawn as shapes, so it's sharp at any size. Returns false if the text doesn't fit in a QR code.
function drawQR(ctx, data, x, y, w, h = w) {
  const qr = getQR(data);
  if (!qr) return false;
  const n = qr.getModuleCount(), mw = w / n, mh = h / n;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#000000'; ctx.beginPath();
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let run = 0;
      while (c + run < n && qr.isDark(r, c + run)) run++;
      if (run) { ctx.rect(x + c * mw, y + r * mh, run * mw, mh); c += run; }
    }
  }
  ctx.fill();
  return true;
}

function qrCanvas(data, size, margin = 0) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const cx = c.getContext('2d');
  cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, size, size);
  drawQR(cx, data, margin, margin, size - 2 * margin);
  return c;
}

const imageLoading = {};
function loadImageToCache(src) {
  if (!src || imageCache[src]) return Promise.resolve();
  if (imageLoading[src]) return imageLoading[src];
  return imageLoading[src] = new Promise(resolve => {
    const done = img => { imageCache[src] = img; delete imageLoading[src]; redraw(); resolve(); };
    const img = new Image();
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.onload = () => done(img);
    img.onerror = () => {
      if (src.startsWith('data:')) { delete imageLoading[src]; return resolve(); }
      const plain = new Image(); plain._tainted = true;
      plain.onload = () => done(plain);
      plain.onerror = () => { delete imageLoading[src]; resolve(); };
      plain.src = src;
    };
    img.src = src;
  });
}
// Phone photos are far larger than a badge can show, and the image is stored inside the
// design, so bring them down to what 300 DPI printing can use.
async function shrinkImage(src, max = 1600) {
  if (!/^data:image\/(png|jpeg|webp)/.test(src)) return src;
  const img = new Image();
  img.src = src;
  try { await img.decode(); } catch { return src; }
  const scale = max / Math.max(img.naturalWidth, img.naturalHeight);
  if (scale >= 1) return src;
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return src.startsWith('data:image/jpeg') ? c.toDataURL('image/jpeg', 0.92) : c.toDataURL('image/png');
}
function handleImageUpload(e) {
  const file = e.target.files[0]; if(!file) return;
  const reader = new FileReader();
  reader.onload = async ev => { updateProp('src', await shrinkImage(ev.target.result)); renderProps(); };
  reader.readAsDataURL(file);
}

function renderLayers() {
  const l = document.getElementById('layers-list');
  if(!state.elements.length) { l.innerHTML = '<div style="font-size:12px;opacity:0.5;padding:4px">No layers</div>'; return; }
  l.innerHTML = [...state.elements].reverse().map(el => `<div class="layer-item ${el.id===state.selectedId?'selected':''}" onclick="selectLayer(${el.id})"><div class="layer-dot" style="background:${esc(el.fill||el.color||el.stroke||'#888')}"></div><span class="layer-name">${esc(el.name)}</span><button class="layer-del" onclick="delLayer(event, ${el.id})">✕</button></div>`).join('');
}
function selectLayer(id) { state.selectedId=id; redraw(); renderProps(); renderLayers(); updateStatus(); }
function delLayer(e, id) { e.stopPropagation(); state.elements = state.elements.filter(el => el.id !== id); if (state.selectedId === id) state.selectedId = null; redraw(); renderLayers(); renderProps(); updateStatus(); saveToLocal(); }

function renderProps() {
  const el = state.elements.find(e => e.id === state.selectedId);
  const p = document.getElementById('props-panel'), zs = document.getElementById('zorder-section'), vs = document.getElementById('vars-section');
  if (!el) { document.getElementById('props-empty').style.display='flex'; p.style.display='none'; zs.style.display='none'; vs.style.display='none'; return; }
  document.getElementById('props-empty').style.display='none'; p.style.display='block'; zs.style.display='block'; vs.style.display = state.csvHeaders.length ? 'block' : 'none';
  if(state.csvHeaders.length) { document.getElementById('vars-list').innerHTML = state.csvHeaders.map(h => `<span style="background:var(--accent-light);color:var(--accent);font-size:10px;padding:2px 4px;border-radius:3px;cursor:pointer" data-var="${esc(h)}" onclick="insertVar('{{' + this.dataset.var + '}}')">{{${esc(h)}}}</span>`).join(''); }
  let h = `<div class="prop-row"><label>Name</label><input type="text" value="${esc(el.name)}" oninput="updateProp('name',this.value)"></div>` +
          `<div class="prop-row"><label>X / Y</label><div style="display:flex;gap:4px;flex:1;min-width:0"><input type="number" value="${el.x}" oninput="updateProp('x',+this.value)"><input type="number" value="${el.y}" oninput="updateProp('y',+this.value)"></div></div>` +
          `<div class="prop-row"><label>W / H</label><div style="display:flex;gap:4px;flex:1;min-width:0"><input type="number" value="${el.w}" oninput="updateProp('w',+this.value)">${el.type==='line'?'':`<input type="number" value="${el.h}" oninput="updateProp('h',+this.value)">`}</div></div>` +
          `<div class="prop-row"><label>Rotation</label><input type="number" value="${el.rotation||0}" oninput="updateProp('rotation',+this.value)"></div>`;
  if(el.type==='text') {
    h += `<div class="prop-row"><label>Text</label><textarea oninput="updateProp('text',this.value)">${esc(el.text)}</textarea></div>`;
    h += `<div class="prop-row"><label>Font</label><select onchange="updateProp('fontFamily',this.value)"><option value="DM Sans, sans-serif" ${el.fontFamily.includes('DM Sans')?'selected':''}>DM Sans</option><option value="DM Mono, monospace" ${el.fontFamily.includes('DM Mono')?'selected':''}>DM Mono</option><option value="Arial, sans-serif" ${el.fontFamily==='Arial, sans-serif'?'selected':''}>Arial</option></select></div>`;
    h += `<div class="prop-row"><label>Size</label><input type="number" value="${el.fontSize}" oninput="updateProp('fontSize',+this.value)"></div>`;
    h += `<div class="prop-row"><label>Color</label><input type="color" value="${esc(el.color||'#000000')}" onchange="updateProp('color',this.value)"></div>`;
    h += `<div class="prop-row"><label>Style</label><div style="display:flex;gap:4px;flex:1"><button class="btn ${el.fontWeight==='bold'?'active':''}" onclick="updateProp('fontWeight', state.elements.find(e=>e.id===state.selectedId).fontWeight==='bold'?'normal':'bold')" style="flex:1;padding:4px">B</button><button class="btn ${el.fontStyle==='italic'?'active':''}" onclick="updateProp('fontStyle', state.elements.find(e=>e.id===state.selectedId).fontStyle==='italic'?'normal':'italic')" style="flex:1;padding:4px">I</button><button class="btn ${el.underline?'active':''}" onclick="updateProp('underline', !state.elements.find(e=>e.id===state.selectedId).underline)" style="flex:1;padding:4px">U</button><button class="btn ${el.allCaps?'active':''}" onclick="updateProp('allCaps', !state.elements.find(e=>e.id===state.selectedId).allCaps)" style="flex:1;padding:4px" title="All Caps">AA</button><button class="btn ${el.fit?'active':''}" onclick="updateProp('fit', !state.elements.find(e=>e.id===state.selectedId).fit)" style="flex:1;padding:4px" title="Shrink to fit on one line (good for long names)">Fit</button></div></div>`;
  }
  if(el.type === 'qr') {
    h += `<div style="margin-top:10px; padding-top:10px; border-top:1px solid var(--border)"><div class="panel-section-title" style="margin-bottom:8px">vCard Mappings</div>`;
    const flds = [{k:'firstName',l:'First Name'},{k:'lastName',l:'Last Name'},{k:'org',l:'Company'},{k:'title',l:'Job Title'},{k:'tel',l:'Phone'},{k:'email',l:'Email'}];
    flds.forEach(f => { h += `<div class="prop-row"><label>${f.l}</label><select onchange="updateQRMapping('${f.k}', this.value)"><option value="">-- None --</option>${state.csvHeaders.map(head => `<option value="${esc(head)}" ${el.mappings?.[f.k] === head ? 'selected' : ''}>${esc(head)}</option>`).join('')}</select></div>`; });
    h += `</div>`;
  }
  if(['rect','ellipse','line'].includes(el.type)) {
     if(el.type !== 'line') h += `<div class="prop-row"><label>Fill</label><input type="color" value="${el.fill && el.fill!=='none' ? esc(el.fill) : '#ffffff'}" onchange="updateProp('fill',this.value)"></div>`;
     h += `<div class="prop-row"><label>Stroke</label><div style="display:flex;gap:4px;flex:1"><input type="color" value="${el.stroke && el.stroke!=='none' ? esc(el.stroke) : '#000000'}" onchange="updateProp('stroke',this.value)"><button class="btn ${el.stroke==='none'?'active':''}" onclick="updateProp('stroke', 'none')" style="padding:4px">None</button></div></div>`;
     h += `<div class="prop-row"><label>Stroke W</label><input type="number" value="${el.strokeW||1}" oninput="updateProp('strokeW',+this.value)"></div>`;
  }
  if(el.type === 'image') {
    h += `<div class="prop-row"><label>Source URL</label><input type="text" value="${el.src && el.src.startsWith('data:') ? '(uploaded image)' : esc(el.src||'')}" oninput="updateProp('src',this.value)" placeholder="https://..."></div>`;
    h += `<div class="prop-row"><label></label><button class="btn" onclick="document.getElementById('img-upload').click()" style="width:100%">Upload Local File</button><input type="file" id="img-upload" style="display:none" onchange="handleImageUpload(event)" accept="image/*"></div>`;
  }
  p.innerHTML = h;
}
function updateProp(k, v) { 
  const el = state.elements.find(e => e.id === state.selectedId); 
  if(el){ 
    el[k]=v; 
    if(k==='src') loadImageToCache(v);
    if(el.type==='text' && !el.fit && (k==='fontSize' || k==='text' || k==='fontFamily' || k==='fontWeight' || k==='allCaps')) {
       ctx.font = `${el.fontStyle||''} ${el.fontWeight||'normal'} ${el.fontSize}px ${el.fontFamily||'sans-serif'}`;
       let text = (el.text || 'Text').replace(/\{\{(.+?)\}\}/g, 'W');
       if (el.allCaps) text = text.toUpperCase();
       const m = ctx.measureText(text);
       el.w = Math.ceil(m.width) + 10;
       el.h = Math.ceil(el.fontSize * 1.2);
    }
    redraw(); saveToLocal(); updateStatus(); 
    if(['name','stroke','fit','fontWeight','fontStyle','underline','allCaps'].includes(k)) { renderLayers(); renderProps(); } 
  } 
}
function updateQRMapping(f, v) { const el = state.elements.find(e => e.id === state.selectedId); if(el && el.type === 'qr'){ if(!el.mappings) el.mappings = {}; el.mappings[f] = v; redraw(); saveToLocal(); } }
function insertVar(v) { const el = state.elements.find(e => e.id === state.selectedId); if(el && el.type==='text'){ el.text += v; updateProp('text', el.text); redraw(); renderProps(); } }

function updateStatus() {
  document.getElementById('sb-count').textContent = state.elements.length; document.getElementById('sb-records').textContent = state.csvData.length;
  const sel = state.elements.find(e => e.id === state.selectedId); document.getElementById('sb-sel').style.display = sel ? '' : 'none'; if(sel) document.getElementById('sb-sel-name').textContent = sel.name;
}

let previewRun = 0;
const PREVIEW_SHEETS = 20; // every badge is a full canvas, so a big event would exhaust memory
async function renderPreview() {
  const run = ++previewRun;
  const grid = document.getElementById('preview-grid'), info = document.getElementById('preview-info');
  info.textContent = 'Preparing preview…';
  try {
    const groups = (await badgeGroups({ preview: true })).filter(g => g.design);
    const pages = groups.reduce((n, g) => n + sheetCount(g.design, g.records.length), 0);
    const count = groups.reduce((n, g) => n + g.records.length, 0);
    const scale = 0.6 * PX_PER_MM, sheets = [];
    for (const { design: d, records } of groups) {
      const n = Math.min(sheetCount(d, records.length), PREVIEW_SHEETS - sheets.length);
      if (n <= 0) break;
      // Images and fonts load asynchronously; wait for them so every badge draws complete
      await prepareBadgeRender(d);
      if (run !== previewRun) return; // a newer preview started while we waited
      for (let p = 0; p < n; p++) {
        const sheet = document.createElement('div');
        sheet.className = 'preview-page';
        sheet.style.width = d.pageW * scale + 'px'; sheet.style.height = d.pageH * scale + 'px';
        for (const { slot, recordIdx, side } of sheetSlots(d, p, records.length)) {
          const { x, y } = slotPosition(d, slot);
          const badge = document.createElement('div');
          badge.className = 'preview-badge';
          badge.style.cssText = `left:${x * scale}px;top:${y * scale}px;width:${d.badgeW * scale}px;height:${d.badgeH * scale}px`;
          const c = renderBadgeCanvas(d, records[recordIdx], side, 96);
          c.style.width = '100%'; c.style.height = '100%';
          badge.appendChild(c);
          if (d.duplex) {
            const label = document.createElement('div');
            label.style.cssText = 'position:absolute;bottom:2px;right:4px;font-size:9px;color:rgba(0,0,0,0.3);font-family:sans-serif;pointer-events:none';
            label.textContent = side.toUpperCase();
            badge.appendChild(label);
          }
          sheet.appendChild(badge);
        }
        sheets.push(sheet);
      }
    }
    grid.replaceChildren(...sheets);
    info.textContent = `${count} record${count === 1 ? '' : 's'} / ${pages} page${pages === 1 ? '' : 's'}` +
      (pages > sheets.length ? ` (showing the first ${sheets.length})` : '');
  } catch (e) {
    console.error(e);
    info.textContent = 'Could not prepare the preview: ' + e.message;
  }
}

function applyPreset() {
  const p = document.getElementById('page-preset').value, presets = { a4:[210,297], letter:[216,279], a5:[148,210] };
  if (presets[p]) { document.getElementById('page-w').value = presets[p][0]; document.getElementById('page-h').value = presets[p][1]; }
  updatePage();
}

function changeZoom(d) { state.zoom = Math.max(0.1, Math.min(5, state.zoom + d)); updatePage(); }
function resetZoom() { state.zoom = 1; updatePage(); }
const THEME_KEY = 'badgecraft-theme';
const THEME_ORDER = ['system', 'light', 'dark'];
function themeChoice() {
  try { return localStorage.getItem(THEME_KEY) || 'system'; } catch { return 'system'; }
}
function toggleDarkMode() {
  const next = THEME_ORDER[(THEME_ORDER.indexOf(themeChoice()) + 1) % THEME_ORDER.length];
  try { localStorage.setItem(THEME_KEY, next); } catch { /* still applies for this visit */ }
  applyTheme(next);
}
function applyTheme(choice = themeChoice()) {
  const dark = choice === 'dark' || (choice === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  document.body.removeAttribute('data-theme');
  const button = document.getElementById('theme-toggle');
  if (button) button.title = `Theme: ${choice}`;
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());
function reorder(dir) { const idx = state.elements.findIndex(e=>e.id===state.selectedId); if(idx<0) return; const el = state.elements.splice(idx,1)[0]; if(dir==='top') state.elements.push(el); else state.elements.unshift(el); redraw(); renderLayers(); saveToLocal(); }
function alignElement(dir) { const el = state.elements.find(e=>e.id===state.selectedId); if(!el) return; if(dir==='h-center') el.x = (badgeWpx-el.w)/2; else if(dir==='left') el.x=0; else if(dir==='right') el.x=badgeWpx-el.w; redraw(); renderProps(); saveToLocal(); }

function saveToLocal() {
  state.designs[state.currentSide] = [...state.elements];
  if (window.onDesignChanged) window.onDesignChanged();
  // Storage may be full (large images) or blocked. This copy is only a convenience.
  try { localStorage.setItem('badgecraft_design', currentDesignJSON()); } catch { /* carry on */ }
}

const ELEMENT_TYPES = ['text', 'rect', 'ellipse', 'line', 'qr', 'image'];
// Designs come from colleagues and from files, so check them before they reach the page
function cleanElements(list) {
  return (Array.isArray(list) ? list : []).filter(el => el && ELEMENT_TYPES.includes(el.type)).map((el, i) => {
    const c = { ...el, id: Number.isFinite(+el.id) && +el.id ? +el.id : Date.now() + i };
    for (const k of ['x', 'y', 'w', 'h', 'rotation', 'fontSize', 'strokeW', 'rx']) {
      if (c[k] !== undefined) c[k] = Number.isFinite(+c[k]) ? +c[k] : 0;
    }
    for (const k of ['fill', 'stroke', 'color']) {
      if (c[k] !== undefined && !/^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{1,30})$/i.test(c[k])) delete c[k];
    }
    if (c.type === 'text') { c.text = String(c.text ?? ''); c.fontFamily = String(c.fontFamily || 'DM Sans, sans-serif'); }
    if (c.src !== undefined) c.src = String(c.src ?? '');
    return c;
  });
}
function cleanSides(d) {
  const sides = d.designs && (d.designs.front || d.designs.back) ? d.designs : { front: d.elements, back: [] };
  return { front: cleanElements(sides.front), back: cleanElements(sides.back) };
}

function loadFromLocal() {
  let saved = null;
  try { saved = localStorage.getItem('badgecraft_design'); } catch { /* storage blocked */ }
  if (saved) {
    try {
      const d = JSON.parse(saved);
      Object.assign(state, d, { designs: cleanSides(d), currentSide: d.currentSide === 'back' ? 'back' : 'front' });
      state.elements = [...state.designs[state.currentSide]];
      updateUIFromState(); updateDuplexUI();
    } catch(e){ console.error("Load failed", e); }
  }
}
function updateUIFromState() {
  const fields = {'page-w':'pageW','page-h':'pageH','cols':'cols','rows':'rows','margin-t':'marginTop','margin-r':'marginRight','margin-b':'marginBottom','margin-l':'marginLeft','gap':'gap','badge-w':'badgeW','badge-h':'badgeH','badge-bg':'badgeBg','snap-grid':'snap','size-mode':'sizeMode','duplex-mode':'duplex','duplex-layout':'duplexLayout'};
  for(let id in fields) { const el=document.getElementById(id); if(el) { if(el.type==='checkbox') el.checked=state[fields[id]]; else el.value=state[fields[id]]; } }
  // Reset page preset to custom since we can't reverse-lookup presets
  const presetEl = document.getElementById('page-preset'); if (presetEl) presetEl.value = 'custom';
}

function exportDesign() { 
  state.designs[state.currentSide] = [...state.elements];
  const d = { version:1, designs: state.designs, badgeW: state.badgeW, badgeH: state.badgeH, badgeBg: state.badgeBg, sizeMode: state.sizeMode, duplex: state.duplex };
  downloadJSON(d, 'design.json'); 
}
function exportLayout() {
  const l = { version:1, pageW: state.pageW, pageH: state.pageH, cols: state.cols, rows: state.rows, marginTop: state.marginTop, marginRight: state.marginRight, marginBottom: state.marginBottom, marginLeft: state.marginLeft, gap: state.gap, duplexLayout: state.duplexLayout };
  downloadJSON(l, 'layout.json');
}
function exportFull() { 
  state.designs[state.currentSide] = [...state.elements];
  // Build a clean export object with exact values to avoid floating-point drift
  // (a design only: the attendees' details must never end up in this file)
  const exportState = {
    ...JSON.parse(currentDesignJSON()),
    marginTop: +document.getElementById('margin-t').value,
    marginRight: +document.getElementById('margin-r').value,
    marginBottom: +document.getElementById('margin-b').value,
    marginLeft: +document.getElementById('margin-l').value,
    pageW: +document.getElementById('page-w').value,
    pageH: +document.getElementById('page-h').value,
    cols: +document.getElementById('cols').value,
    rows: +document.getElementById('rows').value,
    gap: +document.getElementById('gap').value,
  };
  downloadJSON(exportState, 'full-project.json'); 
}
function downloadJSON(obj, name) {
  const d = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(obj, null, 2));
  const a = document.createElement('a'); a.setAttribute("href", d); a.setAttribute("download", name); a.click();
}

function importDesign(e, type) {
  const file = e.target.files[0]; if (!file) return;
  const reader = new FileReader();
  e.target.value = ''; // so choosing the same file again works
  reader.onload = (ev) => {
    try {
      const d = JSON.parse(ev.target.result);
      if (!d || typeof d !== 'object') throw new Error('not a design');
      if (type === 'design') {
        if (!d.designs && !d.elements) throw new Error('no design in this file');
        state.designs = cleanSides(d);
        state.badgeW = d.badgeW || 86; state.badgeH = d.badgeH || 54; state.badgeBg = d.badgeBg || '#ffffff'; state.sizeMode = d.sizeMode || 'auto';
        state.duplex = !!d.duplex; state.elements = [...(state.designs[state.currentSide] || [])];
      } else if (type === 'layout') {
        state.pageW = d.pageW || 210; state.pageH = d.pageH || 297; state.cols = d.cols || 2; state.rows = d.rows || 4;
        state.marginTop = d.marginTop ?? 10; state.marginRight = d.marginRight ?? 10; state.marginBottom = d.marginBottom ?? 10; state.marginLeft = d.marginLeft ?? 10; state.gap = d.gap ?? 5;
        state.duplexLayout = d.duplexLayout === 'vertical' ? 'vertical' : 'horizontal';
      } else {
        // Full import — preserve all state fields exactly as exported
        const csvData = state.csvData, csvHeaders = state.csvHeaders; // keep live CSV
        Object.assign(state, d, { designs: cleanSides(d), csvData, csvHeaders, currentRecord: 0, zoom: 1 });
        state.currentSide = d.currentSide === 'back' ? 'back' : 'front';
        state.elements = [...state.designs[state.currentSide]];
      }
      state.selectedId = null;
      updateUIFromState(); updateDuplexUI();
      // Defer updatePage so the canvas area has real dimensions in the DOM
      requestAnimationFrame(() => { updatePage(); renderLayers(); redraw(); renderProps(); });
    } catch(err) { showAlert('Import failed', 'That file is not a valid BadgeCraft JSON file.'); }
  };
  reader.readAsText(file);
}

// ─── SHARED HELPERS ─────────────────────────────────────────────
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showToast(message, type = '', action = null) {
  let wrap = document.getElementById('toast-wrap');
  if (!wrap) { wrap = document.createElement('div'); wrap.id = 'toast-wrap'; document.body.appendChild(wrap); }
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  const text = document.createElement('span');
  text.textContent = message;
  t.appendChild(text);
  const dismiss = () => { t.classList.add('out'); setTimeout(() => t.remove(), 300); };
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { dismiss(); action.onClick(); };
    t.appendChild(b);
  }
  wrap.appendChild(t);
  // Busy desks fire lots of these — keep only the latest few on screen
  [...wrap.children].slice(0, -3).forEach(old => old.remove());
  setTimeout(dismiss, action ? 12000 : (type === 'error' ? 6000 : 3200));
}

// Best display name for a record from any source (Eventbrite, CSV, walk-in form)
function recordName(r) {
  if (!r) return '';
  return String(r.name || [r.first_name, r.last_name].filter(Boolean).join(' ') || r.full_name || r.Name || '').trim();
}

// ─── RECORD NAVIGATION (design preview) ─────────────────────────
function updateRecordNav() {
  const nav = document.getElementById('record-nav');
  if (!nav) return;
  const n = state.csvData.length;
  nav.style.display = n ? 'flex' : 'none';
  if (state.currentRecord >= n) state.currentRecord = 0;
  document.getElementById('record-label').textContent = n ? `${state.currentRecord + 1} / ${n}` : '–';
  const who = document.getElementById('record-name');
  if (who) who.textContent = n ? recordName(state.csvData[state.currentRecord]) : '';
}
function prevRecord() { const n = state.csvData.length; if (!n) return; state.currentRecord = (state.currentRecord - 1 + n) % n; updateRecordNav(); redraw(); }
function nextRecord() { const n = state.csvData.length; if (!n) return; state.currentRecord = (state.currentRecord + 1) % n; updateRecordNav(); redraw(); }

// ─── HIGH-RESOLUTION BADGE RENDERING (reception printing) ───────
// A design here is the parsed JSON saved by the designer (the `state` shape).
function normalizeDesign(d) {
  d = d || {};
  const sides = cleanSides(d);
  const num = (v, def) => (v === undefined || v === null || v === '' || isNaN(+v)) ? def : +v;
  return {
    badgeW: num(d.badgeW, 86), badgeH: num(d.badgeH, 54), badgeBg: d.badgeBg || '#ffffff',
    duplex: !!d.duplex, duplexLayout: d.duplexLayout === 'vertical' ? 'vertical' : 'horizontal', front: sides.front, back: sides.back,
    pageW: num(d.pageW, 210), pageH: num(d.pageH, 297), cols: Math.max(1, Math.floor(num(d.cols, 2))), rows: Math.max(1, Math.floor(num(d.rows, 4))),
    marginTop: num(d.marginTop, 10), marginLeft: num(d.marginLeft, 10), gap: num(d.gap, 5),
  };
}

function currentDesignJSON() {
  state.designs[state.currentSide] = [...state.elements];
  return JSON.stringify({ ...state, csvData: [], csvHeaders: [], selectedId: null, currentRecord: 0 });
}

function preloadImages(elements) {
  return Promise.all(elements.filter(el => el.type === 'image' && el.src).map(el => loadImageToCache(el.src)));
}

async function prepareBadgeRender(design) {
  const els = [...design.front, ...(design.duplex ? design.back : [])];
  await Promise.all([preloadImages(els), document.fonts ? document.fonts.ready : null]);
}

function renderBadgeCanvas(design, record, side = 'front', dpi = 300) {
  const scale = dpi / 96;
  const w = Math.round(design.badgeW * PX_PER_MM), h = Math.round(design.badgeH * PX_PER_MM);
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const cx = c.getContext('2d');
  // Before scaling, so rounding can't leave a half-filled line of pixels along the edge
  cx.fillStyle = design.badgeBg; cx.fillRect(0, 0, c.width, c.height);
  cx.scale(scale, scale);
  (side === 'back' ? design.back : design.front).forEach(el => drawElement(el, cx, record));
  return c;
}

// ─── EXPORT PANEL (bulk PDF) ────────────────────────────────────
let printMode = 'combined', exportCancelled = false;

function setPrintMode(mode) {
  printMode = mode;
  ['combined', 'page', 'individual'].forEach(m => document.getElementById('mode-btn-' + m).classList.toggle('active', m === mode));
  document.getElementById('zip-row').style.display = mode === 'combined' ? 'none' : 'flex';
  updatePrintSummary();
}

function refreshPrintTab() { updatePrintSummary(); }

function getExportRange() {
  const total = state.csvData.length || 1;
  const from = Math.max(1, parseInt(document.getElementById('range-from').value) || 1);
  const to = Math.min(total, parseInt(document.getElementById('range-to').value) || total);
  return { from: from - 1, to: Math.max(from, to) - 1 };
}

let summaryRun = 0;
async function updatePrintSummary() {
  const run = ++summaryRun;
  const { from, to } = getExportRange();
  let groups = [];
  try { groups = state.csvData.length ? await badgeGroups({ from, to }) : []; } catch (e) { console.error(e); }
  if (run !== summaryRun) return;
  const ready = groups.length && groups.every(g => g.design);
  if (!ready) groups = groups.filter(g => g.design);
  const useZip = document.getElementById('zip-download').checked;
  const count = groups.reduce((n, g) => n + g.records.length, 0);
  const pages = groups.reduce((n, g) => n + sheetCount(g.design, g.records.length), 0);
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const each = f => [...new Set(groups.map(f))].join(' / ') || '–';
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  set('ps-design', each(g => g.name));
  set('ps-records', `${count} of ${state.csvData.length}`);
  set('ps-mode', printMode === 'combined' ? 'Combined PDF' : (printMode === 'page' ? 'One PDF per page' : 'One PDF per attendee'));
  set('ps-bpp', each(g => badgesPerSheet(g.design) + (g.design.duplex ? ' (double-sided)' : '')));
  set('ps-page', each(g => `${g.design.pageW}×${g.design.pageH} mm`));
  const files = printMode === 'combined' ? `1 PDF (${plural(pages, 'page')})` : `${useZip ? '1 ZIP of ' : ''}${plural(printMode === 'page' ? pages : count, 'PDF')}`;
  set('ps-files', files);
  set('filename-extension-label', printMode !== 'combined' && useZip ? '.zip' : '.pdf');
  if (exporting) return;
  const btn = document.getElementById('export-btn');
  btn.textContent = ready ? `Export ${files}` : (state.csvData.length ? 'No badge design yet' : 'No attendees to export');
  btn.disabled = !ready;
}

function safeFilename(s) { return s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').trim(); }

function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

let exporting = false;
async function startPrintExport() {
  if (exporting) return;
  if (!state.csvData.length) { showAlert('Nothing to export', 'This event has no attendees yet.'); return; }
  const { from, to } = getExportRange();
  const mode = printMode;
  const useZip = mode !== 'combined' && document.getElementById('zip-download').checked;
  const typedName = safeFilename(document.getElementById('combined-filename-input').value);
  const wrap = document.getElementById('batch-progress-wrap'), cancelBtn = document.getElementById('cancel-btn'), exportBtn = document.getElementById('export-btn');
  const progress = (done, total, label) => {
    document.getElementById('batch-progress-fill').style.width = Math.round(done / total * 100) + '%';
    document.getElementById('batch-progress-label').textContent = label;
  };
  exporting = true; exportCancelled = false;
  wrap.style.display = 'block'; cancelBtn.style.display = ''; exportBtn.disabled = true;
  progress(0, 1, 'Preparing…');
  try {
    const groups = await badgeGroups({ from, to });
    if (groups.some(g => !g.design)) throw new Error('Create a badge design for this event first.');
    const zip = useZip ? new JSZip() : null;
    const usedNames = new Set();
    let pdf = null, pageNo = 0, done = 0;
    const total = groups.reduce((n, g) => n + g.records.length * (g.design.duplex ? 2 : 1), 0);

    const addPage = d => {
      const size = [d.pageW, d.pageH], orientation = d.pageH >= d.pageW ? 'portrait' : 'landscape';
      if (pdf) pdf.addPage(size, orientation);
      else pdf = new window.jspdf.jsPDF({ unit: 'mm', format: size, orientation });
    };
    const finish = name => {
      // Two people can share a name; neither file may replace the other
      let file = name;
      for (let n = 2; usedNames.has(file.toLowerCase()); n++) file = `${name} (${n})`;
      usedNames.add(file.toLowerCase());
      if (zip) zip.file(file + '.pdf', pdf.output('arraybuffer')); else pdf.save(file + '.pdf');
      pdf = null;
    };
    const drawSheet = async (d, sheet, records) => {
      addPage(d);
      for (const { slot, recordIdx, side } of sheetSlots(d, sheet, records.length)) {
        const { x, y } = slotPosition(d, slot);
        // The same drawing the desk prints, so fonts, rotation and accented names all match
        const jpeg = renderBadgeCanvas(d, records[recordIdx], side).toDataURL('image/jpeg', 0.95);
        pdf.addImage(jpeg, 'JPEG', x, y, d.badgeW, d.badgeH);
        progress(++done, total, `${done} / ${total}`);
        await new Promise(r => setTimeout(r, 0)); // keeps the page responsive and lets Cancel register
        if (exportCancelled) return;
      }
    };

    for (const { design: d, records } of groups) {
      await prepareBadgeRender(d);
      if (mode === 'individual') {
        for (let i = 0; i < records.length && !exportCancelled; i++) {
          for (let s = 0; s < sheetCount(d, 1) && !exportCancelled; s++) await drawSheet(d, s, [records[i]]);
          if (!exportCancelled) finish(safeFilename(recordName(records[i])) || 'badge');
        }
      } else {
        for (let s = 0; s < sheetCount(d, records.length) && !exportCancelled; s++) {
          await drawSheet(d, s, records);
          if (mode === 'page' && !exportCancelled) finish(`${typedName || 'page'}_${++pageNo}`);
        }
      }
      if (exportCancelled) return;
    }
    if (mode === 'combined') finish(typedName || 'badges');
    if (zip) {
      const blob = await zip.generateAsync({ type: 'blob' }, m => progress(m.percent, 100, `Compressing… ${m.percent.toFixed(0)}%`));
      if (!exportCancelled) saveBlob(blob, `${typedName || 'badges'}-${mode === 'page' ? 'pages' : 'individual'}.zip`);
    }
  } catch (e) {
    console.error(e);
    showAlert('Export failed', e.message);
  } finally {
    exporting = false;
    wrap.style.display = 'none'; cancelBtn.style.display = 'none'; exportBtn.disabled = false;
    updatePrintSummary();
  }
}

function cancelExport() { exportCancelled = true; }

/* ── Mobile Support ── */
const isMobile = () => window.innerWidth <= 900;

function showMobileDesignFABs() {
  document.getElementById('mobile-panel-toggle').style.display = 'flex';
}
function hideMobileDesignFABs() {
  document.getElementById('mobile-panel-toggle').style.display = 'none';
}

let activeMobilePanel = null;
function toggleMobilePanel(side) {
  const panel = side === 'left'
    ? document.querySelector('#tab-design .panel-left')
    : document.querySelector('#tab-design .panel-right');
  const fab = side === 'left' ? document.getElementById('fab-layers') : document.getElementById('fab-props');
  const otherPanel = side === 'left'
    ? document.querySelector('#tab-design .panel-right')
    : document.querySelector('#tab-design .panel-left');
  const otherFab = side === 'left' ? document.getElementById('fab-props') : document.getElementById('fab-layers');

  // If already on this panel, do nothing — cannot deselect entirely
  if (activeMobilePanel === side) return;

  // Close the other panel
  otherPanel.classList.remove('mobile-open');
  otherFab.classList.remove('active');
  // Open this panel
  panel.classList.add('mobile-open');
  fab.classList.add('active');
  activeMobilePanel = side;
  // Scroll so the panel (below the canvas) is visible
  setTimeout(() => panel.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
}

function closeMobilePanels() {
  document.querySelector('#tab-design .panel-left')?.classList.remove('mobile-open');
  document.querySelector('#tab-design .panel-right')?.classList.remove('mobile-open');
  document.getElementById('fab-layers')?.classList.remove('active');
  document.getElementById('fab-props')?.classList.remove('active');
  activeMobilePanel = null;
}

// Touch support for canvas: convert touches to mouse events for drag
function touchToMouse(e, type) {
  if (e.touches.length !== 1) return;
  e.preventDefault();
  const touch = e.touches[0] || e.changedTouches[0];
  const mouseEvent = new MouseEvent(type, {
    clientX: touch.clientX, clientY: touch.clientY,
    bubbles: true, cancelable: true, view: window
  });
  e.target.dispatchEvent(mouseEvent);
}

const canvasElM = document.getElementById('badge-canvas');
canvasElM.addEventListener('touchstart', e => touchToMouse(e, 'mousedown'), { passive: false });
canvasElM.addEventListener('touchmove', e => touchToMouse(e, 'mousemove'), { passive: false });
canvasElM.addEventListener('touchend', e => {
  const touch = e.changedTouches[0];
  const mouseEvent = new MouseEvent('mouseup', { clientX: touch.clientX, clientY: touch.clientY, bubbles: true });
  window.dispatchEvent(mouseEvent);
}, { passive: false });

// On resize, show/hide FABs appropriately
window.addEventListener('resize', () => {
  if (!isMobile()) {
    hideMobileDesignFABs();
    // Ensure panels visible on desktop
    document.querySelector('#tab-design .panel-left')?.classList.remove('mobile-open');
    document.querySelector('#tab-design .panel-right')?.classList.remove('mobile-open');
    document.querySelector('#tab-design .panel-left').style.display = '';
    document.querySelector('#tab-design .panel-right').style.display = '';
    activeMobilePanel = null;
  } else {
    const activeTab = document.querySelector('.page.active');
    if (activeTab && activeTab.id === 'tab-design') {
      showMobileDesignFABs();
      // Auto-open left panel if nothing is open
      if (!activeMobilePanel) {
        const leftPanel = document.querySelector('#tab-design .panel-left');
        leftPanel.classList.add('mobile-open');
        document.getElementById('fab-layers').classList.add('active');
        activeMobilePanel = 'left';
      }
    }
  }
});

function init() { Promise.all([document.fonts.load('bold 16px "DM Sans"'), document.fonts.load('16px "DM Mono"')]).then(() => redraw()); loadFromLocal(); state.selectedId = null; applyTheme(); renderLayers(); redraw(); requestAnimationFrame(() => { updatePage(); redraw(); }); }
const canvasEl = document.getElementById('badge-canvas');
function canvasPt(e) { const r = canvasEl.getBoundingClientRect(); return { x: (e.clientX-r.left)/canvasScale, y: (e.clientY-r.top)/canvasScale }; }
function hitTest(p) { 
  for(let i=state.elements.length-1; i>=0; i--) { 
    const el = state.elements[i], pad = el.type === 'line' ? 8 : 0;
    if(p.x>=el.x && p.x<=el.x+el.w && p.y>=el.y-pad && p.y<=el.y+el.h+pad) return el; 
  } 
  return null; 
}
canvasEl.addEventListener('mousedown', e => { const p = canvasPt(e), hit = hitTest(p); state.selectedId = hit ? hit.id : null; if(hit) { isDragging = true; dragOffX = p.x - hit.x; dragOffY = p.y - hit.y; } redraw(); renderLayers(); renderProps(); });
canvasEl.addEventListener('mousemove', e => { if(!isDragging) return; const p = canvasPt(e), el = state.elements.find(el=>el.id===state.selectedId); if(el) { el.x = Math.round(p.x - dragOffX); el.y = Math.round(p.y - dragOffY); if(state.snap) { el.x = Math.round(el.x/5)*5; el.y = Math.round(el.y/5)*5; } redraw(); renderProps(); } });
window.addEventListener('mouseup', () => { if(isDragging) saveToLocal(); isDragging=false; });
let wheelAccum = 0;
canvasEl.addEventListener('wheel', e => { e.preventDefault(); wheelAccum += e.deltaY; const step = 100; if (Math.abs(wheelAccum) >= step) { changeZoom(wheelAccum > 0 ? -0.1 : 0.1); wheelAccum = 0; } }, { passive: false });
window.addEventListener('resize', updatePage);
init();
