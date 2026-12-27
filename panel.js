// Integración opcional de envío por correo (desactivada por defecto para GitHub Pages).
// Nunca exponga tokens ni credenciales en el frontend. Si desea enviar informes por correo,
// configure un endpoint HTTPS propio en el backend de Muse Superior (por ejemplo,
// window.MUSE_REPORT_ENDPOINT = 'https://su-backend.ejemplo/api/eya/report') con CORS
// restringido a este origen y credenciales SMTP/OAuth gestionadas solo en el servidor.
const REPORT_BACKEND_URL = (typeof window !== 'undefined' && window.MUSE_REPORT_ENDPOINT) ? String(window.MUSE_REPORT_ENDPOINT).trim() : '';

/* EYA-28 · Panel del investigador · réplica completa del pipeline SPSS en JS vanilla */
'use strict';

/* Conjunto vigente: por defecto, el original de 28 ítems. Si config.json
   (publicado por el editor) trae itemSet, estas variables se reconstruyen
   desde él antes de procesar: así el panel asimila añadir, eliminar,
   mover o redactar ítems sin tocar este código. Sin config.json válido,
   todo sigue exactamente como antes. */
const ITEMS_DEFAULT = Array.from({length: 28}, (_, i) => 'EYA_' + String(i + 1).padStart(2, '0'));
const INVERTIDOS = ['EYA_01', 'EYA_04'];
const ESCALAS_DEFAULT = {
  D1_COGNITIVA: ['EYA_01_R', 'EYA_02', 'EYA_03', 'EYA_04_R', 'EYA_05', 'EYA_06', 'EYA_07'],
  D2_AFECTIVA: ['EYA_08', 'EYA_09', 'EYA_10', 'EYA_11', 'EYA_12', 'EYA_13', 'EYA_14'],
  D3_CONDUCTUAL: ['EYA_16', 'EYA_17', 'EYA_18', 'EYA_19', 'EYA_20', 'EYA_21'],
  D4_IDENTITARIA: ['EYA_22', 'EYA_23', 'EYA_24', 'EYA_25', 'EYA_26', 'EYA_27', 'EYA_28']
};
const RANGOS_DEFAULT = { D1_COGNITIVA: [7, 35], D2_AFECTIVA: [7, 35], D3_CONDUCTUAL: [6, 30], D4_IDENTITARIA: [7, 35] };
let ITEMS = ITEMS_DEFAULT.slice();
let ESCALAS = JSON.parse(JSON.stringify(ESCALAS_DEFAULT));
let RANGOS = JSON.parse(JSON.stringify(RANGOS_DEFAULT));
let HAS_IMC = true;
let ITEM_BLOCKS = {};
let INVERTIDOS_EFECTIVOS = INVERTIDOS.slice();
let ITEMSET_PROMISE = null;
function cargarItemSet() {
  if (ITEMSET_PROMISE) return ITEMSET_PROMISE;
  ITEMSET_PROMISE = fetch('config.json', { cache: 'no-store' })
    .then(r => { if (!r.ok) throw new Error('sin config'); return r.json(); })
    .then(cfg => {
      const set = (cfg && Array.isArray(cfg.itemSet)) ? cfg.itemSet : null;
      if (!set || !set.length) return false;
      const seen = {};
      const clean = [];
      set.forEach(it => {
        if (!it || !/^EYA_\d+$/.test(it.code)) return;
        if (['D1', 'D2', 'IMC', 'D3', 'D4'].indexOf(it.block) === -1) return;
        if (seen[it.code]) return;
        seen[it.code] = true;
        clean.push(it);
      });
      if (!clean.length) return false;
      ITEMS = clean.map(it => it.code);
      ITEM_BLOCKS = {};
      clean.forEach(it => { ITEM_BLOCKS[it.code] = it.block; });
      const mapa = { D1: 'D1_COGNITIVA', D2: 'D2_AFECTIVA', D3: 'D3_CONDUCTUAL', D4: 'D4_IDENTITARIA' };
      ESCALAS = {};
      RANGOS = {};
      Object.keys(mapa).forEach(b => {
        const cods = clean.filter(it => it.block === b)
          .map(it => (INVERTIDOS.indexOf(it.code) !== -1 ? it.code + '_R' : it.code));
        ESCALAS[mapa[b]] = cods;
        RANGOS[mapa[b]] = [cods.length, cods.length * 5];
      });
      INVERTIDOS_EFECTIVOS = INVERTIDOS.filter(c => ITEMS.indexOf(c) !== -1);
      HAS_IMC = clean.some(it => it.block === 'IMC');
      return true;
    })
    .catch(() => false);
  return ITEMSET_PROMISE;
}
const DEMO_LABELS = {
  SEXO: {1: 'Masculino', 2: 'Femenino'},
  CARRERA: {1: 'Ingeniería Industrial', 2: 'Sociología', 3: 'Otra'},
  ANO_ACADEMICO: {1: '1ro', 2: '2do', 3: '3ro', 4: '4to', 5: '5to'},
  USO_IA_FREQ: {1: 'Rara vez/Nunca', 2: '1-2 veces/sem', 3: '3-4 veces/sem', 4: '5+ veces/sem'}
};
const DEMO_NAMES = { SEXO: 'Sexo', CARRERA: 'Carrera', ANO_ACADEMICO: 'Año académico', USO_IA_FREQ: 'Frecuencia de uso de IA', EDAD: 'Edad' };

let DB = null; // base procesada

/* ---------- utilidades estadísticas ---------- */
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const variance = a => { const m = mean(a); return a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1); };
const sd = a => Math.sqrt(variance(a));
const f2 = n => (Math.round(n * 100) / 100).toFixed(2);
const f1 = n => (Math.round(n * 10) / 10).toFixed(1);
const f3 = n => (Math.round(n * 1000) / 1000).toFixed(3);
/* NOTA: fmtP se define en panel-tables.js (function fmtP). No duplicar aquí:
   un 'const fmtP' en este archivo rompería el parseo de panel-tables.js
   (SyntaxError: Identifier 'fmtP' has already been declared) y dejaría
   sin definir spssTable, escHtml, renderCrosstab, etc. */

/* spssTable + escHtml duplicados aquí como garantía de disponibilidad:
   si panel-tables.js fallara al cargar, las secciones diferidas del panel
   (post-hoc, multivariado) seguirían funcionando. function+function entre
   scripts clásicos no genera SyntaxError; la última definición gana. */
function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function spssTable(title, headers, rows, footnotes) {
  let h = '<div class="spss-pivot">';
  if (title) h += '<div class="spss-title">' + escHtml(title) + '</div>';
  h += '<div class="table-scroll"><table class="spss-table"><thead><tr>';
  headers.forEach((x, xi) => {
    h += xi === 0 ? '<th class="rowlab">' + x + '</th>' : '<th>' + x + '</th>';
  });
  h += '</tr></thead><tbody>';
  rows.forEach(r => {
    h += '<tr>';
    r.forEach((c, ci) => {
      h += ci === 0 ? '<td class="rowlab">' + c + '</td>' : '<td>' + c + '</td>';
    });
    h += '</tr>';
  });
  h += '</tbody></table></div>';
  if (footnotes && footnotes.length) {
    h += '<div class="spss-notes">' + footnotes.map((f, i) =>
      '<div><sup>' + String.fromCharCode(97 + i) + '</sup> ' + escHtml(f) + '</div>').join('') + '</div>';
  }
  return h + '</div>';
}

// Alfa de Cronbach: α = (k/(k-1)) · (1 − Σσ²ᵢ/σ²ₜ)
function cronbach(matrix) {
  const k = matrix[0].length;
  if (k < 2) return NaN;
  const itemVars = [];
  for (let j = 0; j < k; j++) itemVars.push(variance(matrix.map(r => r[j])));
  const totals = matrix.map(r => r.reduce((s, v) => s + v, 0));
  const totalVar = variance(totals);
  if (totalVar === 0) return NaN;
  return (k / (k - 1)) * (1 - itemVars.reduce((s, v) => s + v, 0) / totalVar);
}

function pearson(x, y) {
  const mx = mean(x), my = mean(y);
  const num = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0);
  const den = Math.sqrt(x.reduce((s, v) => s + (v - mx) ** 2, 0) * y.reduce((s, v) => s + (v - my) ** 2, 0));
  return den === 0 ? NaN : num / den;
}

// Spearman: correlación de Pearson aplicada a rangos promedio.
// Los empates reciben el rango medio de sus posiciones, como en SPSS.
function averageRanks(values) {
  const indexed = values.map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value || a.index - b.index);
  const ranks = Array(values.length);
  for (let i = 0; i < indexed.length;) {
    let j = i + 1;
    while (j < indexed.length && indexed[j].value === indexed[i].value) j++;
    const averageRank = ((i + 1) + j) / 2; // posiciones 1..n
    for (let k = i; k < j; k++) ranks[indexed[k].index] = averageRank;
    i = j;
  }
  return ranks;
}

function spearman(x, y) {
  if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return NaN;
  const pairs = [];
  for (let i = 0; i < x.length; i++) {
    if (x[i] == null || y[i] == null || x[i] === '' || y[i] === '') continue;
    const xi = Number(x[i]), yi = Number(y[i]);
    if (Number.isFinite(xi) && Number.isFinite(yi)) pairs.push([xi, yi]);
  }
  if (pairs.length < 2) return NaN;
  const rx = averageRanks(pairs.map(p => p[0]));
  const ry = averageRanks(pairs.map(p => p[1]));
  return pearson(rx, ry);
}

/* ---------- parseo CSV ---------- */
function parseCSV(text) {
  const rows = [];
  let cur = [''], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cur[cur.length - 1] += '"'; i++; } else inQ = false; }
      else cur[cur.length - 1] += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') cur.push('');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      rows.push(cur); cur = [''];
    }
    else cur[cur.length - 1] += c;
  }
  if (cur.length > 1 || cur[0] !== '') rows.push(cur);
  return rows;
}

/* ---------- pipeline principal ---------- */
function procesar(rows) {
  const header = rows[0].map(h => h.trim());
  const idx = {};
  header.forEach((h, i) => { idx[h] = i; });
  // Tolerar columna "Marca temporal" al inicio (la agrega Apps Script)

  const requeridas = ['ID_SUJETO', 'EDAD', ...ITEMS, 'RT_TOTAL_MS', 'FLAG_RAPIDEZ'];
  if (HAS_IMC) requeridas.push('IMC_CONTROL');
  const faltantes = requeridas.filter(c => !(c in idx));
  if (faltantes.length) throw new Error('Columnas faltantes en el CSV: ' + faltantes.join(', '));

  const casos = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.every(c => c.trim() === '')) continue;
    const g = c => (row[idx[c]] || '').trim();
    const caso = { ID_SUJETO: g('ID_SUJETO'), _fila: r + 1 };
    ['EDAD', 'SEXO', 'CARRERA', 'ANO_ACADEMICO', 'USO_IA_FREQ', 'RT_TOTAL_MS', 'FLAG_RAPIDEZ', 'IMC_CONTROL']
      .forEach(c => { caso[c] = g(c) === '' ? null : +g(c); });
    let valido = true;
    ITEMS.forEach(it => {
      const v = +g(it);
      if (!(v >= 1 && v <= 5)) valido = false;
      caso[it] = v;
    });
    caso._valido = valido;
    // Recodificar invertidos (solo los presentes en el conjunto vigente)
    INVERTIDOS_EFECTIVOS.forEach(it => { caso[it + '_R'] = (caso[it] == null ? null : 6 - caso[it]); });
    // Subescalas (suma solo valores presentes; una dimensión vacía queda en 0)
    for (const esc in ESCALAS) {
      caso[esc] = ESCALAS[esc].reduce((s, it) => s + (typeof caso[it] === 'number' ? caso[it] : 0), 0);
    }
    caso.EYA_TOTAL = (caso.D1_COGNITIVA || 0) + (caso.D2_AFECTIVA || 0) + (caso.D3_CONDUCTUAL || 0) + (caso.D4_IDENTITARIA || 0);
    // Filtros de calidad (el IMC solo se exige si el conjunto vigente tiene ítem de control)
    caso.CALIDAD_OK = ((HAS_IMC ? caso.IMC_CONTROL === 1 : true) && caso.FLAG_RAPIDEZ === 0 && (caso.RT_TOTAL_MS || 0) >= 90000 && valido) ? 1 : 0;
    casos.push(caso);
  }

  const validos = casos.filter(c => c.CALIDAD_OK === 1);
  // No guardamos 'casos' completos (ahorra memoria); solo válidos + conteo
  return { validos, total: casos.length, nValidos: validos.length, nExcluidos: casos.length - validos.length };
}

