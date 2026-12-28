/* EYA-28 · Exportaciones autónomas 100 % en navegador (PDF, Word .docx, Excel .xlsx, CSV y .sps)
 * Carga diferida (lazy-load) de librerías pesadas desde ./vendor/ solo al pulsar exportar,
 * para no penalizar la carga inicial en móvil ni depender de CDNs ni de servidores externos.
 *
 * Estándar editorial coherente con styles.css:
 * - Paleta: tinta #1A2332, cobre #B4702A, papel cálido #FAF7F1, línea #E5DCCB
 * - Tipografía Unicode completa (DejaVu Sans/Serif en PDF; Segoe UI / DejaVu Sans en DOCX/XLSX)
 * - PDF (pdfmake 0.2.18): headerRows: 1, dontBreakRows: true, keepWithNext en títulos, pie con página X de Y, landscape en tablas anchas
 * - DOCX (docx 9.5.1): cantSplit, tableHeader, keepNext antes de tablas, bordes uniformes, gráficos PNG 2x, landscape en tablas anchas
 * - XLSX (ExcelJS 4.4.0): anchos/altos ajustados sin ###, encabezados fijos (ySplit), printArea y fitToPage
 * - Android WebView / Chrome móvil: validación previa de blob.size y firma mágica, revokeObjectURL a 60 s y enlace directo visible 60 s
 */
'use strict';