/* ---------- render de resultados ---------- */
function tabla(headers, rows) {
  return '<div class="table-scroll"><table class="res"><thead><tr>' + headers.map(h => `<th>${h}</th>`).join('') +
    '</tr></thead><tbody>' + rows.map(r => '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>').join('') +
    '</tbody></table></div>';
}

function render(db) {
  const { casos, validos, total, nValidos } = db;
  const excluidos = total - nValidos;
  let h = '';

  // Resumen
  h += `<div class="sec"><h3>Resumen de la muestra</h3><div class="card-body">`;
  h += `<p>Casos importados: <strong>${total}</strong> · Válidos: <strong>${nValidos}</strong> · Excluidos por calidad: <strong>${excluidos}</strong></p>`;
  h += `<p class="muted">Criterios de exclusión: ` + (HAS_IMC ? 'falló el control atencional (IMC), ' : '') + `respuestas a velocidad imposible (&lt;1200 ms × 3), tiempo total &lt; 90 s, o valores fuera de rango.</p>`;
  h += `</div></div>`;

  if (!nValidos) {
    h += `<div class="sec"><div class="card-body"><p class="err">No hay casos válidos para analizar.</p></div></div>`;
    document.getElementById('p-out').innerHTML = h;
    return;
  }

  // Descriptivos de subescalas
  const escRows = Object.keys(ESCALAS).map(esc => {
    const v = validos.map(c => c[esc]);
    const [mn, mx] = RANGOS[esc];
    return [esc.replace('_', ' '), nValidos, f2(mean(v)), f2(sd(v)), Math.min(...v), Math.max(...v), `${mn}–${mx}`];
  });
  const vt = validos.map(c => c.EYA_TOTAL);
  escRows.push(['EYA TOTAL', nValidos, f2(mean(vt)), f2(sd(vt)), Math.min(...vt), Math.max(...vt), '27–135']);
  h += `<div class="sec"><h3>Descriptivos por subescala</h3>` +
    tabla(['Escala', 'n', 'Media', 'DE', 'Mín', 'Máx', 'Rango posible'], escRows) + `</div>`;

  // Fiabilidad
  const relRows = Object.keys(ESCALAS).map(esc => {
    const m = validos.map(c => ESCALAS[esc].map(it => c[it]));
    const a = cronbach(m);
    const k = ESCALAS[esc].length;
    const cls = a >= 0.7 ? 'ok' : 'bad';
    return [`${esc.replace('_', ' ')} (k=${k})`, `<span class="badge ${cls}">${isNaN(a) ? 'n/d' : f2(a)}</span>`];
  });
  h += `<div class="sec"><h3>Fiabilidad — Alfa de Cronbach</h3>` +
    tabla(['Subescala', 'α'], relRows) +
    `<p class="muted">Referencia: α ≥ .70 aceptable, α ≥ .80 bueno.</p></div>`;

  // Análisis avanzado (réplica SPSS v32)
  if (typeof renderAvanzado === 'function') {
    try { h += renderAvanzado(validos); }
    catch (e) { h += `<div class="sec"><p class="muted">Análisis avanzado no disponible: ${e.message}</p></div>`; }
  }

  // CFA/SEM + Bayes + Red neuronal (réplica AMOS) — ejecución automática
  if (typeof renderSEM === 'function') {
    try {
      h += renderSEM(validos);
      if (typeof window !== 'undefined') {
        window.__cfaValid = validos;
        setTimeout(function() { if (typeof window.__runCfaMlp === 'function') window.__runCfaMlp(); }, 2000);
      }
    }
    catch (e) { h += `<div class="sec"><p class="muted">SEM no disponible: ${e.message}</p></div>`; }
  }

  // Tablas estilo SPSS + Crosstabs + Post-hoc (Fase 4A)
  if (typeof renderCrosstab === 'function') {
    try {
      // SEXO × CARRERA
      const sx = validos.map(c => c.SEXO), cr = validos.map(c => c.CARRERA);
      if (sx.some(v => v != null) && cr.some(v => v != null)) {
        const ct = crosstab(sx, cr);
        h += renderCrosstab(ct, 'Sexo', 'Carrera');
      }
    } catch (e) { h += `<div class="sec"><p class="muted">Crosstabs no disponible: ${e.message}</p></div>`; }
  }

  // Post-hoc tras ANOVA por carrera
  if (typeof tukeyHSD === 'function') {
    try {
      const carreras = [...new Set(validos.map(c => c.CARRERA).filter(v => v != null))].sort();
      if (carreras.length >= 3) {
        h += `<div class="sec"><h3>Post-hoc (réplica SPSS: ONEWAY Post Hoc)</h3>`;
        h += `<p class="muted">Comparaciones por pares tras ANOVA. Tukey HSD (varianzas iguales) y Games-Howell (varianzas desiguales).</p>`;
        h += `<div id="posthoc-tables"><p class="muted">Calculando…</p></div></div>`;
        if (typeof window !== 'undefined') {
          window.__phValid = validos;
          // Ejecución automática tras el renderizado
          setTimeout(function() {
            try {
              const vv = window.__phValid;
              const cars = [...new Set(vv.map(c => c.CARRERA).filter(v => v != null))].sort();
              const labels = cars.map(c => (DEMO_LABELS.CARRERA && DEMO_LABELS.CARRERA[c]) || c);
              let ph = '';
              ['EYA_TOTAL'].forEach(esc => {
                const groups = cars.map(car => vv.filter(c => c.CARRERA === car).map(c => c[esc]));
                const tk = tukeyHSD(groups, labels);
                ph += renderTukey(tk, esc.replace('_', ' '));
                const gh = gamesHowell(groups, labels);
                ph += renderGamesHowell(gh, esc.replace('_', ' '));
              });
              const el = document.getElementById('posthoc-tables');
              if (el) el.innerHTML = ph;
            } catch (err) {
              const el = document.getElementById('posthoc-tables');
              if (el) el.innerHTML = '<p class="muted">Error: ' + err.message + '</p>';
            }
          }, 100);
        }
      }
    } catch (e) { /* silencioso */ }
  }

  // MANOVA + Clustering + Mediación (Fase 4B) — ejecución automática
  if (typeof manova === 'function') {
    try {
      h += `<div class="sec"><h3>Análisis multivariado (réplica SPSS: GLM / Classify / Mediation)</h3>`;
      h += `<p class="muted" id="multiv-result">Calculando…</p>`;
      h += `<div id="multiv-tables"></div></div>`;
      if (typeof window !== 'undefined') {
        window.__mvValid = validos;
        // Ejecución automática tras el renderizado (sin botón)
        setTimeout(function() {
          try {
            const vv = window.__mvValid;
            const cars = [...new Set(vv.map(c => c.CARRERA).filter(v => v != null))].sort();
            let mh = '';
            // MANOVA: 4 subescalas por carrera
            if (cars.length >= 2) {
              const groups = cars.map(car => vv.filter(c => c.CARRERA === car)
                .map(c => [c.D1_COGNITIVA, c.D2_AFECTIVA, c.D3_CONDUCTUAL, c.D4_IDENTITARIA]));
              const mv = manova(groups, ['D1', 'D2', 'D3', 'D4']);
              if (!mv.error) {
                const prow = (name, s) => ['Carrera', name, f2(s.value), f2(s.F), s.df1, s.df2, s.p < 0.001 ? '< .001' : f2(s.p)];
                mh += spssTable('Multivariate Tests (MANOVA)',
                  ['Efecto', 'Estadístico', 'Valor', 'F', 'gl hip.', 'gl error', 'p'],
                  [prow('Lambda de Wilks', mv.wilks),
                   prow('Traza de Pillai', mv.pillai),
                   prow('Hotelling-Lawley', mv.hotelling),
                   prow('Raíz de Roy', mv.roy)]);
              } else mh += '<p class="muted">MANOVA: ' + mv.error + '</p>';
            }
            // K-means en subescalas
            const Xkm = vv.map(c => [c.D1_COGNITIVA, c.D2_AFECTIVA, c.D3_CONDUCTUAL, c.D4_IDENTITARIA]);
            if (Xkm.length >= 10) {
              const km = kmeans(Xkm, Math.min(3, cars.length || 2));
              mh += spssTable('K-Means Cluster (k=' + km.k + ')',
                ['Cluster', 'n', 'Centroide D1', 'D2', 'D3', 'D4'],
                km.centroids.map((cen, i) => ['Cluster ' + (i + 1), km.sizes[i]].concat(cen.map(f2))));
              mh += '<p class="muted">WCSS = ' + f2(km.wcss) + '. Réplica de Analyze → Classify → K-Means.</p>';
            }
            const mtEl = document.getElementById('multiv-tables');
            if (mtEl) mtEl.innerHTML = mh;
            // Mediación: D1 → D2 → EYA_TOTAL (asíncrona, con progreso)
            const nBoot = vv.length > 2000 ? 200 : 500;
            const resEl = document.getElementById('multiv-result');
            const mx = vv.map(c => c.D1_COGNITIVA), mm = vv.map(c => c.D2_AFECTIVA), my = vv.map(c => c.EYA_TOTAL);
            runMediationAsync(mx, mm, my, nBoot, resEl, function(med) {
              let mh2 = mtEl ? mtEl.innerHTML : '';
              if (!med.error) {
                mh2 += spssTable('Mediation Analysis (D1 → D2 → Total)',
                  ['Efecto', 'Estimación', 'p / IC 95%'],
                  [['Total (c)', f2(med.c), med.cP < 0.001 ? '< .001' : f2(med.cP)],
                   ['Directo (c′)', f2(med.cPrime), med.cPrimeP < 0.001 ? '< .001' : f2(med.cPrimeP)],
                   ['Indirecto (a·b)', f2(med.indirect), 'IC boot [' + f2(med.bootCI[0]) + ', ' + f2(med.bootCI[1]) + ']'],
                   ['Sobel z', f2(med.sobelZ), 'p=' + (med.sobelP < 0.001 ? '< .001' : f2(med.sobelP))]]);
              }
              if (mtEl) mtEl.innerHTML = mh2;
              if (resEl) resEl.textContent = 'Completado';
            });
          } catch (err) {
            const resEl = document.getElementById('multiv-result');
            if (resEl) resEl.textContent = 'Error: ' + err.message;
          }
        }, 150);
      }
    } catch (e) { /* silencioso */ }
  }

  // Correlaciones inter-escala
  const escKeys = Object.keys(ESCALAS);
  const corrRows = escKeys.map(a =>
    [a.replace('_', ' ')].concat(escKeys.map(b => {
      const r = pearson(validos.map(c => c[a]), validos.map(c => c[b]));
      return isNaN(r) ? '—' : f2(r);
    }))
  );
  h += `<div class="sec"><h3>Correlaciones entre subescalas (Pearson)</h3>` +
    tabla([''].concat(escKeys.map(k => k.split('_')[0])), corrRows) + `</div>`;

  const spearRows = escKeys.map(a =>
    [a.replace('_', ' ')].concat(escKeys.map(b => {
      const rho = spearman(validos.map(c => c[a]), validos.map(c => c[b]));
      return isNaN(rho) ? '—' : f2(rho);
    }))
  );
  h += `<div class="sec"><h3>Correlaciones entre subescalas (Spearman, rangos promedio para empates)</h3>` +
    tabla([''].concat(escKeys.map(k => k.split('_')[0])), spearRows) + `</div>`;

  // Frecuencias demográficas
  ['SEXO', 'CARRERA', 'ANO_ACADEMICO', 'USO_IA_FREQ'].forEach(d => {
    const fr = {};
    validos.forEach(c => { const v = c[d]; if (v != null) fr[v] = (fr[v] || 0) + 1; });
    const rows = Object.keys(fr).sort().map(v => {
      const lab = (DEMO_LABELS[d] && DEMO_LABELS[d][v]) || v;
      return [lab, fr[v], f2(fr[v] / nValidos * 100) + '%'];
    });
    if (rows.length) h += `<div class="sec"><h3>${DEMO_NAMES[d]}</h3>` + tabla(['Categoría', 'n', '%'], rows) + `</div>`;
  });

  // Edad
  const edades = validos.map(c => c.EDAD).filter(v => v != null);
  if (edades.length) {
    h += `<div class="sec"><h3>Edad</h3>` +
      tabla(['n', 'Media', 'DE', 'Mín', 'Máx'],
        [[edades.length, f2(mean(edades)), f2(sd(edades)), Math.min(...edades), Math.max(...edades)]]) + `</div>`;
  }

  document.getElementById('p-out').innerHTML = h;
  document.getElementById('p-title').textContent = `Base procesada · n = ${nValidos} válidos`;
  // Gráficos y gestión diferidos para no bloquear el scroll inicial
  if (typeof renderGestionGraficos === 'function') {
    setTimeout(function() {
      try { renderGestionGraficos(validos); } catch (e) { /* silencioso */ }
    }, 400);
  }
}

/* ---------- exportaciones ---------- */

// ===== Generador .docx mínimo (JS puro, sin dependencias) =====
// Crea un .docx válido con entradas ZIP STORED (sin compresión)
function crc32(str) {
  const table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c;
    }
    return t;
  })();
  let crc = 0xFFFFFFFF;
  const bytes = new TextEncoder().encode(str);
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
function buildDocx(files) {
  // files: [{name, content}]
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const dataBytes = enc.encode(f.content);
    const crc = crc32(f.content);
    // Local file header
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0, true);
    lh.setUint16(8, 0, true); // stored
    lh.setUint16(10, 0, true); lh.setUint16(12, 0, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, dataBytes.length, true);
    lh.setUint32(22, dataBytes.length, true);
    lh.setUint16(26, nameBytes.length, true);
    lh.setUint16(28, 0, true);
    chunks.push(new Uint8Array(lh.buffer), nameBytes, dataBytes);
    central.push({ name: nameBytes, crc, size: dataBytes.length, offset });
    offset += 30 + nameBytes.length + dataBytes.length;
  }
  const cdStart = offset;
  for (const e of central) {
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
    ch.setUint16(8, 0, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, 0, true); ch.setUint16(14, 0, true);
    ch.setUint32(16, e.crc, true);
    ch.setUint32(20, e.size, true); ch.setUint32(24, e.size, true);
    ch.setUint16(28, e.name.length, true);
    ch.setUint16(30, 0, true); ch.setUint16(32, 0, true);
    ch.setUint16(34, 0, true); ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true);
    ch.setUint32(42, e.offset, true);
    chunks.push(new Uint8Array(ch.buffer), e.name);
    offset += 46 + e.name.length;
  }
  const cdSize = offset - cdStart;
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(4, 0, true); eocd.setUint16(6, 0, true);
  eocd.setUint16(8, central.length, true); eocd.setUint16(10, central.length, true);
  eocd.setUint32(12, cdSize, true); eocd.setUint32(16, cdStart, true);
  eocd.setUint16(20, 0, true);
  chunks.push(new Uint8Array(eocd.buffer));
  const total = chunks.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const ch of chunks) { out.set(ch, pos); pos += ch.length; }
  return out;
}

// ===== Cargador dinámico de librerías de informes =====
async function loadLib(url, globalName) {
  if (window[globalName]) return window[globalName];
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = url; s.onload = res; s.onerror = () => rej(new Error('No se pudo cargar ' + url));
    document.head.appendChild(s);
  });
  return window[globalName];
}
async function ensurePdfMake() {
  if (!window.pdfMake) {
    await loadLib('https://cdn.jsdelivr.net/npm/pdfmake@0.2.18/build/pdfmake.min.js', 'pdfMake');
    await loadLib('https://cdn.jsdelivr.net/npm/pdfmake@0.2.18/build/vfs_fonts.js', 'pdfMake');
  }
  return window.pdfMake;
}
async function ensureDocx() {
  if (!window.docx) {
    await loadLib('https://cdn.jsdelivr.net/npm/docx@9.5.1/dist/index.iife.js', 'docx');
  }
  return window.docx;
}