(function (global) {
  const PALETTE = {
    ink: '#1A2332',
    inkSoft: '#2E3A4F',
    copper: '#B4702A',
    copperDeep: '#8F5620',
    copperWash: '#F7EEDF',
    paper: '#FAF7F1',
    rowAlt: '#FCFAF5',
    line: '#D8CFC0',
    lineStrong: '#B9AE99',
    muted: '#5F6672',
    white: '#FFFFFF',
    ok: '#1A7A4C',
    bad: '#B3261E'
  };

  const BLOB_REVOKE_MS = 60000;
  const A4_PORTRAIT_TWIPS = { width: 11906, height: 16838 };
  const A4_MARGIN_TWIPS = { top: 960, right: 900, bottom: 960, left: 900, header: 450, footer: 450 };
  const A4_PORTRAIT_CONTENT_DXA = A4_PORTRAIT_TWIPS.width - A4_MARGIN_TWIPS.left - A4_MARGIN_TWIPS.right; // 10106
  const A4_LANDSCAPE_CONTENT_DXA = A4_PORTRAIT_TWIPS.height - A4_MARGIN_TWIPS.left - A4_MARGIN_TWIPS.right; // 15038
  const A4_PORTRAIT_CONTENT_PT = 595.28 - 80; // 515.28
  const A4_LANDSCAPE_CONTENT_PT = 841.89 - 80; // 761.89

  const hexNoHash = h => String(h || '').replace(/^#/, '').toUpperCase();
  const _scriptPromises = {};

  function loadScriptOnce(src) {
    if (_scriptPromises[src]) return _scriptPromises[src];
    _scriptPromises[src] = new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing && existing.dataset.loaded === '1') { resolve(); return; }
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => { s.dataset.loaded = '1'; resolve(); };
      s.onerror = () => {
        delete _scriptPromises[src];
        reject(new Error('No se pudo cargar la librería local: ' + src));
      };
      document.head.appendChild(s);
    });
    return _scriptPromises[src];
  }

  async function ensurePdfMake() {
    if (!global.pdfMake || typeof global.pdfMake.createPdf !== 'function') {
      await loadScriptOnce('vendor/pdfmake.min.js');
    }
    if (!global.EYA_VFS_DEJAVU) {
      await loadScriptOnce('vendor/eya-vfs-dejavu.js');
    }
    if (global.pdfMake && global.EYA_VFS_DEJAVU && !global.__eyaPdfFontsReady) {
      if (typeof global.pdfMake.addVirtualFileSystem === 'function') {
        global.pdfMake.addVirtualFileSystem(global.EYA_VFS_DEJAVU);
      } else {
        global.pdfMake.vfs = global.EYA_VFS_DEJAVU;
      }
      const fonts = {
        DejaVuSans: {
          normal: 'DejaVuSans.ttf',
          bold: 'DejaVuSans-Bold.ttf',
          italics: 'DejaVuSans-Oblique.ttf',
          bolditalics: 'DejaVuSans-Bold.ttf'
        },
        DejaVuSerif: {
          normal: 'DejaVuSerif.ttf',
          bold: 'DejaVuSerif-Bold.ttf',
          italics: 'DejaVuSans-Oblique.ttf',
          bolditalics: 'DejaVuSerif-Bold.ttf'
        }
      };
      if (typeof global.pdfMake.setFonts === 'function') global.pdfMake.setFonts(fonts);
      else global.pdfMake.fonts = fonts;
      global.__eyaPdfFontsReady = true;
    }
    return global.pdfMake;
  }

  async function ensureDocxLib() {
    if (!global.docx || typeof global.docx.Document !== 'function') {
      await loadScriptOnce('vendor/docx.iife.js');
    }
    return global.docx;
  }

  async function ensureExcelJS() {
    if (!global.ExcelJS || typeof global.ExcelJS.Workbook !== 'function') {
      await loadScriptOnce('vendor/exceljs.min.js');
    }
    return global.ExcelJS;
  }

  /* ---------------- Validación binaria y descarga segura Android ---------------- */
  async function readBlobHeadBytes(blob, count) {
    if (!blob || typeof blob.slice !== 'function') return new Uint8Array(0);
    const slice = blob.slice(0, count);
    if (typeof slice.arrayBuffer === 'function') {
      const ab = await slice.arrayBuffer();
      return new Uint8Array(ab);
    }
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(new Uint8Array(fr.result || new ArrayBuffer(0)));
      fr.onerror = () => reject(new Error('No se pudo leer la cabecera del archivo generado.'));
      fr.readAsArrayBuffer(slice);
    });
  }

  async function validateBlobMagic(blob, expected, label) {
    if (!blob || !(blob.size > 0)) {
      throw new Error(`El archivo ${label} está vacío (0 bytes).`);
    }
    if (expected === 'pdf') {
      const head = await readBlobHeadBytes(blob, 5);
      const sig = [0x25, 0x50, 0x44, 0x46, 0x2D]; // %PDF-
      const ok = head.length >= 5 && sig.every((b, i) => head[i] === b);
      if (!ok) throw new Error('El blob PDF no contiene la firma mágica %PDF-.');
      return '%PDF-';
    }
    if (expected === 'zip') {
      const head = await readBlobHeadBytes(blob, 4);
      const sig = [0x50, 0x4B, 0x03, 0x04]; // PK\x03\x04
      const ok = head.length >= 4 && sig.every((b, i) => head[i] === b);
      if (!ok) throw new Error(`El blob ${label} no contiene la firma mágica PK\\x03\\x04.`);
      return 'PK\\x03\\x04';
    }
    return '';
  }

  let _fallbackHideTimer = null;

  function showDirectDownloadLink(url, filename) {
    const existing = document.getElementById('eya-direct-download');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    if (_fallbackHideTimer) { clearTimeout(_fallbackHideTimer); _fallbackHideTimer = null; }

    const wrap = document.createElement('div');
    wrap.id = 'eya-direct-download';
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-live', 'polite');
    wrap.style.cssText = [
      'margin:0.75rem auto 0',
      'padding:0.65rem 0.9rem',
      'border:1px solid #B4702A',
      'border-radius:10px',
      'background:#FAF7F1',
      'color:#1A2332',
      'font-size:0.88rem',
      'line-height:1.35',
      'text-align:center',
      'max-width:min(100%, 560px)',
      'box-shadow:0 4px 14px rgba(26,35,50,0.08)',
      'overflow-wrap:anywhere'
    ].join(';');

    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.className = 'eya-direct-download-link';
    link.textContent = `Descarga lista: tocar aquí si no inició (${filename})`;
    link.style.cssText = 'color:#8F5620;font-weight:700;text-decoration:underline;display:inline-block;';

    wrap.appendChild(link);

    const exportActions = document.querySelector('.export-actions');
    const hostCard = exportActions ? exportActions.closest('.card') : null;
    if (hostCard && hostCard.parentNode) {
      hostCard.parentNode.insertBefore(wrap, hostCard.nextSibling);
    } else {
      document.body.appendChild(wrap);
    }

    _fallbackHideTimer = setTimeout(() => {
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      _fallbackHideTimer = null;
    }, BLOB_REVOKE_MS);
    return link;
  }

  function triggerBlobDownload(blob, filename) {
    if (!blob || !(blob.size > 0)) {
      throw new Error('No se puede descargar un archivo vacío.');
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    showDirectDownloadLink(url, filename);
    setTimeout(() => {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, BLOB_REVOKE_MS);
    return url;
  }

  /* ---------------- Extracción estructurada del informe visible ---------------- */
  function cleanText(s) {
    return String(s == null ? '' : s)
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .trim();
  }

  function safeFilename(base, ext) {
    const clean = String(base || 'informe_eya28')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'informe_eya28';
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `${clean}_${stamp}.${ext}`;
  }

  function extractHeroStats() {
    const hero = document.getElementById('sample-hero');
    if (!hero) return [];
    return Array.from(hero.querySelectorAll('.stat-card')).map(card => ({
      value: cleanText(card.querySelector('.num') ? card.querySelector('.num').textContent : ''),
      label: cleanText(card.querySelector('.lbl') ? card.querySelector('.lbl').textContent : '')
    })).filter(x => x.value || x.label);
  }

  function parseHtmlTable(tbl) {
    const rows = [];
    const headerRows = tbl.querySelectorAll('thead tr');
    const bodyRows = tbl.querySelectorAll('tbody tr');
    const allTr = headerRows.length || bodyRows.length
      ? [...headerRows, ...bodyRows]
      : Array.from(tbl.querySelectorAll('tr'));
    let maxCols = 0;
    allTr.forEach((tr, ri) => {
      const cells = Array.from(tr.querySelectorAll('th,td')).map(td => ({
        text: cleanText(td.textContent),
        isHeader: td.tagName === 'TH' || (headerRows.length > 0 && ri < headerRows.length) || ri === 0,
        isRowLabel: td.classList.contains('rowlab')
      }));
      if (cells.length) {
        maxCols = Math.max(maxCols, cells.length);
        rows.push(cells);
      }
    });
    if (!rows.length || !maxCols) return null;
    const norm = rows.map(r => {
      while (r.length < maxCols) r.push({ text: '', isHeader: r[0].isHeader, isRowLabel: false });
      return r;
    });
    const isNumericCol = new Array(maxCols).fill(false);
    for (let c = 1; c < maxCols; c++) {
      let numCount = 0, total = 0;
      for (let r = 1; r < norm.length; r++) {
        const t = norm[r][c].text;
        if (!t || t === '—' || t === 'n/d') continue;
        total++;
        if (/^[−\-+]?\d+(?:[.,]\d+)?%?$/.test(t) || /^<\s*\.?\d+$/.test(t)) numCount++;
      }
      if (total > 0 && numCount / total >= 0.6) isNumericCol[c] = true;
    }
    return {
      rows: norm,
      headerCount: headerRows.length || 1,
      maxCols,
      isNumericCol
    };
  }

  function isWideTableBlock(table, titleText, sectionTitle) {
    if (!table) return false;
    const ctx = `${titleText || ''} ${sectionTitle || ''}`.toLowerCase();
    const isCrosstab = /(tabulaci[oó]n cruzada|crosstab|contingencia)/.test(ctx);
    const isVarimax = /(varimax|cargas rotadas|matriz de cargas)/.test(ctx);
    if (table.maxCols >= 9) return true;
    if ((isCrosstab || isVarimax) && table.maxCols >= 8) return true;
    return false;
  }

  function longestWordLen(str) {
    const parts = String(str || '').split(/[\s/·\-()]+/).filter(Boolean);
    let m = 0;
    for (const p of parts) {
      if (p.length > m) m = p.length;
    }
    return m;
  }

  /* Calcula pesos y anchos mínimos en pt/DXA garantizando que ningún encabezado se rompa letra por letra */
  function computeReadableColWidths(table, totalUnits, unitType) {
    const n = table.maxCols;
    const isDxa = unitType === 'dxa';
    const isCompact = n >= 8;
    // Ancho aproximado por carácter a 6.5–7.5 pt (PDF) o 14–16 half-pt (DOCX) + padding horizontal
    const charUnit = isDxa ? (isCompact ? 95 : 108) : (isCompact ? 4.3 : 5.0);
    const padUnit = isDxa ? (isCompact ? 150 : 210) : (isCompact ? 7 : 10);
    const hardFloor = isDxa ? (isCompact ? 620 : 720) : (isCompact ? 29 : 34);

    const mins = new Array(n).fill(hardFloor);
    const prefs = new Array(n).fill(hardFloor);

    for (let c = 0; c < n; c++) {
      let maxHeaderWord = 0;
      let maxHeaderLen = 0;
      let maxBodyLen = 0;
      let maxBodyWord = 0;
      for (let r = 0; r < table.rows.length; r++) {
        const txt = String(table.rows[r][c].text || '');
        if (r < table.headerCount) {
          maxHeaderLen = Math.max(maxHeaderLen, txt.length);
          maxHeaderWord = Math.max(maxHeaderWord, longestWordLen(txt));
        } else {
          maxBodyLen = Math.max(maxBodyLen, txt.length);
          maxBodyWord = Math.max(maxBodyWord, longestWordLen(txt));
        }
      }
      const isShortNumeric = c > 0 && table.isNumericCol[c] && maxBodyLen <= 8 && maxHeaderLen <= 8;
      // Mínimo para evitar que las palabras del encabezado (y números) se apilen verticalmente letra por letra
      const hdrWordNeed = Math.min(maxHeaderWord, 14) * charUnit + padUnit;
      const bodyWordNeed = c === 0 ? Math.min(maxBodyWord, 18) * charUnit + padUnit : Math.min(maxBodyWord, 10) * charUnit + padUnit;
      const minNeed = isShortNumeric
        ? Math.max(hardFloor, Math.min(Math.max(maxHeaderLen, maxBodyLen, 4) * charUnit + padUnit, isDxa ? 900 : 45))
        : Math.max(hardFloor, hdrWordNeed, c === 0 ? Math.min(bodyWordNeed, isDxa ? 2400 : 120) : hardFloor);

      mins[c] = Math.round(minNeed);

      // Preferencia balanceada para texto largo (no acapara todo en col 0)
      const capChars = c === 0 ? (isCompact ? 34 : 36) : (isShortNumeric ? 7 : 22);
      const prefChars = Math.max(
        c === 0 ? 12 : 5,
        Math.min(capChars, Math.max(maxHeaderLen, maxBodyLen))
      );
      prefs[c] = Math.max(mins[c], Math.round(prefChars * charUnit + padUnit));
    }

    // Si los mínimos suman menos que el total, repartir el sobrante según (pref - min)
    const minSum = mins.reduce((a, b) => a + b, 0);
    let widths;
    if (minSum <= totalUnits) {
      const surplus = totalUnits - minSum;
      const extraWeights = prefs.map((pf, i) => Math.max(1, pf - mins[i]));
      const extraSum = extraWeights.reduce((a, b) => a + b, 0);
      widths = mins.map((mn, i) => mn + (surplus * extraWeights[i]) / extraSum);
    } else {
      // Escalar proporcionalmente manteniendo una reserva razonable para encabezados
      widths = mins.map(mn => (mn / minSum) * totalUnits);
    }

    // Redondear y cuadrar exacto con totalUnits
    const rounded = widths.map(w => Math.floor(w));
    let diff = Math.round(totalUnits) - rounded.reduce((a, b) => a + b, 0);
    let idx = 0;
    while (diff !== 0 && rounded.length > 0) {
      const step = diff > 0 ? 1 : -1;
      const pos = idx % rounded.length;
      if (step > 0 || rounded[pos] > 20) {
        rounded[pos] += step;
        diff -= step;
      }
      idx++;
      if (idx > rounded.length * 100) break;
    }
    return rounded;
  }

  function isPosthocIntro(text) {
    return /^Variable dependiente:/i.test(String(text || '').trim());
  }

  function isPosthocHeading(text) {
    return /(HSD de Tukey|Games-Howell|Comparaciones m[uú]ltiples)/i.test(String(text || ''));
  }

  async function svgToPng(svgEl, scale) {
    scale = scale || 2;
    const vb = (svgEl.getAttribute('viewBox') || '0 0 480 300').split(/[\s,]+/).map(Number);
    const w = (vb.length === 4 && vb[2] > 0) ? vb[2] : (svgEl.clientWidth || 480);
    const h = (vb.length === 4 && vb[3] > 0) ? vb[3] : (svgEl.clientHeight || 300);
    const clone = svgEl.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    if (!clone.getAttribute('font-family')) clone.setAttribute('font-family', 'DejaVu Sans, Arial, sans-serif');
    const svgStr = new XMLSerializer().serializeToString(clone);
    const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('No se pudo rasterizar gráfico SVG'));
        im.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/png');
      const binStr = atob(dataUrl.split(',')[1]);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      return { dataUrl, bytes, width: w, height: h };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function collectReportModel(includeCharts) {
    const host = document.getElementById('p-out');
    if (!host) throw new Error('No hay contenedor de resultados para exportar.');
    const titleEl = document.getElementById('p-title');
    const title = cleanText(titleEl ? titleEl.textContent : 'Informe de resultados');
    const isUniversal = Boolean(global.DB && global.DB.isUniversal);
    const subtitle = isUniversal
      ? `Modo universal · ${global.DB.sourceName || 'Archivo importado'} (${String(global.DB.sourceType || 'csv').toUpperCase()})`
      : 'EYA-28 · Escala del Yo Algorítmico · UCLV, Facultad de Psicología';
    const generatedAt = new Date().toLocaleString('es-ES', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    });
    const hero = extractHeroStats();
    const sections = [];

    const secEls = Array.from(host.querySelectorAll(':scope > .sec'));
    for (const sec of secEls) {
      const h3 = sec.querySelector(':scope > h3');
      const blocks = [];

      const walk = async (container) => {
        for (const node of Array.from(container.children)) {
          if (node.tagName === 'H3' && container === sec) continue;
          if (node.tagName === 'H4') {
            const t = cleanText(node.textContent);
            if (t) blocks.push({ type: 'h4', text: t });
          } else if (node.tagName === 'P') {
            const t = cleanText(node.textContent);
            if (t && !/^(Calculando|Entrenando)/i.test(t)) {
              blocks.push({ type: 'p', text: t, muted: node.classList.contains('muted') });
            }
          } else if (node.classList.contains('spss-pivot')) {
            const st = node.querySelector('.spss-title');
            if (st) blocks.push({ type: 'h4', text: cleanText(st.textContent) });
            const tbl = node.querySelector('table');
            if (tbl) {
              const parsed = parseHtmlTable(tbl);
              if (parsed) blocks.push({ type: 'table', table: parsed });
            }
            const notes = node.querySelector('.spss-notes');
            if (notes) {
              const nt = cleanText(notes.textContent);
              if (nt) blocks.push({ type: 'note', text: nt });
            }
          } else if (node.tagName === 'TABLE') {
            const parsed = parseHtmlTable(node);
            if (parsed) blocks.push({ type: 'table', table: parsed });
          } else if (node.tagName === 'SVG' || node.tagName.toLowerCase() === 'svg') {
            if (includeCharts) {
              try {
                const png = await svgToPng(node, 2);
                blocks.push({ type: 'image', image: png });
              } catch (e) { /* omitir gráfico si fallara rasterización */ }
            }
          } else if (['DIV', 'SECTION'].includes(node.tagName)) {
            if (node.children.length === 0) {
              const t = cleanText(node.textContent);
              if (t && !/^(Calculando|Entrenando)/i.test(t)) blocks.push({ type: 'p', text: t, muted: node.classList.contains('muted') });
            } else {
              if (!node.querySelector('table, h4, svg, .spss-pivot, p, div')) {
                const t = cleanText(node.innerText || node.textContent);
                if (t && !/^(Calculando|Entrenando)/i.test(t)) blocks.push({ type: 'p', text: t, muted: false });
              } else {
                await walk(node);
              }
            }
          }
        }
      };

      await walk(sec);
      if (blocks.length || h3) {
        sections.push({
          title: cleanText(h3 ? h3.textContent : 'Resultados'),
          blocks
        });
      }
    }

    return { title, subtitle, generatedAt, hero, sections, isUniversal };
  }

  /* ---------------- 1. EXPORTACIÓN PDF (pdfmake + DejaVu Unicode + Landscape selectivo) ---------------- */
  async function buildPdfDocDefinition(model) {
    const content = [];
    let currentOrientation = 'portrait';

    const switchOrientation = (target, node) => {
      if (target !== currentOrientation) {
        currentOrientation = target;
        return Object.assign({}, node, { pageOrientation: target, pageBreak: 'before' });
      }
      return node;
    };

    const ensurePortrait = () => {
      if (currentOrientation !== 'portrait') {
        currentOrientation = 'portrait';
        content.push({ text: '', pageOrientation: 'portrait', pageBreak: 'before', fontSize: 1, margin: [0, 0, 0, 0] });
      }
    };

    // Portada / cabecera editorial #1A2332
    content.push({
      table: {
        widths: ['*'],
        body: [[{
          fillColor: PALETTE.ink,
          margin: [18, 18, 18, 18],
          stack: [
            { text: model.subtitle.toUpperCase(), font: 'DejaVuSans', fontSize: 7.5, bold: true, color: '#E3B983', characterSpacing: 0.8, margin: [0, 0, 0, 5] },
            { text: model.isUniversal ? 'Informe estadístico y psicométrico' : 'Informe de resultados · EYA-28', font: 'DejaVuSerif', fontSize: 19, bold: true, color: PALETTE.white, margin: [0, 0, 0, 5] },
            { text: `${model.title}  ·  Generado el ${model.generatedAt}`, font: 'DejaVuSans', fontSize: 8.5, color: '#DCE3EC' }
          ]
        }]]
      },
      layout: 'noBorders',
      margin: [0, 0, 0, 12]
    });

    if (model.hero.length) {
      content.push({
        table: {
          widths: model.hero.map(() => '*'),
          body: [model.hero.map(h => ({
            fillColor: PALETTE.paper,
            margin: [8, 9, 8, 9],
            stack: [
              { text: h.value, font: 'DejaVuSerif', fontSize: 15, bold: true, color: PALETTE.ink, alignment: 'center' },
              { text: h.label.toUpperCase(), font: 'DejaVuSans', fontSize: 6.5, color: PALETTE.muted, alignment: 'center', margin: [0, 2, 0, 0] }
            ]
          }))]
        },
        layout: {
          hLineWidth: (i, node) => (i === node.table.body.length ? 1.5 : 0.7),
          vLineWidth: () => 0.7,
          hLineColor: (i, node) => (i === node.table.body.length ? PALETTE.copper : PALETTE.lineStrong),
          vLineColor: () => PALETTE.line
        },
        margin: [0, 0, 0, 14]
      });
    }

    const makeSecHeading = (title, orient) => ({
      _role: 'sec-heading',
      stack: [
        {
          text: title,
          font: 'DejaVuSerif',
          fontSize: 12.5,
          bold: true,
          color: PALETTE.ink,
          margin: [0, 10, 0, 4],
          headlineLevel: 1
        },
        {
          canvas: [{
            type: 'line',
            x1: 0,
            y1: 0,
            x2: orient === 'landscape' ? A4_LANDSCAPE_CONTENT_PT : A4_PORTRAIT_CONTENT_PT,
            y2: 0,
            lineWidth: 1.2,
            lineColor: PALETTE.copper
          }],
          margin: [0, 0, 0, 6]
        }
      ],
      unbreakable: true
    });

    const makePdfH4 = b => ({
      _role: 'h4',
      text: b.text,
      font: 'DejaVuSans',
      fontSize: 9.5,
      bold: true,
      color: PALETTE.inkSoft,
      margin: [0, 7, 0, 3]
    });

    const makePdfPara = b => ({
      text: b.text,
      font: 'DejaVuSans',
      fontSize: b.type === 'note' ? 7.5 : (b.muted ? 8 : 8.5),
      italics: b.type === 'note',
      color: (b.muted || b.type === 'note') ? PALETTE.muted : PALETTE.ink,
      margin: [0, 1, 0, 4],
      lineHeight: 1.28
    });

    const makePdfTable = (b, orient) => {
      const t = b.table;
      const isLandscape = orient === 'landscape';
      const contentW = isLandscape ? A4_LANDSCAPE_CONTENT_PT : A4_PORTRAIT_CONTENT_PT;
      const compact = t.maxCols >= 8;
      const fs = isLandscape ? (t.maxCols >= 11 ? 6.6 : 7.0) : (compact ? 6.4 : (t.maxCols >= 6 ? 7.1 : 7.8));
      const widths = computeReadableColWidths(t, contentW, 'pt');

      const body = t.rows.map((row, ri) => row.map((cell, ci) => {
        const isHdr = ri < t.headerCount || cell.isHeader;
        return {
          text: cell.text,
          font: 'DejaVuSans',
          fontSize: fs,
          bold: isHdr || cell.isRowLabel,
          color: isHdr ? PALETTE.white : PALETTE.ink,
          fillColor: isHdr ? PALETTE.ink : (cell.isRowLabel ? PALETTE.rowAlt : (ri % 2 === 0 ? PALETTE.rowAlt : PALETTE.white)),
          alignment: ci === 0 ? 'left' : (t.isNumericCol[ci] ? 'right' : 'center'),
          noWrap: isHdr && longestWordLen(cell.text) <= 9 && widths[ci] >= 36,
          margin: compact ? [2.8, 3, 2.8, 3] : [4, 3, 4, 3]
        };
      }));
      const isSmallOrMedium = t.rows.length <= 20;
      return {
        isSmallOrMedium,
        rowCount: t.rows.length,
        node: {
          table: {
            headerRows: t.headerCount,
            dontBreakRows: true,
            keepWithHeaderRows: true,
            widths,
            body
          },
          layout: {
            hLineWidth: (i, node) => (i === 0 || i === node.table.body.length || i === t.headerCount) ? 0.9 : 0.45,
            vLineWidth: () => 0.35,
            hLineColor: (i, node) => (i === 0 || i === node.table.body.length) ? PALETTE.ink : PALETTE.line,
            vLineColor: () => PALETTE.line
          },
          margin: [0, 3, 0, 5]
        }
      };
    };

    const makePdfImage = b => {
      const maxW = 450;
      const ratio = b.image.height / (b.image.width || 1);
      const w = Math.min(maxW, b.image.width * 0.90);
      const h = Math.min(250, w * ratio);
      return {
        image: b.image.dataUrl,
        width: w,
        height: h,
        alignment: 'center',
        margin: [0, 3, 0, 3]
      };
    };

    const isCaptionLike = (blk) => Boolean(blk && (blk.type === 'note' || (blk.type === 'p' && blk.text.length < 240)));

    for (const sec of model.sections) {
      const blks = sec.blocks;
      const secItems = [];

      for (let bi = 0; bi < blks.length; bi++) {
        const blk = blks[bi];
        const next1 = blks[bi + 1];
        const next2 = blks[bi + 2];
        const next3 = blks[bi + 3];

        // Agrupar intro post-hoc ("Variable dependiente: ...") + h4 (Tukey/Games-Howell) + tabla + nota opcional
        if (blk.type === 'p' && isPosthocIntro(blk.text) && next1 && next1.type === 'h4' && isPosthocHeading(next1.text) && next2 && next2.type === 'table') {
          const orient = isWideTableBlock(next2.table, next1.text, sec.title) ? 'landscape' : 'portrait';
          const tblBuilt = makePdfTable(next2, orient);
          if (tblBuilt.isSmallOrMedium) {
            const stack = [makePdfPara(blk), makePdfH4(next1), tblBuilt.node];
            let step = 2;
            if (next3 && (next3.type === 'note' || (next3.type === 'p' && next3.muted && next3.text.length < 220))) {
              stack.push(makePdfPara(next3));
              step = 3;
            }
            secItems.push({ orient, node: { stack, unbreakable: true, _group: 'table-small' } });
            bi += step;
            continue;
          }
          secItems.push({ orient, node: { stack: [makePdfPara(blk), makePdfH4(next1)], unbreakable: true, _role: 'h4-before-large-table' } });
          secItems.push({ orient, node: tblBuilt.node });
          bi += 2;
          continue;
        }

        // Agrupar h4 + h4 + tabla pequeña/mediana + nota opcional
        if (blk.type === 'h4' && next1 && next1.type === 'h4' && next2 && next2.type === 'table') {
          const orient = isWideTableBlock(next2.table, next1.text, sec.title) ? 'landscape' : 'portrait';
          const tblBuilt = makePdfTable(next2, orient);
          if (tblBuilt.isSmallOrMedium) {
            const stack = [makePdfH4(blk), makePdfH4(next1), tblBuilt.node];
            let step = 2;
            if (next3 && (next3.type === 'note' || (next3.type === 'p' && next3.muted && next3.text.length < 220))) {
              stack.push(makePdfPara(next3));
              step = 3;
            }
            secItems.push({ orient, node: { stack, unbreakable: true, _group: 'table-small' } });
            bi += step;
            continue;
          }
        }

        // Agrupar h4 + tabla
        if (blk.type === 'h4' && next1 && next1.type === 'table') {
          const orient = isWideTableBlock(next1.table, blk.text, sec.title) ? 'landscape' : 'portrait';
          const tblBuilt = makePdfTable(next1, orient);
          if (tblBuilt.isSmallOrMedium) {
            const stack = [makePdfH4(blk), tblBuilt.node];
            let step = 1;
            if (next2 && (next2.type === 'note' || (next2.type === 'p' && next2.muted && next2.text.length < 220))) {
              stack.push(makePdfPara(next2));
              step = 2;
            }
            secItems.push({ orient, node: { stack, unbreakable: true, _group: 'table-small' } });
            bi += step;
            continue;
          }
          secItems.push({ orient, node: Object.assign(makePdfH4(blk), { _role: 'h4-before-large-table' }) });
          secItems.push({ orient, node: tblBuilt.node });
          if (next2 && next2.type === 'note') {
            secItems.push({ orient, node: makePdfPara(next2) });
            bi += 2;
          } else {
            bi += 1;
          }
          continue;
        }

        // Agrupar h4 + gráfico + pie
        if (blk.type === 'h4' && next1 && next1.type === 'image') {
          const stack = [makePdfH4(blk), makePdfImage(next1)];
          let step = 1;
          if (isCaptionLike(next2)) {
            stack.push(makePdfPara(next2));
            step = 2;
          }
          secItems.push({ orient: 'portrait', node: { stack, unbreakable: true, _group: 'chart', margin: [0, 0, 0, 4] } });
          bi += step;
          continue;
        }

        if (blk.type === 'h4') {
          secItems.push({ orient: 'portrait', node: makePdfH4(blk) });
        } else if (blk.type === 'p' || blk.type === 'note') {
          secItems.push({ orient: 'portrait', node: makePdfPara(blk) });
        } else if (blk.type === 'table') {
          const orient = isWideTableBlock(blk.table, '', sec.title) ? 'landscape' : 'portrait';
          const tblBuilt = makePdfTable(blk, orient);
          if (tblBuilt.isSmallOrMedium) {
            const stack = [tblBuilt.node];
            if (next1 && next1.type === 'note') {
              stack.push(makePdfPara(next1));
              bi += 1;
            }
            secItems.push({ orient, node: { stack, unbreakable: true, _group: 'table-small' } });
          } else {
            secItems.push({ orient, node: tblBuilt.node });
          }
        } else if (blk.type === 'image') {
          const stack = [makePdfImage(blk)];
          if (isCaptionLike(next1)) {
            stack.push(makePdfPara(next1));
            bi += 1;
          }
          secItems.push({ orient: 'portrait', node: { stack, unbreakable: true, _group: 'chart', margin: [0, 0, 0, 4] } });
        }
      }

      // Volver a portrait si el encabezado de sección empieza en portrait
      const firstOrient = secItems.length > 0 ? secItems[0].orient : 'portrait';
      const secHeadingNode = makeSecHeading(sec.title, firstOrient);

      if (firstOrient !== currentOrientation) {
        currentOrientation = firstOrient;
        if (secItems.length > 0 && (secItems[0].node._group === 'table-small' || secItems[0].node._group === 'chart')) {
          const first = secItems.shift();
          content.push({ stack: [secHeadingNode, first.node], unbreakable: true, pageOrientation: firstOrient, pageBreak: 'before' });
        } else {
          content.push(Object.assign({}, secHeadingNode, { pageOrientation: firstOrient, pageBreak: 'before' }));
        }
      } else {
        if (secItems.length > 0 && (secItems[0].node._group === 'table-small' || secItems[0].node._group === 'chart')) {
          const first = secItems.shift();
          content.push({ stack: [secHeadingNode, first.node], unbreakable: true });
        } else {
          content.push(secHeadingNode);
        }
      }

      for (const item of secItems) {
        if (item.orient !== currentOrientation) {
          content.push(switchOrientation(item.orient, item.node));
        } else {
          content.push(item.node);
        }
      }
    }
    ensurePortrait();

    // Eliminar posible marcador final vacío innecesario si queda suelto al final
    if (content.length && content[content.length - 1].text === '' && content[content.length - 1].fontSize === 1) {
      content.pop();
    }

    const pageBreakBeforeFn = (currentNode) => {
      if (!currentNode || !currentNode._role) return false;
      const top = currentNode.startPosition ? currentNode.startPosition.top : 0;
      const pageHeight = currentNode.startPosition ? currentNode.startPosition.pageInnerHeight : 748;
      const remaining = pageHeight - top;
      if (currentNode._role === 'h4-before-large-table' && remaining < 150) return true;
      if (currentNode._role === 'sec-heading' && remaining < 130) return true;
      if (currentNode._role === 'h4' && remaining < 100) return true;
      return false;
    };

    return {
      pageSize: 'A4',
      pageOrientation: 'portrait',
      pageMargins: [40, 48, 40, 46],
      pageBreakBefore: pageBreakBeforeFn,
      defaultStyle: { font: 'DejaVuSans', fontSize: 8.5, color: PALETTE.ink },
      info: {
        title: model.title,
        author: 'EYA-28 · Panel del investigador',
        subject: model.subtitle
      },
      header: (currentPage) => currentPage === 1 ? null : ({
        margin: [40, 18, 40, 0],
        columns: [
          { text: model.isUniversal ? 'Informe estadístico · Modo universal' : 'EYA-28 · Escala del Yo Algorítmico', font: 'DejaVuSans', fontSize: 7, color: PALETTE.muted },
          { text: model.generatedAt, font: 'DejaVuSans', fontSize: 7, color: PALETTE.muted, alignment: 'right' }
        ]
      }),
      footer: (currentPage, pageCount) => ({
        margin: [40, 12, 40, 0],
        columns: [
          { text: 'Generado localmente en el navegador · Sin servidor externo', font: 'DejaVuSans', fontSize: 7, color: PALETTE.muted },
          { text: `Página ${currentPage} de ${pageCount}`, font: 'DejaVuSans', fontSize: 7.5, bold: true, color: PALETTE.inkSoft, alignment: 'right' }
        ]
      }),
      content
    };
  }

  async function exportPdf() {
    if (!global.DB) { if (typeof mostrarAviso === 'function') mostrarAviso('warn', 'Sin datos', 'Procesa primero una base de datos.'); return; }
    const btn = document.getElementById('btn-export-pdf');
    const orig = btn ? btn.textContent : '';
    try {
      if (btn) { btn.disabled = true; btn.textContent = 'Preparando PDF…'; }
      if (typeof esperarAnalisis === 'function') await esperarAnalisis();
      const pdfMake = await ensurePdfMake();
      const model = await collectReportModel(true);
      const docDef = await buildPdfDocDefinition(model);
      const fname = safeFilename(model.isUniversal ? (global.DB.sourceName || 'informe_universal') : 'informe_eya28', 'pdf');
      const blob = await new Promise((resolve, reject) => {
        try {
          pdfMake.createPdf(docDef).getBlob(b => resolve(b));
        } catch (e) { reject(e); }
      });
      await validateBlobMagic(blob, 'pdf', 'PDF');
      triggerBlobDownload(blob, fname);
      if (typeof mostrarAviso === 'function') mostrarAviso('ok', 'PDF generado', `Descarga iniciada: ${fname}`);
      return { filename: fname, size: blob.size };
    } catch (e) {
      if (typeof mostrarAviso === 'function') mostrarAviso('error', 'Error al generar PDF', e.message);
      throw e;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
    }
  }

  /* ---------------- 2. EXPORTACIÓN WORD (.docx con portada #1A2332, KPI DXA, keepNext y secciones landscape) ---------------- */
  async function exportDocx() {
    if (!global.DB) { if (typeof mostrarAviso === 'function') mostrarAviso('warn', 'Sin datos', 'Procesa primero una base de datos.'); return; }
    const btn = document.getElementById('btn-export-docx');
    const orig = btn ? btn.textContent : '';
    try {
      if (btn) { btn.disabled = true; btn.textContent = 'Preparando Word…'; }
      if (typeof esperarAnalisis === 'function') await esperarAnalisis();
      const DX = await ensureDocxLib();
      const {
        Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
        HeadingLevel, AlignmentType, ShadingType, WidthType, BorderStyle,
        Header, Footer, PageNumber, ImageRun, TableLayoutType,
        PageOrientation, SectionType
      } = DX;

      const model = await collectReportModel(true);
      const fontName = 'DejaVu Sans';
      const serifName = 'DejaVu Serif';
      const borderThin = { style: BorderStyle.SINGLE, size: 4, color: hexNoHash(PALETTE.line) };
      const borderDark = { style: BorderStyle.SINGLE, size: 8, color: hexNoHash(PALETTE.ink) };
      const borderCopper = { style: BorderStyle.SINGLE, size: 12, color: hexNoHash(PALETTE.copper) };

      const makeDocxHeader = () => new Header({
        children: [new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: [new TextRun({ text: `${model.isUniversal ? 'Informe estadístico (universal)' : 'EYA-28 · UCLV'} · ${model.generatedAt}`, font: fontName, size: 14, color: hexNoHash(PALETTE.muted) })]
        })]
      });

      const makeDocxFooter = () => new Footer({
        children: [new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: [
            new TextRun({ text: 'Página ', font: fontName, size: 15, color: hexNoHash(PALETTE.muted) }),
            new TextRun({ children: [PageNumber.CURRENT], font: fontName, size: 15, bold: true, color: hexNoHash(PALETTE.inkSoft) }),
            new TextRun({ text: ' de ', font: fontName, size: 15, color: hexNoHash(PALETTE.muted) }),
            new TextRun({ children: [PageNumber.TOTAL_PAGES], font: fontName, size: 15, bold: true, color: hexNoHash(PALETTE.inkSoft) })
          ]
        })]
      });

      const makeDocSection = (orientation, kids, isFirst) => ({
        properties: Object.assign(
          isFirst ? {} : { type: SectionType.NEXT_PAGE },
          {
            page: {
              size: {
                width: A4_PORTRAIT_TWIPS.width,
                height: A4_PORTRAIT_TWIPS.height,
                orientation: orientation === 'landscape' ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT
              },
              margin: A4_MARGIN_TWIPS
            }
          }
        ),
        headers: { default: makeDocxHeader() },
        footers: { default: makeDocxFooter() },
        children: kids
      });

      const docSections = [];
      let curOrient = 'portrait';
      let curKids = [];

      const flushToOrientation = (target) => {
        if (target !== curOrient) {
          if (curKids.length > 0) {
            docSections.push({ orientation: curOrient, children: curKids });
          }
          curOrient = target;
          curKids = [];
        }
      };

      // Portada #1A2332 en tabla DXA a ancho completo (compatible con Word y LibreOffice)
      const borderInk = { style: BorderStyle.SINGLE, size: 6, color: hexNoHash(PALETTE.ink) };
      curKids.push(new Table({
        width: { size: A4_PORTRAIT_CONTENT_DXA, type: WidthType.DXA },
        columnWidths: [A4_PORTRAIT_CONTENT_DXA],
        layout: TableLayoutType.FIXED,
        borders: {
          top: borderInk, bottom: borderCopper, left: borderInk, right: borderInk,
          insideHorizontal: borderInk, insideVertical: borderInk
        },
        rows: [new TableRow({
          cantSplit: true,
          children: [new TableCell({
            width: { size: A4_PORTRAIT_CONTENT_DXA, type: WidthType.DXA },
            shading: { type: ShadingType.CLEAR, fill: hexNoHash(PALETTE.ink) },
            margins: { top: 240, bottom: 240, left: 260, right: 260 },
            children: [
              new Paragraph({
                spacing: { before: 0, after: 70 },
                children: [new TextRun({ text: model.subtitle.toUpperCase(), font: fontName, size: 15, bold: true, color: 'E3B983' })]
              }),
              new Paragraph({
                spacing: { before: 0, after: 80 },
                children: [new TextRun({ text: model.isUniversal ? 'Informe estadístico y psicométrico' : 'Informe de resultados · EYA-28', font: serifName, size: 34, bold: true, color: 'FFFFFF' })]
              }),
              new Paragraph({
                spacing: { before: 0, after: 0 },
                children: [new TextRun({ text: `${model.title} · Generado el ${model.generatedAt}`, font: fontName, size: 16, color: 'DCE3EC' })]
              })
            ]
          })]
        })]
      }));
      curKids.push(new Paragraph({ spacing: { before: 0, after: 110 }, children: [] }));

      // Tira KPI en DXA exactos (cuadrando suma = A4_PORTRAIT_CONTENT_DXA)
      if (model.hero.length) {
        const kCount = model.hero.length;
        const baseW = Math.floor(A4_PORTRAIT_CONTENT_DXA / kCount);
        const kWidths = model.hero.map((_, i) => i === kCount - 1 ? A4_PORTRAIT_CONTENT_DXA - baseW * (kCount - 1) : baseW);
        curKids.push(new Table({
          width: { size: A4_PORTRAIT_CONTENT_DXA, type: WidthType.DXA },
          columnWidths: kWidths,
          layout: TableLayoutType.FIXED,
          borders: {
            top: borderThin, bottom: borderCopper, left: borderThin, right: borderThin,
            insideHorizontal: borderThin, insideVertical: borderThin
          },
          rows: [new TableRow({
            cantSplit: true,
            children: model.hero.map((h, i) => new TableCell({
              width: { size: kWidths[i], type: WidthType.DXA },
              shading: { type: ShadingType.CLEAR, fill: hexNoHash(PALETTE.paper) },
              margins: { top: 120, bottom: 120, left: 100, right: 100 },
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { before: 0, after: 35 },
                  children: [new TextRun({ text: h.value, font: serifName, size: 28, bold: true, color: hexNoHash(PALETTE.ink) })]
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { before: 0, after: 0 },
                  children: [new TextRun({ text: h.label.toUpperCase(), font: fontName, size: 14, color: hexNoHash(PALETTE.muted) })]
                })
              ]
            }))
          })]
        }));
        curKids.push(new Paragraph({ spacing: { before: 0, after: 100 }, children: [] }));
      }

      const buildDocxTable = (t, nextBlk, orientation) => {
        const totalTwips = orientation === 'landscape' ? A4_LANDSCAPE_CONTENT_DXA : A4_PORTRAIT_CONTENT_DXA;
        const colWidths = computeReadableColWidths(t, totalTwips, 'dxa');
        const compact = t.maxCols >= 8;
        const szHalf = orientation === 'landscape'
          ? (t.maxCols >= 11 ? 13 : 14)
          : (compact ? 14 : (t.maxCols >= 6 ? 15 : 16));
        const isSmallOrMediumTable = t.rows.length <= 20;

        const tRows = t.rows.map((row, ri) => {
          const isHdr = ri < t.headerCount;
          const rowOpts = {
            cantSplit: true,
            children: row.map((cell, ci) => new TableCell({
              width: { size: colWidths[ci], type: WidthType.DXA },
              shading: {
                type: ShadingType.CLEAR,
                fill: isHdr ? hexNoHash(PALETTE.ink) : (cell.isRowLabel || ri % 2 === 0 ? hexNoHash(PALETTE.rowAlt) : 'FFFFFF')
              },
              margins: { top: 65, bottom: 65, left: compact ? 60 : 85, right: compact ? 60 : 85 },
              children: [new Paragraph({
                alignment: ci === 0 ? AlignmentType.LEFT : (t.isNumericCol[ci] ? AlignmentType.RIGHT : AlignmentType.CENTER),
                spacing: { before: 0, after: 0 },
                keepNext: (isSmallOrMediumTable && (ri < t.rows.length - 1 || Boolean(nextBlk && nextBlk.type === 'note'))) ||
                  (!isSmallOrMediumTable && (ri < Math.min(t.rows.length - 1, t.headerCount + 1) || (t.rows.length > 5 && ri >= t.rows.length - 3 && ri < t.rows.length - 1))),
                children: [new TextRun({
                  text: cell.text,
                  font: fontName,
                  size: szHalf,
                  bold: isHdr || cell.isRowLabel,
                  color: isHdr ? 'FFFFFF' : hexNoHash(PALETTE.ink)
                })]
              })]
            }))
          };
          if (isHdr) rowOpts.tableHeader = true;
          return new TableRow(rowOpts);
        });

        return {
          isSmallOrMediumTable,
          node: new Table({
            width: { size: totalTwips, type: WidthType.DXA },
            columnWidths: colWidths,
            layout: TableLayoutType.FIXED,
            borders: {
              top: borderDark, bottom: borderDark, left: borderThin, right: borderThin,
              insideHorizontal: borderThin, insideVertical: borderThin
            },
            rows: tRows
          })
        };
      };

      for (const sec of model.sections) {
        const blks = sec.blocks;
        // Volver a portrait al abrir una sección nueva si venimos de landscape y su primer bloque no es tabla ancha
        const secHeadingPara = new Paragraph({
          heading: HeadingLevel.HEADING_1,
          keepNext: true,
          spacing: { before: 240, after: 90 },
          border: { bottom: borderCopper },
          children: [new TextRun({ text: sec.title, font: serifName, size: 25, bold: true, color: hexNoHash(PALETTE.ink) })]
        });

        if (curOrient !== 'portrait') {
          flushToOrientation('portrait');
        }
        curKids.push(secHeadingPara);

        for (let bi = 0; bi < blks.length; bi++) {
          const blk = blks[bi];
          const prevBlk = bi > 0 ? blks[bi - 1] : null;
          const nextBlk = blks[bi + 1];
          const next2 = blks[bi + 2];

          if (blk.type === 'h4' && nextBlk && nextBlk.type === 'table' && isWideTableBlock(nextBlk.table, blk.text, sec.title)) {
            flushToOrientation('landscape');
            curKids.push(new Paragraph({
              heading: HeadingLevel.HEADING_2,
              keepNext: true,
              spacing: { before: 120, after: 60 },
              children: [new TextRun({ text: blk.text, font: fontName, size: 19, bold: true, color: hexNoHash(PALETTE.inkSoft) })]
            }));
            const built = buildDocxTable(nextBlk.table, next2, 'landscape');
            curKids.push(built.node);
            if (next2 && next2.type === 'note') {
              curKids.push(new Paragraph({
                spacing: { before: 35, after: 70, line: 250 },
                children: [new TextRun({ text: next2.text, font: fontName, size: 15, italics: true, color: hexNoHash(PALETTE.muted) })]
              }));
              bi += 2;
            } else {
              curKids.push(new Paragraph({ spacing: { before: 0, after: 70 }, children: [] }));
              bi += 1;
            }
            flushToOrientation('portrait');
            continue;
          }

          if (blk.type === 'table' && isWideTableBlock(blk.table, prevBlk && prevBlk.text, sec.title)) {
            flushToOrientation('landscape');
            const built = buildDocxTable(blk.table, nextBlk, 'landscape');
            curKids.push(built.node);
            if (nextBlk && nextBlk.type === 'note') {
              curKids.push(new Paragraph({
                spacing: { before: 35, after: 70, line: 250 },
                children: [new TextRun({ text: nextBlk.text, font: fontName, size: 15, italics: true, color: hexNoHash(PALETTE.muted) })]
              }));
              bi += 1;
            } else {
              curKids.push(new Paragraph({ spacing: { before: 0, after: 70 }, children: [] }));
            }
            flushToOrientation('portrait');
            continue;
          }

          if (blk.type === 'h4') {
            curKids.push(new Paragraph({
              heading: HeadingLevel.HEADING_2,
              keepNext: true,
              spacing: { before: 150, after: 55 },
              children: [new TextRun({ text: blk.text, font: fontName, size: 19, bold: true, color: hexNoHash(PALETTE.inkSoft) })]
            }));
          } else if (blk.type === 'p' || blk.type === 'note') {
            const mustKeepNext = Boolean(
              (nextBlk && (nextBlk.type === 'h4' || nextBlk.type === 'table')) ||
              isPosthocIntro(blk.text) ||
              (nextBlk && nextBlk.type === 'h4' && isPosthocHeading(nextBlk.text))
            );
            curKids.push(new Paragraph({
              keepNext: mustKeepNext,
              spacing: { before: isPosthocIntro(blk.text) ? 110 : 30, after: mustKeepNext ? 40 : 65, line: 260 },
              children: [new TextRun({
                text: blk.text,
                font: fontName,
                size: blk.type === 'note' ? 15 : 17,
                italics: blk.type === 'note',
                color: hexNoHash((blk.muted || blk.type === 'note') ? PALETTE.muted : PALETTE.ink)
              })]
            }));
          } else if (blk.type === 'table') {
            const built = buildDocxTable(blk.table, nextBlk, 'portrait');
            curKids.push(built.node);
            if (!(built.isSmallOrMediumTable && nextBlk && nextBlk.type === 'note')) {
              curKids.push(new Paragraph({ spacing: { before: 0, after: 70 }, children: [] }));
            }
          } else if (blk.type === 'image') {
            const maxW = 520;
            const ratio = blk.image.height / (blk.image.width || 1);
            const w = Math.min(maxW, Math.round(blk.image.width * 0.95));
            const h = Math.round(w * ratio);
            const hasCaption = Boolean(nextBlk && (nextBlk.type === 'note' || (nextBlk.type === 'p' && nextBlk.text.length < 240)));
            curKids.push(new Paragraph({
              alignment: AlignmentType.CENTER,
              keepNext: hasCaption,
              spacing: { before: 80, after: hasCaption ? 30 : 100 },
              children: [new ImageRun({
                data: blk.image.bytes,
                transformation: { width: w, height: h },
                type: 'png'
              })]
            }));
          }
        }
      }

      if (curKids.length > 0) {
        docSections.push({ orientation: curOrient, children: curKids });
      }

      const doc = new Document({
        creator: 'EYA-28 · Panel del investigador',
        title: model.title,
        description: model.subtitle,
        styles: {
          default: {
            document: {
              run: { font: fontName, size: 18, color: hexNoHash(PALETTE.ink) }
            }
          }
        },
        sections: docSections.map((s, idx) => makeDocSection(s.orientation, s.children, idx === 0))
      });

      const blob = await Packer.toBlob(doc);
      const fname = safeFilename(model.isUniversal ? (global.DB.sourceName || 'informe_universal') : 'informe_eya28', 'docx');
      await validateBlobMagic(blob, 'zip', 'Word (.docx)');
      triggerBlobDownload(blob, fname);
      if (typeof mostrarAviso === 'function') mostrarAviso('ok', 'Word generado', `Descarga iniciada: ${fname}`);
      return { filename: fname, size: blob.size };
    } catch (e) {
      if (typeof mostrarAviso === 'function') mostrarAviso('error', 'Error al generar Word', e.message);
      throw e;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
    }
  }

  /* ---------------- 3. EXPORTACIÓN EXCEL (.xlsx con ExcelJS) ---------------- */
  function sanitizeSheetName(name, used) {
    let base = String(name || 'Hoja')
      .replace(/[\[\]:*?/\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 28) || 'Hoja';
    let candidate = base;
    let i = 2;
    while (used.has(candidate.toLowerCase())) {
      const suf = ' ' + i++;
      candidate = base.slice(0, 31 - suf.length) + suf;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  }

  function autoFitWorksheet(ws, minCol, maxCol) {
    const colCount = ws.columnCount || 1;
    for (let c = 1; c <= colCount; c++) {
      let maxLen = 10;
      ws.eachRow({ includeEmpty: false }, row => {
        const val = row.getCell(c).value;
        const str = val == null ? '' : (typeof val === 'object' && val.text ? val.text : String(val));
        str.split('\n').forEach(line => {
          maxLen = Math.max(maxLen, line.length);
        });
      });
      const width = Math.min(maxCol || 46, Math.max(minCol || 11, Math.ceil(maxLen * 1.18) + 2));
      ws.getColumn(c).width = width;
    }
    ws.eachRow({ includeEmpty: false }, row => {
      let maxLines = 1;
      row.eachCell({ includeEmpty: false }, (cell, colIdx) => {
        const colW = ws.getColumn(colIdx).width || 14;
        const s = cell.value == null ? '' : String(cell.value);
        const lines = s.split('\n').reduce((acc, part) => acc + Math.max(1, Math.ceil(part.length / Math.max(8, colW - 2))), 0);
        maxLines = Math.max(maxLines, lines);
      });
      const curH = row.height || 18;
      row.height = Math.max(curH, Math.min(120, maxLines * 14.5 + 6));
    });
  }

  function setupPrint(ws, lastCol, lastRow, landscape) {
    const colLetter = (n) => {
      let s = '';
      while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - m) / 26); }
      return s || 'A';
    };
    ws.pageSetup = {
      paperSize: 9, // A4
      orientation: landscape ? 'landscape' : 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.35, right: 0.35, top: 0.5, bottom: 0.5, header: 0.25, footer: 0.25 },
      horizontalCentered: true,
      printArea: `A1:${colLetter(Math.max(1, lastCol))}${Math.max(1, lastRow)}`
    };
  }

  async function exportXlsx() {
    if (!global.DB) { if (typeof mostrarAviso === 'function') mostrarAviso('warn', 'Sin datos', 'Procesa primero una base de datos.'); return; }
    const btn = document.getElementById('btn-export-xlsx');
    const orig = btn ? btn.textContent : '';
    try {
      if (btn) { btn.disabled = true; btn.textContent = 'Preparando Excel…'; }
      if (typeof esperarAnalisis === 'function') await esperarAnalisis();
      const ExcelJS = await ensureExcelJS();
      const model = await collectReportModel(false);

      const wb = new ExcelJS.Workbook();
      wb.creator = 'EYA-28 · Panel del investigador';
      wb.created = new Date();
      const usedNames = new Set();

      const thinBorder = {
        top: { style: 'thin', color: { argb: 'FFD8CFC0' } },
        left: { style: 'thin', color: { argb: 'FFD8CFC0' } },
        bottom: { style: 'thin', color: { argb: 'FFD8CFC0' } },
        right: { style: 'thin', color: { argb: 'FFD8CFC0' } }
      };

      // Hoja 1: Resumen ejecutivo
      const wsSum = wb.addWorksheet(sanitizeSheetName('Resumen', usedNames), { views: [{ state: 'frozen', ySplit: 3 }] });
      wsSum.mergeCells('A1:D1');
      wsSum.getCell('A1').value = model.isUniversal ? 'Informe estadístico · Modo universal' : 'EYA-28 · Escala del Yo Algorítmico';
      wsSum.getCell('A1').font = { name: 'Segoe UI', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
      wsSum.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A2332' } };
      wsSum.getCell('A1').alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      wsSum.getRow(1).height = 30;

      wsSum.mergeCells('A2:D2');
      wsSum.getCell('A2').value = `${model.title}  ·  Generado: ${model.generatedAt}`;
      wsSum.getCell('A2').font = { name: 'Segoe UI', size: 10, italic: true, color: { argb: 'FF2E3A4F' } };
      wsSum.getCell('A2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7EEDF' } };
      wsSum.getRow(2).height = 20;

      wsSum.getRow(3).values = ['Indicador', 'Valor', 'Detalle', 'Estado'];
      wsSum.getRow(3).eachCell(c => {
        c.font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB4702A' } };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.border = thinBorder;
      });
      wsSum.getRow(3).height = 22;

      let rIdx = 4;
      model.hero.forEach(h => {
        wsSum.getRow(rIdx).values = [h.label, h.value, 'Muestra procesada', 'Verificado'];
        wsSum.getRow(rIdx).eachCell((c, ci) => {
          c.font = { name: 'Segoe UI', size: 10, bold: ci === 2, color: { argb: 'FF1A2332' } };
          c.alignment = { horizontal: ci === 2 ? 'right' : 'left', vertical: 'middle', wrapText: true };
          c.border = thinBorder;
        });
        rIdx++;
      });
      wsSum.getRow(rIdx++).values = ['Origen', model.subtitle, model.isUniversal ? 'Adaptador universal' : 'Pipeline EYA-28 v63', 'Local (navegador)'];
      wsSum.getRow(rIdx - 1).eachCell(c => { c.font = { name: 'Segoe UI', size: 10 }; c.border = thinBorder; c.alignment = { wrapText: true }; });
      wsSum.getRow(rIdx++).values = ['Secciones exportadas', model.sections.length, 'Todas las tablas en la hoja Resultados', 'OK'];
      wsSum.getRow(rIdx - 1).eachCell(c => { c.font = { name: 'Segoe UI', size: 10 }; c.border = thinBorder; c.alignment = { wrapText: true }; });
      autoFitWorksheet(wsSum, 14, 48);
      setupPrint(wsSum, 4, rIdx - 1, false);

      // Hoja 2: Resultados (todas las tablas estadísticas formateadas)
      const wsRes = wb.addWorksheet(sanitizeSheetName('Resultados', usedNames), { views: [{ state: 'frozen', ySplit: 2 }] });
      wsRes.mergeCells('A1:F1');
      wsRes.getCell('A1').value = 'Resultados estadísticos y psicométricos';
      wsRes.getCell('A1').font = { name: 'Segoe UI', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
      wsRes.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A2332' } };
      wsRes.getRow(1).height = 26;
      wsRes.getCell('A2').value = `${model.title} · ${model.generatedAt}`;
      wsRes.getCell('A2').font = { name: 'Segoe UI', size: 9, italic: true, color: { argb: 'FF5F6672' } };
      wsRes.getRow(2).height = 18;

      let rr = 4;
      let maxColUsed = 6;
      for (const sec of model.sections) {
        wsRes.getCell(rr, 1).value = sec.title;
        wsRes.getCell(rr, 1).font = { name: 'Segoe UI', size: 11, bold: true, color: { argb: 'FF1A2332' } };
        wsRes.getCell(rr, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7EEDF' } };
        wsRes.getRow(rr).height = 22;
        rr++;
        for (const blk of sec.blocks) {
          if (blk.type === 'h4') {
            wsRes.getCell(rr, 1).value = blk.text;
            wsRes.getCell(rr, 1).font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: 'FF8F5620' } };
            rr++;
          } else if (blk.type === 'p' || blk.type === 'note') {
            wsRes.getCell(rr, 1).value = blk.text;
            wsRes.getCell(rr, 1).font = { name: 'Segoe UI', size: 9, italic: blk.type === 'note', color: { argb: 'FF4B5563' } };
            wsRes.getCell(rr, 1).alignment = { wrapText: true, vertical: 'top' };
            rr++;
          } else if (blk.type === 'table') {
            const t = blk.table;
            maxColUsed = Math.max(maxColUsed, t.maxCols);
            t.rows.forEach((row, ri) => {
              const isHdr = ri < t.headerCount;
              row.forEach((cell, ci) => {
                const xc = wsRes.getCell(rr, ci + 1);
                const raw = cell.text;
                if (!isHdr && /^[−\-]?\d+(?:\.\d+)?$/.test(raw)) {
                  xc.value = Number(raw.replace('−', '-'));
                  xc.numFmt = raw.includes('.') ? (raw.split('.')[1].length >= 3 ? '0.000' : '0.00') : '0';
                } else {
                  xc.value = raw;
                }
                xc.font = {
                  name: 'Segoe UI',
                  size: 9.5,
                  bold: isHdr || cell.isRowLabel,
                  color: { argb: isHdr ? 'FFFFFFFF' : 'FF1A2332' }
                };
                xc.fill = {
                  type: 'pattern',
                  pattern: 'solid',
                  fgColor: { argb: isHdr ? 'FF1A2332' : (cell.isRowLabel || ri % 2 === 0 ? 'FFFCFAF5' : 'FFFFFFFF') }
                };
                xc.alignment = {
                  horizontal: ci === 0 ? 'left' : (t.isNumericCol[ci] ? 'right' : 'center'),
                  vertical: 'middle',
                  wrapText: true
                };
                xc.border = thinBorder;
              });
              wsRes.getRow(rr).height = isHdr ? 22 : 19;
              rr++;
            });
            rr++;
          }
        }
        rr++;
      }
      autoFitWorksheet(wsRes, 11, 36);
      setupPrint(wsRes, maxColUsed, rr - 1, maxColUsed > 6);

      // Hoja 3: Datos limpios (muestra completa hasta 5000 filas)
      if (global.DB.validos && global.DB.validos.length) {
        const wsData = wb.addWorksheet(sanitizeSheetName('Datos_limpios', usedNames), { views: [{ state: 'frozen', ySplit: 1 }] });
        const csvStr = (global.DB.isUniversal && global.EYAAdapter)
          ? global.EYAAdapter.obtenerCSVLimpioUniversal(global.DB)
          : (typeof obtenerCSVLimpio === 'function' ? obtenerCSVLimpio() : '');
        const lines = csvStr.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
        const parseLine = (line) => {
          const out = [];
          let cur = '', inQ = false;
          for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (inQ) {
              if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
              else cur += ch;
            } else if (ch === '"') inQ = true;
            else if (ch === ',') { out.push(cur); cur = ''; }
            else cur += ch;
          }
          out.push(cur);
          return out;
        };
        if (lines.length) {
          const hdr = parseLine(lines[0]);
          const hdrRow = wsData.addRow(hdr);
          hdrRow.eachCell(c => {
            c.font = { name: 'Segoe UI', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A2332' } };
            c.alignment = { horizontal: 'center', vertical: 'middle' };
            c.border = thinBorder;
          });
          hdrRow.height = 22;
          const cap = Math.min(lines.length, 5001);
          for (let i = 1; i < cap; i++) {
            const vals = parseLine(lines[i]).map(v => /^-?\d+(?:\.\d+)?$/.test(v) ? Number(v) : v);
            wsData.addRow(vals);
          }
          wsData.autoFilter = { from: { row: 1, column: 1 }, to: { row: cap, column: hdr.length } };
          autoFitWorksheet(wsData, 9, 26);
          setupPrint(wsData, hdr.length, Math.min(cap, 60), true);
        }
      }

      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const fname = safeFilename(model.isUniversal ? (global.DB.sourceName || 'informe_universal') : 'informe_eya28', 'xlsx');
      await validateBlobMagic(blob, 'zip', 'Excel (.xlsx)');
      triggerBlobDownload(blob, fname);
      if (typeof mostrarAviso === 'function') mostrarAviso('ok', 'Excel generado', `Descarga iniciada: ${fname}`);
      return { filename: fname, size: blob.size };
    } catch (e) {
      if (typeof mostrarAviso === 'function') mostrarAviso('error', 'Error al generar Excel', e.message);
      throw e;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
    }
  }

  function exportCleanCsv() {
    if (!global.DB) { if (typeof mostrarAviso === 'function') mostrarAviso('warn', 'Sin datos', 'Procesa primero una base de datos.'); return; }
    const csv = (global.DB.isUniversal && global.EYAAdapter)
      ? global.EYAAdapter.obtenerCSVLimpioUniversal(global.DB)
      : (typeof obtenerCSVLimpio === 'function' ? obtenerCSVLimpio() : '');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    if (!(blob.size > 0)) { if (typeof mostrarAviso === 'function') mostrarAviso('error', 'CSV vacío', 'No hay datos para exportar.'); return; }
    const fname = safeFilename(global.DB.isUniversal ? (global.DB.sourceName || 'base_limpia') : 'eya28_limpio', 'csv');
    triggerBlobDownload(blob, fname);
    if (typeof mostrarAviso === 'function') mostrarAviso('ok', 'CSV generado', `Descarga iniciada: ${fname}`);
  }

  function exportSpsSyntax() {
    if (!global.DB) { if (typeof mostrarAviso === 'function') mostrarAviso('warn', 'Sin datos', 'Procesa primero una base de datos.'); return; }
    const sps = (global.DB.isUniversal && global.EYAAdapter)
      ? global.EYAAdapter.generarSPSUniversal(global.DB)
      : (typeof generarSPS === 'function' ? generarSPS() : '');
    const blob = new Blob(['\uFEFF' + sps], { type: 'text/plain;charset=utf-8' });
    if (!(blob.size > 0)) { if (typeof mostrarAviso === 'function') mostrarAviso('error', 'Sintaxis vacía', 'No hay sintaxis para exportar.'); return; }
    const fname = safeFilename(global.DB.isUniversal ? (global.DB.sourceName || 'sintaxis_universal') : 'eya28_sintaxis', 'sps');
    triggerBlobDownload(blob, fname);
    if (typeof mostrarAviso === 'function') mostrarAviso('ok', 'Sintaxis SPSS generada', `Descarga iniciada: ${fname}`);
  }

  global.EYAExports = {
    ensurePdfMake,
    ensureDocxLib,
    ensureExcelJS,
    exportPdf,
    exportDocx,
    exportXlsx,
    exportCleanCsv,
    exportSpsSyntax,
    collectReportModel,
    buildPdfDocDefinition,
    validateBlobMagic,
    computeReadableColWidths,
    isWideTableBlock
  };
})(window);