// ===== Generador PDF profesional (pdfmake) =====
async function generarPDFProfesional() {
  const btn = document.getElementById('btn-pdf');
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Generando PDF…'; }
  try {
    const pdfMake = await ensurePdfMake();
    // Esperar secciones asíncronas
    await esperarAnalisis();
    const host = document.getElementById('p-out');
    const title = document.getElementById('p-title').textContent;
    
    const SLATE = '#1E293B', BLUE = '#2563EB', LIGHT = '#F8FAFC', GRAY = '#64748B';
    
    const content = [
      // Portada
      { text: 'INFORME EYA-28', style: 'portada', margin: [0, 60, 0, 8] },
      { text: 'Escala del Yo Algorítmico', style: 'subportada', margin: [0, 0, 0, 20] },
      { text: title, style: 'titulo2', margin: [0, 0, 0, 8] },
      { text: 'Generado: ' + new Date().toLocaleString('es-ES'), style: 'muted', margin: [0, 0, 0, 4] },
      { text: 'Universidad Central "Marta Abreu" de Las Villas · Carrera de Psicología', style: 'muted', margin: [0, 0, 0, 30] },
      { text: '', pageBreak: 'after' },
    ];
    
    // Recorrer secciones
    host.querySelectorAll('.sec').forEach(sec => {
      const h3 = sec.querySelector('h3');
      if (h3) {
        content.push({ text: h3.textContent.trim(), style: 'seccion', margin: [0, 16, 0, 8] });
      }
      sec.querySelectorAll(':scope > h4').forEach(h4 => {
        content.push({ text: h4.textContent.trim(), style: 'subseccion', margin: [0, 10, 0, 4] });
      });
      sec.querySelectorAll(':scope > p').forEach(p => {
        const t = p.textContent.trim();
        if (t && !t.includes('Calculando') && !t.includes('Entrenando')) {
          content.push({ text: t, style: 'parrafo', margin: [0, 2, 0, 4] });
        }
      });
      // Tablas con pdfmake (cabeceras repetidas, filas no partibles)
      sec.querySelectorAll(':scope table').forEach(tbl => {
        const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
          Array.from(tr.querySelectorAll('th,td')).map(td => td.textContent.trim()));
        if (!rows.length) return;
        const headerRow = rows[0].map(h => ({ text: h, style: 'th' }));
        const bodyRows = rows.slice(1).map(r => r.map(cell => ({ text: cell, style: 'td' })));
        content.push({
          table: { headerRows: 1, widths: Array(rows[0].length).fill('*'), body: [headerRow, ...bodyRows] },
          layout: {
            fillColor: (ri) => ri === 0 ? SLATE : (ri % 2 === 0 ? LIGHT : null),
            hLineColor: () => '#94A3B8', vLineColor: () => '#94A3B8',
          },
          margin: [0, 8, 0, 12],
        });
      });
    });
    
    const docDef = {
      content,
      styles: {
        portada: { fontSize: 28, bold: true, color: SLATE, alignment: 'center' },
        subportada: { fontSize: 16, color: BLUE, alignment: 'center' },
        titulo2: { fontSize: 13, bold: true, color: SLATE, alignment: 'center' },
        muted: { fontSize: 9, color: GRAY, alignment: 'center' },
        seccion: { fontSize: 14, bold: true, color: '#FFFFFF', background: BLUE, margin: [0,0,0,0] },
        subseccion: { fontSize: 12, bold: true, color: BLUE },
        parrafo: { fontSize: 10, color: SLATE },
        th: { fontSize: 9, bold: true, color: '#FFFFFF' },
        td: { fontSize: 9, color: SLATE },
      },
      defaultStyle: { font: 'Roboto' },
      footer: (cp, pc) => ({ text: `Página ${cp} de ${pc} · EYA-28`, alignment: 'center', fontSize: 8, color: GRAY, margin: [0, 10, 0, 0] }),
    };
    pdfMake.createPdf(docDef).download('informe-eya28.pdf');
  } catch (e) {
    mostrarAviso('error', 'Error al generar PDF', e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}
// Barrera asíncrona: espera MLP, post-hoc, MANOVA
async function esperarAnalisis() {
  for (let i = 0; i < 45; i++) {
    const mlp = document.getElementById('mlp-status');
    const ph = document.getElementById('posthoc-tables');
    const mv = document.getElementById('multiv-result');
    const cfa = document.getElementById('cfa-result');
    const done = (!mlp || !mlp.textContent.includes('Entrenando'))
      && (!ph || !ph.textContent.includes('Calculando'))
      && (!mv || !mv.textContent.includes('Calculando'))
      && (!cfa || cfa.textContent.trim().length > 20);
    if (done) return;
    await new Promise(r => setTimeout(r, 1000));
  }
}


// ===== Generador Word profesional (librería docx) =====
async function generarWordProfesional() {
  const btn = document.getElementById('btn-word');
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Generando Word…'; }
  try {
    const DX = await ensureDocx();
    await esperarAnalisis();
    const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
            HeadingLevel, AlignmentType, ShadingType, WidthType } = DX;
    const host = document.getElementById('p-out');
    const title = document.getElementById('p-title').textContent;
    
    const children = [
      new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: 'INFORME EYA-28', bold: true, color: '1E293B', size: 56 })] }),
      new Paragraph({ alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: 'Escala del Yo Algorítmico', color: '2563EB', size: 28 })] }),
      new Paragraph({ alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: title, bold: true, size: 22 })] }),
      new Paragraph({ alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: 'Generado: ' + new Date().toLocaleString('es-ES'), color: '64748B', size: 18 })] }),
      new Paragraph({ alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: 'Universidad Central "Marta Abreu" de Las Villas · Psicología', color: '64748B', size: 18 })] }),
    ];
    
    host.querySelectorAll('.sec').forEach(sec => {
      const h3 = sec.querySelector('h3');
      if (h3) {
        children.push(new Paragraph({ heading: HeadingLevel.HEADING_1,
          children: [new TextRun({ text: h3.textContent.trim(), bold: true, color: 'FFFFFF', size: 26 })],
          shading: { type: ShadingType.CLEAR, fill: '2563EB' },
        }));
      }
      sec.querySelectorAll(':scope > h4').forEach(h4 => {
        children.push(new Paragraph({ heading: HeadingLevel.HEADING_2,
          children: [new TextRun({ text: h4.textContent.trim(), bold: true, color: '2563EB', size: 24 })] }));
      });
      sec.querySelectorAll(':scope > p').forEach(p => {
        const t = p.textContent.trim();
        if (t && !t.includes('Calculando') && !t.includes('Entrenando')) {
          children.push(new Paragraph({ children: [new TextRun({ text: t, size: 20 })] }));
        }
      });
      sec.querySelectorAll(':scope table').forEach(tbl => {
        const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
          Array.from(tr.querySelectorAll('th,td')).map(td => td.textContent.trim()));
        if (!rows.length) return;
        const tableRows = rows.map((r, ri) => new TableRow({
          cantSplit: true,
          tableHeader: ri === 0,
          children: r.map(cell => new TableCell({
            shading: { type: ShadingType.CLEAR, fill: ri === 0 ? '1E293B' : (ri % 2 === 0 ? 'F8FAFC' : 'FFFFFF') },
            children: [new Paragraph({ children: [
              new TextRun({ text: cell, bold: ri === 0, color: ri === 0 ? 'FFFFFF' : '1E293B', size: 18 })
            ]})],
          })),
        }));
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: tableRows }));
      });
    });
    
    const doc = new Document({ sections: [{ children }] });
    const blob = await Packer.toBlob(doc);
    descargar('informe-eya28.docx', blob, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  } catch (e) {
    mostrarAviso('error', 'Error al generar Word', e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}

function generarDocx(rows, title) {
  const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  // Paleta profesional: Slate 800 #1E293B, Royal Blue #2563EB, Slate 50 #F8FAFC
  let body = `<w:p><w:pPr><w:shd w:fill="EFF6FF" w:val="clear"/><w:spacing w:after="240"/></w:pPr>`
    + `<w:r><w:rPr><w:b/><w:color w:val="1E293B"/><w:sz w:val="44"/></w:rPr><w:t>${esc(title)}</w:t></w:r></w:p>`;
  body += `<w:p><w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="20"/></w:rPr><w:t>Universidad Central "Marta Abreu" de Las Villas · Psicología</w:t></w:r></w:p>`;
  body += `<w:p><w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="20"/></w:rPr><w:t>Generado: ${new Date().toLocaleString('es-ES')}</w:t></w:r></w:p>`;
  for (const sec of rows) {
    // Título de sección con color
    body += `<w:p><w:pPr><w:shd w:fill="1E293B" w:val="clear"/><w:spacing w:before="240" w:after="120"/>`
      + `<w:pBdr><w:bottom w:val="single" w:sz="12" w:color="2563EB"/></w:pBdr></w:pPr>`
      + `<w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/><w:sz w:val="28"/></w:rPr><w:t>${esc(sec.seccion)}</w:t></w:r></w:p>`;
    // Detectar si es tabla (múltiples columnas) o párrafos
    const esTabla = sec.filas.length > 1 && sec.filas[0].length > 1;
    if (esTabla) {
      body += `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>`
        + `<w:top w:val="single" w:sz="4" w:color="94A3B8"/><w:left w:val="single" w:sz="4" w:color="94A3B8"/>`
        + `<w:bottom w:val="single" w:sz="4" w:color="94A3B8"/><w:right w:val="single" w:sz="4" w:color="94A3B8"/>`
        + `<w:insideH w:val="single" w:sz="4" w:color="94A3B8"/><w:insideV w:val="single" w:sz="4" w:color="94A3B8"/>`
        + `</w:tblBorders></w:tblPr>`;
      sec.filas.forEach((fila, ri) => {
        // w:cantSplit evita que la fila se parta entre páginas
        body += '<w:tr><w:trPr><w:cantSplit/></w:trPr>';
        fila.forEach((celda, ci) => {
          const esCabecera = ri === 0;
          const bg = esCabecera ? '1E293B' : (ri % 2 === 0 ? 'F8FAFC' : 'FFFFFF');
          const color = esCabecera ? 'FFFFFF' : '1E293B';
          const bold = esCabecera ? '<w:b/>' : '';
          body += `<w:tc><w:tcPr><w:shd w:fill="${bg}" w:val="clear"/></w:tcPr>`
            + `<w:p><w:r><w:rPr>${bold}<w:color w:val="${color}"/><w:sz w:val="20"/></w:rPr>`
            + `<w:t>${esc(celda)}</w:t></w:r></w:p></w:tc>`;
        });
        body += '</w:tr>';
      });
      body += '</w:tbl>';
    } else {
      // Párrafos
      for (const fila of sec.filas) {
        const t = fila[0] || '';
        if (t) body += `<w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>${esc(t)}</w:t></w:r></w:p>`;
      }
    }
  }
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`;
  const ctXml = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  return buildDocx([
    { name: '[Content_Types].xml', content: ctXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'word/document.xml', content: docXml }
  ]);
}

function descargar(nombre, contenido, tipo) {
  const blob = contenido instanceof Blob ? contenido : new Blob([contenido], { type: tipo });
  const reader = new FileReader();
  reader.onload = function() {
    const a = document.createElement('a');
    a.href = reader.result;
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { if (a.parentNode) document.body.removeChild(a); }, 4000);
  };
  reader.readAsDataURL(blob);
}

function obtenerCSVLimpio() {
  if (!DB || !DB.validos) return '';
  const cols = ['ID_SUJETO', 'EDAD', 'SEXO', 'CARRERA', 'ANO_ACADEMICO', 'USO_IA_FREQ',
    ...ITEMS, ...INVERTIDOS_EFECTIVOS.map(it => it + '_R'), 'D1_COGNITIVA', 'D2_AFECTIVA', 'D3_CONDUCTUAL',
    'D4_IDENTITARIA', 'EYA_TOTAL', 'RT_TOTAL_MS', 'FLAG_RAPIDEZ'];
  if (HAS_IMC) cols.push('IMC_CONTROL');
  cols.push('CALIDAD_OK');
  const lines = [cols.join(',')];
  DB.validos.forEach(c => lines.push(cols.map(k => c[k] == null ? '' : c[k]).join(',')));
  return '﻿' + lines.join('\n');
}

function generarSPS() {
  if (!DB) { mostrarAviso('warn', 'Sin datos', 'Procesa primero una base de datos para generar la sintaxis.'); return; }
  try {
  let s = `* ============================================================.\n` +
    `* EYA-28 · Sintaxis SPSS completa — réplica de las 25 secciones.\n` +
    `* Generada automáticamente por el panel del investigador.\n` +
    `* n válido = ${DB.nValidos} de ${DB.total} casos importados.\n` +
    `* Para ejecutar: Ctrl+A (seleccionar todo), Ctrl+R (ejecutar).\n` +
    `* O doble clic en ejecutar_eya28.bat para modo automático.\n` +
    `* ============================================================.\n\n`;
  s += `* --- 1. Carga de datos ---.\n` +
    `GET DATA /TYPE=TXT\n  /FILE='eya28_limpio.csv'\n  /DELIMITERS=","\n  /QUALIFIER='"'\n  /FIRSTCASE=2\n  /VARIABLES=\n    ID_SUJETO A20 EDAD F2.0 SEXO F1.0 CARRERA A40 ANO_ACADEMICO F1.0 USO_IA_FREQ F1.0\n`;
  ITEMS.forEach(it => { s += `    ${it} F1.0\n`; });
  s += `    ${INVERTIDOS_EFECTIVOS.map(it => it + '_R F1.0').join(' ')}\n    D1_COGNITIVA F2.0 D2_AFECTIVA F2.0 D3_CONDUCTUAL F2.0 D4_IDENTITARIA F2.0 EYA_TOTAL F3.0\n` +
    `    RT_TOTAL_MS F10.0 FLAG_RAPIDEZ F1.0 IMC_CONTROL F1.0 CALIDAD_OK F1.0\n  .\nCACHE.\nEXECUTE.\n\n`;
  s += `* --- 2. Etiquetas de valor ---.\n` +
    `VALUE LABELS\n  SEXO 1 'Masculino' 2 'Femenino'\n` +
    `  /USO_IA_FREQ 1 'Rara vez/Nunca' 2 '1-2 veces/sem' 3 '3-4 veces/sem' 4 '5+ veces/sem'\n` +
    `  /${ITEMS.join(' ')} 1 'Totalmente en desacuerdo' 2 'En desacuerdo' 3 'Ni de acuerdo ni en desacuerdo' 4 'De acuerdo' 5 'Totalmente de acuerdo'\n` +
    `  /CALIDAD_OK 0 'Excluir' 1 'Incluir'.\nEXECUTE.\n\n`;
  // 3. Descriptivos por subescala
  s += `* --- 3. Descriptivos por subescala ---.\n` +
    `DESCRIPTIVES VARIABLES=D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA EYA_TOTAL\n` +
    `  /STATISTICS=MEAN STDDEV VARIANCE MIN MAX SEMEAN KURTOSIS SKEWNESS.\n\n`;
  // 4. Fiabilidad Alfa de Cronbach
  s += `* --- 4. Fiabilidad: Alfa de Cronbach ---.\n`;
  for (const esc in ESCALAS) {
    s += `RELIABILITY\n  /VARIABLES=${ESCALAS[esc].join(' ')}\n  /SCALE('${esc}') ALL\n  /MODEL=ALPHA\n  /STATISTICS=DESCRIPTIVE CORR\n  /SUMMARY=TOTAL.\n\n`;
  }
  // 5. AFE: KMO, Bartlett, autovalores, Varimax
  s += `* --- 5. Análisis Factorial Exploratorio (KMO, Bartlett, Varimax) ---.\n` +
    (HAS_IMC ? `* Nota: ${ITEMS.find(c => ITEM_BLOCKS[c] === 'IMC')} es ítem de control, excluido del AFE.\n` : ``) +
    `FACTOR\n  /VARIABLES ${ITEMS.filter(it => ITEM_BLOCKS[it] !== 'IMC').join(' ')}\n` +
    `  /MISSING LISTWISE\n  /ANALYSIS ${ITEMS.filter(it => ITEM_BLOCKS[it] !== 'IMC').join(' ')}\n` +
    `  /PRINT INITIAL KMO EXTRACTION ROTATION FSCORE\n` +
    `  /PLOT EIGEN\n` +
    `  /CRITERIA MINEIGEN(1) ITERATE(25)\n` +
    `  /EXTRACTION PC\n` +
    `  /ROTATION VARIMAX\n` +
    `  /METHOD=CORRELATION.\n\n`;
  // 6. Comparaciones por sexo, carrera, Levene
  s += `* --- 6. Comparaciones por sexo y carrera + Levene ---.\n` +
    `* NOTA: CARRERA es texto libre desde 2026-11-07 (A40). Los ONEWAY BY CARRERA requieren recodificar el texto a códigos numéricos antes de ejecutarlos; CROSSTABS y GLM aceptan la variable como texto.\n` +
    `T-TEST GROUPS=SEXO(1 2)\n  /MISSING=ANALYSIS\n  /VARIABLES=EYA_TOTAL D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA\n` +
    `  /CRITERIA=CI(.95).\n\n` +
    `ONEWAY EYA_TOTAL D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA BY CARRERA\n` +
    `  /STATISTICS DESCRIPTIVES HOMOGENEITY\n  /MISSING ANALYSIS.\n\n`;
  // 7. Normalidad
  s += `* --- 7. Pruebas de normalidad ---.\n` +
    `EXAMINE VARIABLES=EYA_TOTAL D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA\n` +
    `  /PLOT BOXPLOT NPPLOT\n  /STATISTICS DESCRIPTIVES\n  /CINTERVAL 95\n  /MISSING LISTWISE.\n\n`;
  // 8. AFC/SEM (requiere AMOS)
  s += `* --- 8. AFC/SEM ---.\n` +
    `* NOTA: El AFC confirmatorio requiere IBM SPSS Amos (módulo separado).\n` +
    `* El panel implementa CFA aproximado; para réplica exacta usar Amos.\n\n`;
  // 9. Correlaciones Pearson y Spearman
  s += `* --- 9. Correlaciones Pearson ---.\n` +
    `CORRELATIONS\n  /VARIABLES=D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA EYA_TOTAL\n` +
    `  /PRINT=TWOTAIL NOSIG\n  /MISSING=PAIRWISE.\n\n` +
    `* --- 10. Correlaciones Spearman ---.\n` +
    `NONPAR CORR\n  /VARIABLES=D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA EYA_TOTAL\n` +
    `  /PRINT=SPEARMAN TWOTAIL NOSIG\n  /MISSING=PAIRWISE.\n\n`;
  // 11. Tablas de contingencia
  s += `* --- 11. Tablas de contingencia ---.\n` +
    `CROSSTABS\n  /TABLES=SEXO BY CARRERA\n  /FORMAT=AVALUE TABLES\n  /STATISTICS=CHISQ PHI\n  /CELLS=COUNT EXPECTED ROW COLUMN TOTAL\n  /COUNT ROUND CELL.\n\n` +
    `CROSSTABS\n  /TABLES=USO_IA_FREQ BY SEXO\n  /FORMAT=AVALUE TABLES\n  /STATISTICS=CHISQ\n  /CELLS=COUNT ROW COLUMN.\n\n`;
  // 12. Post-hoc Tukey y Games-Howell
  s += `* --- 12. Post-hoc: Tukey y Games-Howell ---.\n` +
    `ONEWAY EYA_TOTAL BY CARRERA\n  /STATISTICS DESCRIPTIVES\n  /POSTHOC=TUKEY GH ALPHA(0.05).\n\n` +
    `ONEWAY EYA_TOTAL BY ANO_ACADEMICO\n  /POSTHOC=TUKEY GH ALPHA(0.05).\n\n` +
    `ONEWAY EYA_TOTAL BY USO_IA_FREQ\n  /POSTHOC=TUKEY GH ALPHA(0.05).\n\n`;
  // 13. MANOVA
  s += `* --- 13. MANOVA ---.\n` +
    `GLM D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA BY SEXO CARRERA\n` +
    `  /METHOD=SSTYPE(3)\n  /PRINT=DESCRIPTIVE HOMOGENEITY\n  /CRITERIA=ALPHA(.05)\n  /DESIGN=SEXO CARRERA SEXO*CARRERA.\n\n`;
  // 14. K-Means
  s += `* --- 14. Análisis de conglomerados K-Means ---.\n` +
    `QUICK CLUSTER D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA\n` +
    `  /MISSING=LISTWISE\n  /CRITERIA=CLUSTER(3) MXITER(10) CONVERGE(0)\n` +
    `  /METHOD=KMEANS(NOUPDATE)\n  /SAVE CLUSTER\n` +
    `  /PRINT INITIAL ANOVA.\n\n`;
  // 15. Regresión múltiple
  s += `* --- 15. Regresión lineal múltiple ---.\n` +
    `REGRESSION\n  /MISSING LISTWISE\n  /STATISTICS COEFF OUTS R ANOVA\n` +
    `  /CRITERIA=PIN(.05) POUT(.10)\n  /NOORIGIN\n` +
    `  /DEPENDENT EYA_TOTAL\n  /METHOD=ENTER D1_COGNITIVA D2_AFECTIVA D3_CONDUCTUAL D4_IDENTITARIA EDAD.\n\n`;
  // 16. No paramétricas
  s += `* --- 16. Pruebas no paramétricas ---.\n` +
    `NPAR TESTS\n  /M-W= EYA_TOTAL BY SEXO(1 2)\n  /MISSING ANALYSIS.\n\n` +
    `NPAR TESTS\n  /K-W= EYA_TOTAL BY CARRERA(1 3)\n  /MISSING ANALYSIS.\n\n`;
  // 17. Gráficos
  s += `* --- 17. Gráficos ---.\n` +
    `GRAPH\n  /HISTOGRAM=EYA_TOTAL.\n\n` +
    `GRAPH\n  /BAR(SIMPLE)=COUNT BY CARRERA.\n\n` +
    `GRAPH\n  /SCATTERPLOT(BIVAR)=D1_COGNITIVA WITH D2_AFECTIVA.\n\n` +
    `EXAMINE VARIABLES=EYA_TOTAL BY SEXO\n  /PLOT=BOXPLOT\n  /MISSING=LISTWISE.\n\n`;
  // 18. Filtrado de calidad con triangulación (auditoría psicométrica 2026-10-12)
  s += `* --- 18. Filtrado de calidad: triangulación IMC + speeder + longstring ---.\n` +
    `* NOTA METODOLÓGICA (Ward & Meade 2023; Puente-López et al. 2025):\n` +
    `* No excluir casos solo por fallar el IMC (36% falsos positivos).\n` +
    `* Requiere triangulación: IMC fallido + (speeder O longstring).\n` +
    `* Speeder = más del 20% de ítems bajo 2000ms (Wise & Kong 2005).\n` +
    `* Longstring = 10+ respuestas idénticas consecutivas (Curran 2016).\n` +
    `* --- Calcular proporción de respuestas rápidas ---.\n` +
    `* (Requiere tiempos por ítem en el CSV; si no disponibles, usar FLAG_RAPIDEZ).\n` +
    `FREQUENCIES VARIABLES=IMC_CONTROL FLAG_RAPIDEZ CALIDAD_OK\n` +
    `  /STATISTICS=NONE.\n\n` +
    `* --- Triangulación: marcar casos para revisión (no auto-eliminar) ---.\n` +
    `* El investigador decide la exclusión final tras revisar.\n` +
    `DO IF (IMC_CONTROL = 0 AND FLAG_RAPIDEZ = 1).\n` +
    `  COMPUTE REVISION_CALIDAD = 1.\n` +
    `ELSE.\n` +
    `  COMPUTE REVISION_CALIDAD = 0.\n` +
    `END IF.\n` +
    `VARIABLE LABELS REVISION_CALIDAD 'Requiere revisión: falló IMC + racha rápida'.\n` +
    `VALUE LABELS REVISION_CALIDAD 0 'OK' 1 'Revisar'.\n` +
    `EXECUTE.\n\n` +
    `FREQUENCIES VARIABLES=REVISION_CALIDAD.\n\n`;
  s += `* ============================================================.\n` +
    `* Fin de la sintaxis EYA-28.\n` +
    `* ============================================================.\n`;
  return s;
  } catch (e) {
    mostrarAviso('error', 'Error al generar la sintaxis', e.message);
  }
}

/* ---------- eventos ---------- */
function mostrar(id) {
  document.querySelectorAll('.step').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  window.scrollTo({ top: 0 });
}

async function cargar() {
  const err = document.getElementById('p-err');
  const btn = document.getElementById('btn-procesar');
  const lbl = btn ? btn.querySelector('.btn-label') : null;
  err.hidden = true;
  if (btn) { btn.disabled = true; }
  if (lbl) { lbl.innerHTML = '<span class="spinner" aria-hidden="true"></span> Procesando…'; }
  const prog = document.getElementById('p-progress');
  try {
    await cargarItemSet();
    const file = document.getElementById('csv-file').files[0];
    let text;
    const sourceName = file ? file.name : 'datos_remotos.csv';
    const adapter = window.EYAAdapter;
    const isSav = Boolean(file && /\.sav$/i.test(sourceName));

    if (!file) {
      const url = document.getElementById('csv-url').value.trim();
      if (!url) throw new Error('Pegue la URL del CSV o seleccione un archivo.');
      const r = await fetch(url);
      if (!r.ok) throw new Error('No se pudo descargar el CSV (HTTP ' + r.status + '). Verifique que esté publicado.');
      text = await r.text();
    } else if (!isSav) {
      text = await file.text();
    }

    if (isSav) {
      if (!window.EYASavParser || typeof window.EYASavParser.parseSavFile !== 'function') {
        await new Promise((resolve, reject) => {
          const existing = document.querySelector('script[data-sav-parser="1"]');
          if (existing && window.EYASavParser) { resolve(); return; }
          const s = document.createElement('script');
          s.src = 'panel-sav.js?v=6';
          s.async = true;
          s.dataset.savParser = '1';
          s.onload = () => resolve();
          s.onerror = () => reject(new Error('No se pudo cargar el módulo parser .sav (panel-sav.js).'));
          document.head.appendChild(s);
        });
      }
      if (!window.EYASavParser || typeof window.EYASavParser.parseSavFile !== 'function') {
        throw new Error('El parser de archivos .sav no está disponible.');
      }
      const arrayBuffer = await file.arrayBuffer();
      const savMeta = window.EYASavParser.parseSavFileAsync ? await window.EYASavParser.parseSavFileAsync(arrayBuffer) : window.EYASavParser.parseSavFile(arrayBuffer);
      const rawData = savMeta.inlineRows || [];
      if (rawData.length < 2) {
        throw new Error('El archivo .sav no contiene filas de datos válidas.');
      }
      if (adapter && adapter.isEya28Header(rawData[0])) {
        const strRows = rawData.map(r => r.map(v => (v === null || v === undefined ? '' : String(v))));
        DB = procesar(strRows);
        window.DB = DB;
        render(DB);
      } else {
        DB = adapter.buildUniversalDataset(rawData, savMeta, sourceName);
        window.DB = DB;
        adapter.renderUniversal(DB);
      }
    } else if (adapter && adapter.isSpsContent(sourceName, text)) {
      const spsMeta = adapter.parseSps(text);
      const rawData = spsMeta.inlineRows || [];
      if (!rawData.length) {
        throw new Error('El archivo .sps no contiene un bloque BEGIN DATA / END DATA con casos para analizar.');
      }
      const header = spsMeta.varOrder && spsMeta.varOrder.length
        ? spsMeta.varOrder.slice(0, Math.max(spsMeta.varOrder.length, rawData[0].length))
        : rawData[0].map((_, idx) => 'VAR_' + (idx + 1));
      const rowsFromSps = [header].concat(rawData);
      DB = adapter.buildUniversalDataset(rowsFromSps, spsMeta, sourceName);
      window.DB = DB;
      adapter.renderUniversal(DB);
    } else {
      const parsed = adapter ? adapter.parseDelimited(text) : { rows: parseCSV(text), delimiter: ',' };
      const rows = parsed.rows;
      if (rows.length < 2) throw new Error('El archivo no contiene suficientes filas de datos.');
      if (!adapter || adapter.isEya28Header(rows[0])) {
        DB = procesar(rows);
        window.DB = DB;
        render(DB);
      } else {
        DB = adapter.buildUniversalDataset(rows, null, sourceName);
        window.DB = DB;
        adapter.renderUniversal(DB);
      }
    }
    construirNavegador();
    renderHero(DB);
    mostrar('p-results');
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
  } finally {
    if (btn) { btn.disabled = false; }
    if (lbl) { lbl.textContent = 'Procesar datos'; }
  }
}

document.getElementById('btn-procesar').addEventListener('click', cargar);
document.getElementById('btn-demo').addEventListener('click', async () => {
  const err = document.getElementById('p-err');
  err.hidden = true;
  const btn = document.getElementById('btn-demo');
  btn.disabled = true; btn.textContent = 'Cargando demo…';
  try {
    await cargarItemSet();
    const r = await fetch('demo5000.csv');
    if (!r.ok) throw new Error('No se pudo cargar la demo (HTTP ' + r.status + ').');
    let text = await r.text();
    const rows = parseCSV(text);
    text = null; // Liberar memoria del CSV crudo
    DB = procesar(rows);
    window.DB = DB;
    render(DB);
    construirNavegador();
    renderHero(DB);
    mostrar('p-results');
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
  }
  btn.disabled = false; btn.textContent = 'Cargar datos de demostración (n=5000)';
});
document.getElementById('btn-volver').addEventListener('click', () => mostrar('p-load'));
/* ---------- copiar informe completo ---------- */
function buildTextReport() {
  const host = document.getElementById('p-out');
  if (!host) return '';
  const clone = host.cloneNode(true);
  // Convertir tablas a texto alineado
  clone.querySelectorAll('table').forEach(tbl => {
    const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
      Array.from(tr.querySelectorAll('th,td')).map(c => c.textContent.trim()));
    if (!rows.length) return;
    const widths = rows[0].map((_, i) => Math.max(...rows.map(r => (r[i] || '').length)));
    const lines = rows.map((r, ri) => {
      const line = r.map((c, i) => (c || '').padEnd(widths[i])).join(' | ');
      return ri === 0 ? line + '\n' + widths.map(w => '-'.repeat(w)).join('-+-') : line;
    });
    const pre = document.createElement('pre');
    pre.textContent = '\n' + lines.join('\n') + '\n';
    tbl.replaceWith(pre);
  });
  // SVG → descripción
  clone.querySelectorAll('svg').forEach(svg => {
    const p = document.createElement('p');
    p.textContent = '[Gráfico: ' + (svg.querySelector('text') ? svg.querySelector('text').textContent : 'visualización') + ']';
    svg.replaceWith(p);
  });
  let txt = 'INFORME EYA-28 · ' + document.getElementById('p-title').textContent + '\n';
  txt += 'Generado: ' + new Date().toLocaleString('es-ES') + '\n';
  txt += '='.repeat(60) + '\n\n';
  // Recorrer secciones
  clone.querySelectorAll('.sec').forEach(sec => {
    const h3 = sec.querySelector('h3');
    if (h3) txt += '\n## ' + h3.textContent.trim() + '\n' + '-'.repeat(50) + '\n';
    sec.querySelectorAll('h4,p,pre').forEach(el => {
      if (el.closest('table')) return;
      const t = el.textContent.trim();
      if (t) txt += (el.tagName === 'H4' ? '\n### ' : '') + t + '\n';
    });
    txt += '\n';
  });
  return txt.replace(/\n{3,}/g, '\n\n').trim();
}
const _btnCopy = document.getElementById('btn-copy');
if (_btnCopy) {
  _btnCopy.addEventListener('click', async () => {
    const txt = buildTextReport();
    try {
      await navigator.clipboard.writeText(txt);
      _btnCopy.textContent = '¡Copiado!';
    } catch (e) {
      // Fallback para navegadores sin clipboard API
      const ta = document.createElement('textarea');
      ta.value = txt;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); _btnCopy.textContent = '¡Copiado!'; }
      catch (err) { _btnCopy.textContent = 'Error al copiar'; }
      document.body.removeChild(ta);
    }
    setTimeout(() => { _btnCopy.textContent = 'Copiar informe'; }, 2500);
  });
}
/* ---------- descargar PDF (vía impresión) ---------- */
// btn-pdf eliminado del HTML; generarPDFProfesional conservada por compatibilidad
/* ---------- descargar Word (.doc y .docx) — VERSIÓN CON TABLAS ---------- */
function wordHtmlContent() {
  const title = document.getElementById('p-title').textContent;
  const host = document.getElementById('p-out');
  let html = '<style>'
    + 'body{font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#1E293B;line-height:1.5}'
    + 'h1{color:#1E293B;font-size:22pt;border-bottom:3px solid #2563EB;padding-bottom:8px;margin-bottom:4px}'
    + 'h2{color:#1E293B;font-size:14pt;border-bottom:2px solid #2563EB;padding-bottom:4px;margin-top:24px;page-break-after:avoid}'
    + 'h3{color:#2563EB;font-size:12pt;margin-top:16px;page-break-after:avoid}'
    + 'table{border-collapse:collapse;margin:12px 0;width:100%;page-break-inside:avoid}'
    + 'tr{page-break-inside:avoid}'
    + 'th,td{border:1px solid #94A3B8;padding:6px 10px;text-align:left;font-size:10pt}'
    + 'th{background:#1E293B;color:#FFFFFF;font-weight:bold}'
    + 'tr:nth-child(even) td{background:#F8FAFC}'
    + 'p{margin:6px 0}'
    + '.muted{color:#64748B;font-size:10pt}'
    + '.cover{background:#EFF6FF;border:1px solid #2563EB;border-radius:8px;padding:20px;margin:16px 0}'
    + '</style>';
  html += '<div class="cover"><h1>Informe EYA-28 — Escala del Yo Algorítmico</h1>'
    + '<p><strong>' + escXml(title) + '</strong></p>'
    + '<p>Generado: ' + new Date().toLocaleString('es-ES') + '</p>'
    + '<p class="muted">Universidad Central "Marta Abreu" de Las Villas · Carrera de Psicología</p></div>';

  // Recorrer secciones directamente (sin clonar todo el DOM)
  host.querySelectorAll('.sec').forEach(sec => {
    const h3 = sec.querySelector('h3');
    if (h3) html += '<h2>' + escXml(h3.textContent.trim()) + '</h2>';
    sec.querySelectorAll(':scope > h4, :scope > p').forEach(el => {
      const t = el.textContent.trim();
      if (!t) return;
      if (el.tagName === 'H4') html += '<h3>' + escXml(t) + '</h3>';
      else html += '<p>' + escXml(t) + '</p>';
    });
    // Tablas: copiar estructura real
    sec.querySelectorAll(':scope table').forEach(tbl => {
      html += '<table>';
      tbl.querySelectorAll('tr').forEach((tr, ri) => {
        html += '<tr>';
        tr.querySelectorAll('th,td').forEach(cell => {
          const tag = cell.tagName.toLowerCase();
          html += `<${tag}>${escXml(cell.textContent.trim())}</${tag}>`;
        });
        html += '</tr>';
      });
      html += '</table>';
    });
  });
  return html;
}
// ZIP mínimo (almacenado, sin compresión) para .docx
// crc32 duplicada eliminada (se conserva la definición principal)
function zipStore(files) {
  // files: [[nombre, Uint8Array|string],...] → Uint8Array del ZIP
  const enc = new TextEncoder();
  let offset = 0;
  const central = [];
  const parts = [];
  const w16 = v => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; };
  const w32 = v => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, true); return b; };
  files.forEach(([name, data]) => {
    const nb = enc.encode(name);
    const db = typeof data === 'string' ? enc.encode(data) : data;
    const crc = crc32(db);
    const lh = new Uint8Array(30);
    lh.set([0x50, 0x4B, 0x03, 0x04]); lh.set(w16(20), 4); lh.set(w16(0), 8);
    lh.set(w32(crc), 14); lh.set(w32(db.length), 18); lh.set(w32(db.length), 22);
    lh.set(w16(nb.length), 26); lh.set(w16(0), 28);
    parts.push(lh, nb, db);
    central.push({ nb, crc, len: db.length, offset });
    offset += 30 + nb.length + db.length;
  });
  const cdStart = offset;
  let cdSize = 0;
  central.forEach(c => {
    const ch = new Uint8Array(46);
    ch.set([0x50, 0x4B, 0x01, 0x02]); ch.set(w16(20), 6); ch.set(w16(20), 8);
    ch.set(w32(c.crc), 16); ch.set(w32(c.len), 20); ch.set(w32(c.len), 24);
    ch.set(w16(c.nb.length), 28); ch.set(w32(c.offset), 42);
    parts.push(ch, c.nb);
    cdSize += 46 + c.nb.length;
  });
  const end = new Uint8Array(22);
  end.set([0x50, 0x4B, 0x05, 0x06]); end.set(w16(central.length), 8); end.set(w16(central.length), 10);
  end.set(w32(cdSize), 12); end.set(w32(cdStart), 16);
  parts.push(end);
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  parts.forEach(p => { out.set(p, o); o += p.length; });
  return out;
}
function escXml(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function docxCellXml(text, isHeader) {
  const shd = isHeader ? '<w:tcPr><w:shd w:val="clear" w:fill="EFF6FF"/></w:tcPr>' : '';
  const b = isHeader ? '<w:b/>' : '';
  return `<w:tc>${shd}<w:p><w:r>${b}<w:t xml:space="preserve">${escXml(text)}</w:t></w:r></w:p></w:tc>`;
}
function docxTableXml(tbl) {
  const rows = Array.from(tbl.querySelectorAll('tr'));
  if (!rows.length) return '';
  const nCols = Math.max(1, ...rows.map(r => r.querySelectorAll('th,td').length));
  const borderTags = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'];
  let xml = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
    borderTags.map(e => `<w:${e} w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>`).join('') +
    '</w:tblBorders></w:tblPr><w:tblGrid>';
  for (let i = 0; i < nCols; i++) xml += `<w:gridCol w:w="${Math.floor(9000 / nCols)}"/>`;
  xml += '</w:tblGrid>';
  rows.forEach(tr => {
    xml += '<w:tr>';
    tr.querySelectorAll('th,td').forEach(cell => {
      xml += docxCellXml(cell.textContent.trim(), cell.tagName.toLowerCase() === 'th');
    });
    xml += '</w:tr>';
  });
  return xml + '</w:tbl>';
}
function htmlToDocxParagraphs(html) {
  // Convierte el HTML del informe a WordprocessingML preservando
  // secciones, encabezados y TABLAS REALES (w:tbl), en orden de documento.
  const div = document.createElement('div');
  div.innerHTML = html;
  let xml = '';
  const para = (t, bold) => {
    if (!t) return;
    xml += `<w:p><w:r>${bold ? '<w:b/>' : ''}<w:t xml:space="preserve">${escXml(t)}</w:t></w:r></w:p>`;
  };
  div.querySelectorAll('h1,h2,h3,h4,p,table').forEach(el => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'table') {
      // Omitir tablas anidadas (ya incluidas en la exterior)
      if (el.parentElement && el.parentElement.closest('table')) return;
      xml += docxTableXml(el);
      return;
    }
    // Omitir texto que vive dentro de una tabla (ya va en celdas)
    if (el.closest('table')) return;
    const t = el.textContent.trim();
    if (!t) return;
    if (tag === 'h1' || tag === 'h2') para(t, true);
    else if (tag === 'h3' || tag === 'h4') para(t, true);
    else para(t);
  });
  return xml;
}
async function buildDocxBlob() {
  const content = wordHtmlContent();
  const bodyXml = htmlToDocxParagraphs(content);
  const docXml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', docXml]
  ];
  const zip = zipStore(files);
  return new Blob([zip], {type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
}
async function buildDocBlob() {
  const html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8">' + wordHtmlContent() + '</body></html>';
  return new Blob(['\ufeff' + html], {type: 'application/msword;charset=utf-8'});
}
// btn-word/btn-sps eliminados del HTML (el SPS se genera en el informe profesional)

// ===== Envío por correo vía EmailJS =====

// Extrae secciones estructuradas del DOM para el informe profesional
function extraerSecciones() {
  const host = document.getElementById('p-out');
  const secs = [];
  host.querySelectorAll('.sec').forEach(sec => {
    const h3 = sec.querySelector('h3');
    const titulo = h3 ? h3.textContent.trim() : 'Sección';
    const parrafos = [];
    // Párrafos directos
    sec.querySelectorAll(':scope > p').forEach(p => {
      const t = p.textContent.trim();
      if (t && !t.includes('Calculando') && !t.includes('Entrenando')) parrafos.push(t);
    });
    // Subtítulos h4 (ej: "Histograma: EYA_TOTAL") — preservan la estructura
    sec.querySelectorAll(':scope > h4').forEach(h4 => {
      const t = h4.textContent.trim();
      if (t) parrafos.push('__H4__' + t);
    });
    // SVGs (gráficos): marcar presencia para que el generador lo sepa
    const nSvg = sec.querySelectorAll(':scope svg, :scope > div svg').length;
    const tieneGraficos = nSvg > 0;
    // Divs con resultados (CFA, MLP, etc.) - capturar su texto
    sec.querySelectorAll(':scope > div').forEach(dv => {
      if (dv.id === 'cfa-result' || dv.id === 'mlp-result' || dv.id === 'multiv-result' || dv.id === 'posthoc-tables') {
        const t = dv.textContent.trim();
        if (t && !t.includes('Calculando') && !t.includes('Entrenando') && t.length > 10) {
          // Dividir en líneas significativas
          t.split('\n').forEach(line => {
            const lt = line.trim();
            if (lt && lt.length > 5) parrafos.push(lt);
          });
        }
      }
    });
    const tablas = [];
    sec.querySelectorAll('table').forEach(tbl => {
      const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
        Array.from(tr.querySelectorAll('th,td')).map(td => td.textContent.trim()));
      if (rows.length) tablas.push(rows);
    });
    if (parrafos.length || tablas.length || tieneGraficos) secs.push({ titulo, parrafos, tablas, tieneGraficos });
  });
  return secs;
}

// v58: Extracción fiel del informe completo (25 secciones, 32 tablas, 4 gráficos SVG)
// Reproduce la estructura exacta del panel sin reorganizar, filtrar ni deduplicar.
// Basado en auditoría exhaustiva 2026-10-12.
async function extraerInformeFiel() {
  const host = document.getElementById('p-out');
  if (!host) return [];
  const secciones = [];
  const secEls = host.querySelectorAll('.sec');
  let orden = 0;

  // Helper: convertir SVG a PNG base64
  async function svgAImagen(svgEl) {
    try {
      const xml = new XMLSerializer().serializeToString(svgEl);
      const svg64 = btoa(unescape(encodeURIComponent(xml)));
      const img = new Image();
      await new Promise((res, rej) => {
        img.onload = res; img.onerror = rej;
        img.src = 'data:image/svg+xml;base64,' + svg64;
      });
      const canvas = document.createElement('canvas');
      const w = svgEl.viewBox?.baseVal?.width || svgEl.width?.baseVal?.value || 800;
      const h = svgEl.viewBox?.baseVal?.height || svgEl.height?.baseVal?.value || 600;
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.85);
    } catch (e) {
      console.warn('No se pudo convertir SVG:', e);
      return null;
    }
  }

  for (const sec of secEls) {
    orden++;
    const h3 = sec.querySelector(':scope > h3');
    const titulo = h3 ? h3.textContent.trim() : ('Sección ' + orden);
    const bloques = [];

    // Recorrer hijos directos en orden para preservar la secuencia
    for (const child of sec.children) {
      const tag = child.tagName;
      if (tag === 'H3') continue; // Ya capturado como título
      if (tag === 'H4') {
        bloques.push({ tipo: 'subtitulo', texto: child.textContent.trim() });
      } else if (tag === 'P') {
        const t = child.textContent.trim();
        // No filtrar: capturar todo excepto placeholders de carga
        if (t && !t.match(/^Calculando…?$/) && !t.match(/^Entrenando…?$/)) {
          bloques.push({ tipo: 'parrafo', texto: t });
        }
      } else if (tag === 'TABLE') {
        const rows = Array.from(child.querySelectorAll('tr')).map(tr =>
          Array.from(tr.querySelectorAll('th,td')).map(td => td.textContent.trim()));
        if (rows.length) {
          // Buscar caption: h4 o texto precedente
          let caption = '';
          let prev = child.previousElementSibling;
          while (prev && !caption) {
            if (prev.tagName === 'H4') caption = prev.textContent.trim();
            else if (prev.tagName === 'P' && prev.textContent.trim().length > 0 &&
                     prev.textContent.trim().length < 200) caption = prev.textContent.trim();
            prev = prev.previousElementSibling;
            if (prev && prev.tagName === 'H3') break;
          }
          bloques.push({ tipo: 'tabla', caption: caption,
            columnas: rows[0], filas: rows.slice(1) });
        }
      } else if (tag === 'DIV') {
        // Divs especiales con resultados (cfa, mlp, multiv, posthoc)
        const id = child.id || '';
        if (['cfa-result', 'mlp-result', 'multiv-result', 'posthoc-tables', 'multiv-tables'].includes(id)) {
          const t = child.textContent.trim();
          if (t && t.length > 10) {
            // Si contiene tablas, extraerlas también
            const tbls = child.querySelectorAll('table');
            if (tbls.length) {
              // Texto introductorio
              const txtNodes = [];
              for (const n of child.childNodes) {
                if (n.nodeType === 3 && n.textContent.trim()) txtNodes.push(n.textContent.trim());
                else if (n.nodeType === 1 && n.tagName === 'P' && n.textContent.trim()) txtNodes.push(n.textContent.trim());
              }
              if (txtNodes.length) bloques.push({ tipo: 'parrafo', texto: txtNodes.join(' ') });
              tbls.forEach(tbl => {
                const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
                  Array.from(tr.querySelectorAll('th,td')).map(td => td.textContent.trim()));
                if (rows.length) bloques.push({ tipo: 'tabla', caption: '',
                  columnas: rows[0], filas: rows.slice(1) });
              });
            } else {
              bloques.push({ tipo: 'parrafo', texto: t });
            }
          }
        } else {
          // Div genérico: buscar tablas y SVGs dentro
          const tbls = child.querySelectorAll(':scope > table');
          tbls.forEach(tbl => {
            const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
              Array.from(tr.querySelectorAll('th,td')).map(td => td.textContent.trim()));
            if (rows.length) bloques.push({ tipo: 'tabla', caption: '',
              columnas: rows[0], filas: rows.slice(1) });
          });
          // Párrafos dentro del div
          child.querySelectorAll(':scope > p').forEach(p => {
            const t = p.textContent.trim();
            if (t && t.length > 5 && !t.match(/^Calculando…?$/)) bloques.push({ tipo: 'parrafo', texto: t });
          });
          // SVGs dentro del div (gráficos) — capturar inline con su h4 previo
          const divSvgs = child.querySelectorAll('svg');
          for (const svg of divSvgs) {
            // El título es el último h4 capturado como subtitulo
            let gTitulo = '';
            for (let i = bloques.length - 1; i >= 0; i--) {
              if (bloques[i].tipo === 'subtitulo') {
                gTitulo = bloques[i].texto;
                break;
              }
            }
            const imgData = await svgAImagen(svg);
            // No duplicar título: el subtitulo ya está en bloques, usar título vacío
            if (imgData) bloques.push({ tipo: 'grafico', titulo: '', imagen: imgData });
          }
        }
      }
    }

    // (SVGs capturados inline en el loop principal para preservar orden)

    // Solo incluir secciones con contenido
    if (bloques.length > 0) {
      secciones.push({ orden: orden, titulo: titulo, bloques: bloques });
    }
  }
  console.log('Informe fiel extraído: ' + secciones.length + ' secciones');
  return secciones;
}

// Solicita el informe profesional generado por el asistente
// Captura cada sección de resultados como imagen PNG (base64)
// para réplica pixel-perfect en el informe.
async function capturarSeccionesImagen() {
  if (typeof html2canvas === 'undefined') {
    console.warn('html2canvas no disponible');
    return [];
  }
  const imagenes = [];
  // Estrategia 1: capturar el contenedor completo de resultados
  const contenedor = document.getElementById('resultados') ||
                     document.querySelector('.resultados') ||
                     document.getElementById('main-content') ||
                     document.querySelector('main');
  if (!contenedor) {
    console.warn('No se encontró contenedor de resultados');
    return [];
  }

  // Primero intentar capturar secciones individuales
  const secciones = contenedor.querySelectorAll('.card, .seccion, section, .result-block, [data-seccion]');
  let elementos = secciones.length >= 3 ? Array.from(secciones) : [contenedor];

  // Si hay muy pocas secciones, capturar el contenedor completo por partes
  // (dividir en bloques de ~2000px de alto)
  if (elementos.length < 3) {
    const alturaTotal = contenedor.scrollHeight;
    const alturaBloque = 2000;
    const numBloques = Math.ceil(alturaTotal / alturaBloque);
    elementos = [];
    // Crear divs temporales para cada bloque no es trivial con html2canvas
    // En su lugar, capturamos el contenedor completo (html2canvas lo maneja)
    elementos = [contenedor];
  }

  for (let i = 0; i < elementos.length; i++) {
    const el = elementos[i];
    // Solo omitir elementos realmente vacíos (< 30px)
    if (el.offsetHeight < 30) continue;
    try {
      const canvas = await html2canvas(el, {
        scale: 1.2,  // Reducir escala para imágenes más manejables
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff',
        windowWidth: el.scrollWidth,
        windowHeight: el.scrollHeight
      });
      // JPEG calidad 0.8
      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      // Límite más generoso: 1.2MB por imagen (el Worker soporta hasta ~5MB total)
      if (dataUrl.length < 1200000) {
        let titulo = 'Sección ' + (i+1);
        const h = el.querySelector('h1,h2,h3');
        if (h && h.textContent.trim()) {
          titulo = h.textContent.trim().substring(0, 80);
        }
        imagenes.push({ indice: i, titulo: titulo, data: dataUrl });
      } else {
        console.warn('Imagen ' + i + ' demasiado grande (' + Math.round(dataUrl.length/1024) + 'KB), omitida');
      }
    } catch (e) {
      console.warn('Error capturando sección ' + i + ':', e);
    }
    await new Promise(r => setTimeout(r, 100));
  }

  // Si solo se capturó 1 imagen y es el contenedor completo, está bien
  // (el procesador la dividirá por páginas)
  console.log('Capturas realizadas: ' + imagenes.length);
  return imagenes;
}

async function solicitarInformePro() {
  if (!DB) { mostrarAviso('warn', 'Sin datos', 'Procesa primero una base de datos.'); return; }
  if (!REPORT_BACKEND_URL) {
    mostrarAviso('warn', 'Envío por correo no configurado', 'Usa los botones locales para descargar PDF, Word (.docx), Excel (.xlsx), CSV limpio y sintaxis (.sps) directamente en el navegador. Para reactivar el envío por correo, configura window.MUSE_REPORT_ENDPOINT hacia tu backend sin exponer credenciales en el frontend.');
    return;
  }
  const email = await new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;';
    ov.innerHTML = '<div style="background:#fff;padding:24px;border-radius:12px;max-width:90vw;width:400px;">'
      + '<h3 style="margin:0 0 12px">Enviar informe por correo</h3>'
      + '<p style="margin:0 0 12px;color:#666;font-size:14px">Envía los resultados al endpoint HTTPS configurado de Muse Superior (sin credenciales expuestas en el navegador).</p>'
      + '<label style="font-size:13px;color:#666">Correo principal:</label>'
      + '<input id="email1" type="email" placeholder="investigador@ejemplo.com" style="width:100%;padding:10px;border:1px solid #ccc;border-radius:8px;margin:6px 0 12px;box-sizing:border-box;">'
      + '<label style="font-size:13px;color:#666">Correo adicional (opcional):</label>'
      + '<input id="email2" type="email" placeholder="colega@ejemplo.com" style="width:100%;padding:10px;border:1px solid #ccc;border-radius:8px;margin:6px 0 12px;box-sizing:border-box;">'
      + '<div style="display:flex;gap:8px;justify-content:flex-end;">'
      + '<button id="sc-cancel" style="padding:10px 16px;border:1px solid #ccc;border-radius:8px;background:#f5f5f5;cursor:pointer;">Cancelar</button>'
      + '<button id="sc-ok" style="padding:10px 16px;border:none;border-radius:8px;background:#B4702A;color:#fff;cursor:pointer;">Enviar</button>'
      + '</div></div>';
    document.body.appendChild(ov);
    ov.querySelector('#sc-cancel').onclick = () => { ov.remove(); resolve(null); };
    ov.querySelector('#sc-ok').onclick = () => {
      const e1 = ov.querySelector('#email1').value.trim();
      const e2 = ov.querySelector('#email2').value.trim();
      ov.remove(); resolve({ e1, e2 });
    };
  });
  if (!email || !email.e1) return;
  const btn = document.getElementById('btn-pro');
  const orig = btn ? btn.textContent : '';
  try {
    if (btn) { btn.disabled = true; btn.textContent = 'Recopilando datos…'; }
    await esperarAnalisis();
    const secs = await extraerInformeFiel();
    const sps = (DB.isUniversal && window.EYAAdapter)
      ? window.EYAAdapter.generarSPSUniversal(DB)
      : generarSPS();
    const payload = {
      action: 'solicitudInforme',
      to: email.e1,
      cc: email.e2 || '',
      meta: { n: DB.nValidos || 0, total: DB.total || 0, isUniversal: Boolean(DB.isUniversal), fecha: new Date().toISOString() },
      secciones: secs,
      sps: sps,
      informe_fiel: true
    };
    const resp = await fetch(REPORT_BACKEND_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await resp.json().catch(() => ({}));
    if (resp.ok && result.ok) {
      mostrarAviso('ok', 'Solicitud enviada', 'El informe fue aceptado por el backend configurado.');
    } else {
      throw new Error('El backend no aceptó la solicitud (HTTP ' + resp.status + ')');
    }
  } catch (e) {
    mostrarAviso('error', 'No se pudo enviar la solicitud', e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = orig; }
  }
}

// Enlace declarativo de botones de exportación local autónoma (lazy-load desde ./vendor/)
(function bindLocalExports() {
  const map = [
    ['btn-export-pdf', () => window.EYAExports && window.EYAExports.exportPdf()],
    ['btn-export-docx', () => window.EYAExports && window.EYAExports.exportDocx()],
    ['btn-export-xlsx', () => window.EYAExports && window.EYAExports.exportXlsx()],
    ['btn-export-csv', () => window.EYAExports && window.EYAExports.exportCleanCsv()],
    ['btn-export-sps', () => window.EYAExports && window.EYAExports.exportSpsSyntax()]
  ];
  map.forEach(([id, fn]) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  });
})();



// Generador .docx simple: usa las secciones extraídas, formato limpio
function generarDocxSimple(secs) {
  const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  let body = '<w:p><w:r><w:rPr><w:b/><w:sz w:val="36"/></w:rPr><w:t>Informe EYA-28</w:t></w:r></w:p>';
  body += '<w:p><w:r><w:rPr><w:sz w:val="20"/><w:color w:val="64748B"/></w:rPr><w:t>Generado: ' + esc(new Date().toLocaleString('es-ES')) + '</w:t></w:r></w:p>';
  for (const s of secs) {
    body += '<w:p><w:pPr><w:shd w:fill="2563EB" w:val="clear"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="FFFFFF"/><w:sz w:val="26"/></w:rPr><w:t>' + esc(s.titulo) + '</w:t></w:r></w:p>';
    for (const p of (s.parrafos || [])) {
      body += '<w:p><w:r><w:t>' + esc(p.substring(0, 500)) + '</w:t></w:r></w:p>';
    }
    for (const tb of (s.tablas || [])) {
      if (!tb.length) continue;
      body += '<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>';
      tb.forEach((row, ri) => {
        body += '<w:tr><w:trPr><w:cantSplit/></w:trPr>';
        row.forEach(cell => {
          const bg = ri === 0 ? '1E293B' : 'FFFFFF';
          const fg = ri === 0 ? 'FFFFFF' : '1E293B';
          body += '<w:tc><w:tcPr><w:shd w:fill="' + bg + '" w:val="clear"/></w:tcPr><w:p><w:r><w:rPr><w:color w:val="' + fg + '"/>' + (ri === 0 ? '<w:b/>' : '') + '</w:rPr><w:t>' + esc(String(cell).substring(0, 200)) + '</w:t></w:r></w:p></w:tc>';
        });
        body += '</w:tr>';
      });
      body += '</w:tbl>';
    }
  }
  const docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '<w:sectPr/></w:body></w:document>';
  const ctXml = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const relsXml = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  return buildDocx([
    { name: '[Content_Types].xml', content: ctXml },
    { name: '_rels/.rels', content: relsXml },
    { name: 'word/document.xml', content: docXml }
  ]);
}



// Extrae la definición del documento PDF para reutilizar en email
function generarPDFDocDef() {
  const host = document.getElementById('p-out');
  const title = document.getElementById('p-title').textContent;
  const SLATE = '#1E293B', BLUE = '#2563EB', LIGHT = '#F8FAFC', GRAY = '#64748B';
  const content = [
    { text: 'INFORME EYA-28', style: 'portada', margin: [0, 60, 0, 8] },
    { text: 'Escala del Yo Algorítmico', style: 'subportada', margin: [0, 0, 0, 20] },
    { text: title, style: 'titulo2', margin: [0, 0, 0, 8] },
    { text: 'Generado: ' + new Date().toLocaleString('es-ES'), style: 'muted', margin: [0, 0, 0, 4] },
    { text: 'Universidad Central "Marta Abreu" de Las Villas · Carrera de Psicología', style: 'muted', margin: [0, 0, 0, 30] },
    { text: '', pageBreak: 'after' },
  ];
  host.querySelectorAll('.sec').forEach(sec => {
    const h3 = sec.querySelector('h3');
    if (h3) content.push({ text: h3.textContent.trim(), style: 'seccion', margin: [0, 16, 0, 8] });
    sec.querySelectorAll(':scope > h4').forEach(h4 => {
      content.push({ text: h4.textContent.trim(), style: 'subseccion', margin: [0, 10, 0, 4] });
    });
    sec.querySelectorAll(':scope > p').forEach(p => {
      const t = p.textContent.trim();
      if (t && !t.includes('Calculando') && !t.includes('Entrenando')) {
        content.push({ text: t, style: 'parrafo', margin: [0, 2, 0, 4] });
      }
    });
    sec.querySelectorAll(':scope table').forEach(tbl => {
      const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
        Array.from(tr.querySelectorAll('th,td')).map(td => td.textContent.trim()));
      if (!rows.length) return;
      const headerRow = rows[0].map(h => ({ text: h, style: 'th' }));
      const bodyRows = rows.slice(1).map(r => r.map(cell => ({ text: cell, style: 'td' })));
      content.push({
        table: { headerRows: 1, widths: Array(rows[0].length).fill('*'), body: [headerRow, ...bodyRows] },
        layout: { fillColor: (ri) => ri === 0 ? SLATE : (ri % 2 === 0 ? LIGHT : null),
          hLineColor: () => '#94A3B8', vLineColor: () => '#94A3B8' },
        margin: [0, 8, 0, 12],
      });
    });
  });
  return {
    content,
    styles: {
      portada: { fontSize: 28, bold: true, color: SLATE, alignment: 'center' },
      subportada: { fontSize: 16, color: BLUE, alignment: 'center' },
      titulo2: { fontSize: 13, bold: true, color: SLATE, alignment: 'center' },
      muted: { fontSize: 9, color: GRAY, alignment: 'center' },
      seccion: { fontSize: 14, bold: true, color: '#FFFFFF', background: BLUE },
      subseccion: { fontSize: 12, bold: true, color: BLUE },
      parrafo: { fontSize: 10, color: SLATE },
      th: { fontSize: 9, bold: true, color: '#FFFFFF' },
      td: { fontSize: 9, color: SLATE },
    },
    defaultStyle: { font: 'Roboto' },
    footer: (cp, pc) => ({ text: `Página ${cp} de ${pc} · EYA-28`, alignment: 'center', fontSize: 8, color: GRAY, margin: [0, 10, 0, 0] }),
  };
}
// Genera el blob DOCX para email
async function generarDocxBlob(DX) {
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
          HeadingLevel, AlignmentType, ShadingType, WidthType } = DX;
  const host = document.getElementById('p-out');
  const title = document.getElementById('p-title').textContent;
  const children = [
    new Paragraph({ heading: HeadingLevel.TITLE, alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: 'INFORME EYA-28', bold: true, color: '1E293B', size: 56 })] }),
    new Paragraph({ alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: 'Escala del Yo Algorítmico', color: '2563EB', size: 28 })] }),
    new Paragraph({ alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: title, bold: true, size: 22 })] }),
    new Paragraph({ alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: 'Generado: ' + new Date().toLocaleString('es-ES'), color: '64748B', size: 18 })] }),
  ];
  host.querySelectorAll('.sec').forEach(sec => {
    const h3 = sec.querySelector('h3');
    if (h3) children.push(new Paragraph({ heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: h3.textContent.trim(), bold: true, color: 'FFFFFF', size: 26 })],
      shading: { type: ShadingType.CLEAR, fill: '2563EB' } }));
    sec.querySelectorAll(':scope > h4').forEach(h4 => {
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_2,
        children: [new TextRun({ text: h4.textContent.trim(), bold: true, color: '2563EB', size: 24 })] }));
    });
    sec.querySelectorAll(':scope > p').forEach(p => {
      const t = p.textContent.trim();
      if (t && !t.includes('Calculando') && !t.includes('Entrenando')) {
        children.push(new Paragraph({ children: [new TextRun({ text: t, size: 20 })] }));
      }
    });
    sec.querySelectorAll(':scope table').forEach(tbl => {
      const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
        Array.from(tr.querySelectorAll('th,td')).map(td => td.textContent.trim()));
      if (!rows.length) return;
      const tableRows = rows.map((r, ri) => new TableRow({
        cantSplit: true, tableHeader: ri === 0,
        children: r.map(cell => new TableCell({
          shading: { type: ShadingType.CLEAR, fill: ri === 0 ? '1E293B' : (ri % 2 === 0 ? 'F8FAFC' : 'FFFFFF') },
          children: [new Paragraph({ children: [
            new TextRun({ text: cell, bold: ri === 0, color: ri === 0 ? 'FFFFFF' : '1E293B', size: 18 })
          ]})],
        })),
      }));
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: tableRows }));
    });
  });
  const doc = new Document({ sections: [{ children }] });
  return await Packer.toBlob(doc);
}

/* ---------- Avisos inline (reemplazan alert) ---------- */
function mostrarAviso(tipo, titulo, mensaje) {
  let host = document.getElementById('aviso-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'aviso-host';
    host.style.cssText = 'position:fixed;top:1rem;left:50%;transform:translateX(-50%);z-index:9999;max-width:min(92vw,480px);width:100%';
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = 'inline-alert ' + (tipo === 'ok' ? 'ok' : tipo === 'warn' ? 'warn' : 'error');
  el.setAttribute('role', 'alert');
  el.innerHTML = '<div><strong></strong><span></span></div>';
  el.querySelector('strong').textContent = titulo;
  el.querySelector('span').textContent = mensaje;
  host.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .4s'; setTimeout(() => el.remove(), 450); }, 6000);
  el.addEventListener('click', () => el.remove());
}

/* ---------- Navegador de secciones ---------- */
function construirNavegador() {
  const lista = document.getElementById('sec-nav-list');
  const contenedor = document.getElementById('p-out');
  if (!lista || !contenedor) return;
  lista.innerHTML = '';
  const secciones = contenedor.querySelectorAll(':scope > .sec');
  secciones.forEach((sec, i) => {
    const h3 = sec.querySelector(':scope > h3');
    if (!h3) return;
    const id = 'sec-' + i;
    sec.id = id;
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = '#' + id;
    // Texto corto: primeras 6 palabras
    const palabras = h3.textContent.trim().split(/\s+/).slice(0, 6).join(' ');
    a.textContent = palabras;
    a.title = h3.textContent.trim();
    a.addEventListener('click', (e) => {
      e.preventDefault();
      document.getElementById(id).scrollIntoView({ behavior: 'smooth', block: 'start' });
      lista.querySelectorAll('a').forEach(x => x.classList.remove('active'));
      a.classList.add('active');
    });
    li.appendChild(a);
    lista.appendChild(li);
  });
  // Resaltar sección visible al hacer scroll (optimizado: solo toca el DOM si cambia)
  let activoId = null;
  const obs = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (en.isIntersecting && en.target.id !== activoId) {
        activoId = en.target.id;
        const prev = lista.querySelector('a.active');
        if (prev) prev.classList.remove('active');
        const link = lista.querySelector('a[href="#' + activoId + '"]');
        if (link) link.classList.add('active');
        break; // Solo procesar el primer cambio por lote
      }
    }
  }, { rootMargin: '-30% 0px -60% 0px', threshold: 0 });
  secciones.forEach(s => obs.observe(s));
}

/* ---------- Hero de muestra ---------- */
function renderHero(db) {
  const wrap = document.getElementById('sample-hero-wrap');
  const hero = document.getElementById('sample-hero');
  if (!wrap || !hero || !db) return;
  const { total, nValidos } = db;
  const excluidos = total - nValidos;
  const pct = total ? Math.round(nValidos / total * 100) : 0;
  hero.innerHTML =
    '<div class="stat-card"><div class="num accent">' + nValidos.toLocaleString('es') + '</div><div class="lbl">Casos válidos</div></div>' +
    '<div class="stat-card"><div class="num">' + total.toLocaleString('es') + '</div><div class="lbl">Importados</div></div>' +
    '<div class="stat-card"><div class="num">' + excluidos.toLocaleString('es') + '</div><div class="lbl">Excluidos</div></div>' +
    '<div class="stat-card"><div class="num">' + pct + '%</div><div class="lbl">Retención</div></div>';
  wrap.hidden = false;
}

/* ---------- Captura HTML íntegro para réplica PDF/DOCX ---------- */
async function capturarHTMLPanel() {
  try {
    // Obtener el CSS actual (con timeout para no bloquear)
    let cssText = '';
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 3000);
      const r = await fetch('styles.css?v=2', { signal: ctl.signal });
      clearTimeout(to);
      if (r.ok) cssText = await r.text();
    } catch (e) { /* sin CSS externo, continuar sin él */ }
    // CSS adicional para impresión
    const printCSS = `
      body{background:#fff !important;padding:2rem !important;}
      #app{max-width:100% !important;}
      .lab-header{border-bottom:3px double #C9BFA8;}
      .sec{break-inside:avoid;box-shadow:none !important;}
      .sec-nav,.card-foot,.lab-footer,.btn{display:none !important;}
      .step{display:block !important;}
    `;
    const host = document.getElementById('p-out');
    const hero = document.getElementById('sample-hero-wrap');
    const titulo = document.getElementById('p-title');
    let bodyHTML = '';
    if (titulo) bodyHTML += '<h1 style="font-family:Georgia,serif;color:#1A2332;margin-bottom:1rem;">' + titulo.textContent + '</h1>';
    if (hero && !hero.hidden) bodyHTML += hero.outerHTML;
    if (host) bodyHTML += host.innerHTML;
    const html = '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">'
      + '<title>Informe EYA-28</title><style>' + cssText + printCSS + '</style></head>'
      + '<body><div id="app"><div class="lab-header"><div class="lab-brand">'
      + '<div class="lab-mark">Ψ</div><div class="lab-titles">'
      + '<p class="kicker">EYA-28 · Escala del Yo Algorítmico · UCLV</p>'
      + '<h1>Informe de resultados</h1></div></div></div>'
      + bodyHTML + '</div></body></html>';
    return html;
  } catch (e) {
    return null;
  }
}
