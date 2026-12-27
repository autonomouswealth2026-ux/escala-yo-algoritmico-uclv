/* EYA-28 · Adaptador universal de entrada (.csv genérico y .sps)
 * Conserva intacto el pipeline EYA-28 (v63) cuando el archivo contiene EYA_01…EYA_28.
 * Para cualquier otro CSV o sintaxis SPSS (.sps), parsea delimitadores, etiquetas,
 * valores perdidos, recodificaciones, subescalas COMPUTE, ítems Likert/numéricos y
 * variables de agrupación para alimentar las mismas funciones estadísticas y gráficas.
 */
'use strict';

(function (global) {
  /* ---------------- Utilidades de parseo ---------------- */
  function stripBom(text) {
    return String(text || '').replace(/^\uFEFF/, '');
  }

  function detectDelimiter(text) {
    const clean = stripBom(text);
    const lines = clean.split(/\r?\n/).filter(l => l.trim().length > 0).slice(0, 10);
    if (!lines.length) return ',';
    const candidates = [',', ';', '\t', '|'];
    let best = ',';
    let bestScore = -1;
    for (const d of candidates) {
      const counts = lines.map(l => {
        let inQ = false, c = 0;
        for (let i = 0; i < l.length; i++) {
          const ch = l[i];
          if (ch === '"') {
            if (inQ && l[i + 1] === '"') i++;
            else inQ = !inQ;
          } else if (!inQ && ch === d) {
            c++;
          }
        }
        return c;
      });
      const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
      if (avg < 1) continue;
      const variance = counts.reduce((a, b) => a + (b - avg) ** 2, 0) / counts.length;
      const consistency = 1 / (1 + variance);
      const score = avg * consistency;
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
    return best;
  }

  function parseDelimited(text, delimiter) {
    const clean = stripBom(text);
    const delim = delimiter || detectDelimiter(clean);
    const rows = [];
    let cur = [''];
    let inQ = false;
    for (let i = 0; i < clean.length; i++) {
      const c = clean[i];
      if (inQ) {
        if (c === '"') {
          if (clean[i + 1] === '"') { cur[cur.length - 1] += '"'; i++; }
          else inQ = false;
        } else {
          cur[cur.length - 1] += c;
        }
      } else if (c === '"') {
        inQ = true;
      } else if (c === delim) {
        cur.push('');
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && clean[i + 1] === '\n') i++;
        rows.push(cur);
        cur = [''];
      } else {
        cur[cur.length - 1] += c;
      }
    }
    if (cur.length > 1 || cur[0] !== '') rows.push(cur);
    return { rows: rows.filter(r => r.some(cell => String(cell).trim() !== '')), delimiter: delim };
  }

  function isSpsContent(filename, text) {
    const name = String(filename || '').toLowerCase();
    if (name.endsWith('.sps')) return true;
    const sample = stripBom(text).slice(0, 6000);
    return /^\s*(DATA\s+LIST|BEGIN\s+DATA|VARIABLE\s+LABELS|VALUE\s+LABELS|MISSING\s+VALUES|RECODE\s+|COMPUTE\s+|GET\s+DATA)/im.test(sample);
  }

  function isEya28Header(headers) {
  if (!Array.isArray(headers) || !headers.length) return false;
  const set = new Set(headers.map(h => String(h || '').trim().toUpperCase()));
  let eyaCount = 0;
  for (let i = 1; i <= 28; i++) {
    if (set.has('EYA_' + String(i).padStart(2, '0'))) eyaCount++;
  }
  const requiredCtrl = ['RT_TOTAL_MS', 'FLAG_RAPIDEZ', 'IMC_CONTROL', 'EDAD', 'SEXO', 'CARRERA', 'ANO_ACADEMICO', 'USO_IA_FREQ'];
  const hasCtrl = requiredCtrl.every(k => set.has(k));
  return eyaCount >= 28 && hasCtrl;
}

  /* ---------------- Normalización y utilidades SPSS ---------------- */
  function expandToRange(tokens, allVars) {
    const out = [];
    const upperAll = allVars.map(v => v.toUpperCase());
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.toUpperCase() === 'TO' && out.length && i + 1 < tokens.length) {
        const startName = out[out.length - 1].toUpperCase();
        const endName = tokens[++i].toUpperCase();
        const si = upperAll.indexOf(startName);
        const ei = upperAll.indexOf(endName);
        if (si !== -1 && ei !== -1 && ei >= si) {
          for (let j = si + 1; j <= ei; j++) out.push(allVars[j]);
          continue;
        }
        const ms = out[out.length - 1].match(/^([A-Za-z_]+?)(\d+)$/);
        const me = tokens[i].match(/^([A-Za-z_]+?)(\d+)$/);
        if (ms && me && ms[1].toUpperCase() === me[1].toUpperCase()) {
          const pad = ms[2].length;
          const a = parseInt(ms[2], 10);
          const b = parseInt(me[2], 10);
          for (let n = a + 1; n <= b; n++) {
            out.push(ms[1] + String(n).padStart(pad, '0'));
          }
          continue;
        }
      }
      out.push(tok);
    }
    return out;
  }

  function tokenizeSpsValues(str) {
    const tokens = [];
    const re = /'(?:''|[^'])*'|"(?:""|[^"])*"|\([^)]*\)|[^\s,]+/g;
    let m;
    while ((m = re.exec(str)) !== null) tokens.push(m[0]);
    return tokens;
  }

  function unquote(s) {
    const t = String(s || '').trim();
    if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
      const q = t[0];
      return t.slice(1, -1).replace(new RegExp(q + q, 'g'), q);
    }
    return t;
  }

  function parseNumericToken(val) {
    const s = String(val == null ? '' : val).trim();
    if (s === '' || s === '.' || /^na$/i.test(s) || /^null$/i.test(s) || /^n\/a$/i.test(s)) return null;
    const normalized = /^-?\d+,\d+$/.test(s) ? s.replace(',', '.') : s;
    const n = Number(normalized);
    return Number.isFinite(n) ? n : NaN;
  }

  function cleanSpsStatements(text) {
    const raw = stripBom(text);
    const lines = raw.split(/\r?\n/);
    const dataBlock = [];
    const cmdLines = [];
    let inData = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!inData && /^\s*BEGIN\s+DATA\s*\.?\s*$/i.test(line)) {
        inData = true;
        continue;
      }
      if (inData) {
        if (/^\s*END\s+DATA\s*\.?\s*$/i.test(line)) {
          inData = false;
        } else if (line.trim() !== '') {
          dataBlock.push(line);
        }
        continue;
      }
      if (/^\s*(\*|COMMENT\b)/i.test(line)) continue;
      cmdLines.push(line);
    }
    // Separar por punto final fuera de comillas
    const joined = cmdLines.join('\n');
    const stmts = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < joined.length; i++) {
      const ch = joined[i];
      if (q) {
        cur += ch;
        if (ch === q) {
          if (joined[i + 1] === q) { cur += joined[i + 1]; i++; }
          else q = null;
        }
      } else if (ch === "'" || ch === '"') {
        q = ch;
        cur += ch;
      } else if (ch === '.') {
        const next = joined[i + 1];
        if (next === undefined || /\s/.test(next)) {
          if (cur.trim()) stmts.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) stmts.push(cur.trim());
    return { stmts, dataBlock };
  }

  function parseSps(text) {
    const { stmts, dataBlock } = cleanSpsStatements(text);
    const meta = {
      sourceType: 'sps',
      varOrder: [],
      varTypes: {},
      varLabels: {},
      valueLabels: {},
      missingValues: {},
      recodes: [],
      computes: [],
      scales: {},
      getDataFile: null,
      delimiter: null,
      firstCase: 2,
      inlineRows: []
    };

    const ensureVar = (name, typeHint) => {
      const clean = String(name || '').trim();
      if (!clean) return null;
      const existing = meta.varOrder.find(v => v.toUpperCase() === clean.toUpperCase());
      if (existing) return existing;
      meta.varOrder.push(clean);
      if (typeHint) meta.varTypes[clean] = typeHint;
      return clean;
    };

    for (const stmt of stmts) {
      // DATA LIST FREE/LIST/TAB
      if (/^DATA\s+LIST\b/i.test(stmt)) {
        const dm = stmt.match(/FREE\s*\(([^)]+)\)/i);
        if (dm) meta.delimiter = unquote(dm[1]) || ',';
        else if (/\/TAB\b|\bLIST\s+TAB\b/i.test(stmt)) meta.delimiter = '\t';
        else if (/\bFREE\b/i.test(stmt)) meta.delimiter = ',';
        const afterSlash = stmt.replace(/^DATA\s+LIST[^/]*\/\s*/i, '');
        const tokens = tokenizeSpsValues(afterSlash);
        for (let i = 0; i < tokens.length; i++) {
          const tok = tokens[i];
          if (/^\([AFN]\d*(?:\.\d+)?\)$/i.test(tok) || /^\(.*\)$/.test(tok)) {
            if (meta.varOrder.length) meta.varTypes[meta.varOrder[meta.varOrder.length - 1]] = tok.replace(/[()]/g, '').toUpperCase();
            continue;
          }
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(tok) && !/^(FREE|LIST|TAB|FIXED|RECORDS)$/i.test(tok)) {
            if (tokens[i + 1] && tokens[i + 1].toUpperCase() === 'TO' && tokens[i + 2]) {
              const expanded = expandToRange([tok, 'TO', tokens[i + 2]], meta.varOrder);
              expanded.forEach(v => ensureVar(v));
              i += 2;
            } else if (!/^(A\d+|F\d+(\.\d+)?|N\d+|DATE\d*)$/i.test(tok)) {
              ensureVar(tok);
            }
          }
        }
        continue;
      }

      // GET DATA /TYPE=TXT
      if (/^GET\s+DATA\b/i.test(stmt)) {
        const fm = stmt.match(/\/FILE\s*=\s*('(?:''|[^'])*'|"(?:""|[^"])*")/i);
        if (fm) meta.getDataFile = unquote(fm[1]);
        const dm = stmt.match(/\/DELIMITERS\s*=\s*('(?:''|[^'])*'|"(?:""|[^"])*")/i);
        if (dm) meta.delimiter = unquote(dm[1]).replace(/\\t/g, '\t') || ',';
        const fc = stmt.match(/\/FIRSTCASE\s*=\s*(\d+)/i);
        if (fc) meta.firstCase = parseInt(fc[1], 10);
        const vm = stmt.match(/\/VARIABLES\s*=\s*([\s\S]+)$/i);
        if (vm) {
          const tokens = tokenizeSpsValues(vm[1]);
          for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(tok)) {
              const next = tokens[i + 1] || '';
              if (/^[AFN]\d+(?:\.\d+)?$/i.test(next) || /^DATE\d*$/i.test(next) || /^COMMA/i.test(next)) {
                ensureVar(tok, next.toUpperCase());
                i++;
              } else {
                ensureVar(tok);
              }
            }
          }
        }
        continue;
      }

      // VARIABLE LABELS
      if (/^VARIABLE\s+LABELS?\b/i.test(stmt)) {
        const body = stmt.replace(/^VARIABLE\s+LABELS?\s+/i, '');
        const parts = body.split(/\s*\/\s*/);
        for (const p of parts) {
          const re = /([A-Za-z_][A-Za-z0-9_]*)\s+('(?:''|[^'])*'|"(?:""|[^"])*")/g;
          let mm;
          while ((mm = re.exec(p)) !== null) {
            const v = ensureVar(mm[1]);
            meta.varLabels[v] = unquote(mm[2]);
          }
        }
        continue;
      }

      // VALUE LABELS
      if (/^VALUE\s+LABELS?\b/i.test(stmt)) {
        const body = stmt.replace(/^VALUE\s+LABELS?\s+/i, '');
        const chunks = [];
        let cur = '', q = null;
        for (let i = 0; i < body.length; i++) {
          const ch = body[i];
          if (q) {
            cur += ch;
            if (ch === q) { if (body[i + 1] === q) { cur += body[i + 1]; i++; } else q = null; }
          } else if (ch === "'" || ch === '"') {
            q = ch; cur += ch;
          } else if (ch === '/') {
            if (cur.trim()) chunks.push(cur.trim());
            cur = '';
          } else cur += ch;
        }
        if (cur.trim()) chunks.push(cur.trim());

        for (const ch of chunks) {
          const toks = tokenizeSpsValues(ch);
          const vars = [];
          let i = 0;
          while (i < toks.length) {
            const t = toks[i];
            if (t.toUpperCase() === 'TO' && vars.length && i + 1 < toks.length) {
              vars.push('TO', toks[++i]);
              i++;
              continue;
            }
            if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(t) && !/^('|"|-?\d)/.test(t)) {
              vars.push(t);
              i++;
            } else {
              break;
            }
          }
          const expanded = expandToRange(vars, meta.varOrder);
          const map = {};
          while (i + 1 < toks.length) {
            const code = unquote(toks[i]);
            const lab = unquote(toks[i + 1]);
            map[code] = lab;
            i += 2;
          }
          expanded.forEach(v => {
            const vv = ensureVar(v);
            meta.valueLabels[vv] = Object.assign({}, meta.valueLabels[vv] || {}, map);
          });
        }
        continue;
      }

      // MISSING VALUES
      if (/^MISSING\s+VALUES\b/i.test(stmt)) {
        const body = stmt.replace(/^MISSING\s+VALUES\s+/i, '');
        const re = /([\s\S]*?)\(([^)]+)\)/g;
        let m;
        while ((m = re.exec(body)) !== null) {
          const varToks = tokenizeSpsValues(m[1].replace(/\//g, ' ').trim());
          const vars = expandToRange(varToks.filter(t => /^[A-Za-z_][A-Za-z0-9_]*$/.test(t)), meta.varOrder);
          const spec = m[2].trim();
          const vals = [];
          const ranges = [];
          spec.split(',').forEach(part => {
            const p = part.trim();
            const rm = p.match(/^(-?\d+(?:\.\d+)?|LOWEST|LO)\s+THRU\s+(-?\d+(?:\.\d+)?|HIGHEST|HI)$/i);
            if (rm) {
              const lo = /LO/i.test(rm[1]) ? -Infinity : Number(rm[1]);
              const hi = /HI/i.test(rm[2]) ? Infinity : Number(rm[2]);
              ranges.push([lo, hi]);
            } else if (/^-?\d+(?:\.\d+)?$/.test(p)) {
              vals.push(Number(p));
            } else if (p) {
              vals.push(unquote(p));
            }
          });
          vars.forEach(v => {
            const vv = ensureVar(v);
            meta.missingValues[vv] = { values: vals, ranges };
          });
        }
        continue;
      }

      // RECODE
      if (/^RECODE\b/i.test(stmt)) {
        const body = stmt.replace(/^RECODE\s+/i, '');
        let intoVars = null;
        let mainPart = body;
        const im = body.match(/\bINTO\s+([A-Za-z0-9_\s]+)$/i);
        if (im) {
          intoVars = expandToRange(tokenizeSpsValues(im[1]), meta.varOrder);
          mainPart = body.slice(0, im.index).trim();
        }
        const firstParen = mainPart.indexOf('(');
        if (firstParen === -1) continue;
        const srcToks = tokenizeSpsValues(mainPart.slice(0, firstParen));
        const srcVars = expandToRange(srcToks.filter(t => /^[A-Za-z_][A-Za-z0-9_]*$/.test(t)), meta.varOrder);
        const rulesPart = mainPart.slice(firstParen);
        const rules = [];
        const rRe = /\(([^)]+)\)/g;
        let rm;
        while ((rm = rRe.exec(rulesPart)) !== null) {
          const expr = rm[1].trim();
          const eqIdx = expr.indexOf('=');
          if (eqIdx === -1) continue;
          const lhs = expr.slice(0, eqIdx).trim();
          const rhsRaw = expr.slice(eqIdx + 1).trim();
          let rhs;
          if (/^(SYSMIS|MISSING)$/i.test(rhsRaw)) rhs = null;
          else if (/^COPY$/i.test(rhsRaw)) rhs = '__COPY__';
          else if (/^-?\d+(?:\.\d+)?$/.test(rhsRaw)) rhs = Number(rhsRaw);
          else rhs = unquote(rhsRaw);
          const rangeM = lhs.match(/^(-?\d+(?:\.\d+)?|LOWEST|LO)\s+THRU\s+(-?\d+(?:\.\d+)?|HIGHEST|HI)$/i);
          if (rangeM) {
            rules.push({
              type: 'range',
              lo: /LO/i.test(rangeM[1]) ? -Infinity : Number(rangeM[1]),
              hi: /HI/i.test(rangeM[2]) ? Infinity : Number(rangeM[2]),
              to: rhs
            });
          } else if (/^ELSE$/i.test(lhs)) {
            rules.push({ type: 'else', to: rhs });
          } else {
            const listVals = lhs.split(/[\s,]+/).filter(Boolean).map(tok => (/^-?\d+(?:\.\d+)?$/.test(tok) ? Number(tok) : unquote(tok)));
            rules.push({ type: 'list', values: listVals, to: rhs });
          }
        }
        srcVars.forEach((sv, idx) => {
          const tv = intoVars && intoVars[idx] ? intoVars[idx] : sv;
          ensureVar(tv);
          meta.recodes.push({ source: sv, target: tv, rules });
        });
        continue;
      }

      // COMPUTE
      if (/^COMPUTE\b/i.test(stmt)) {
        const m = stmt.match(/^COMPUTE\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/i);
        if (m) {
          const target = ensureVar(m[1]);
          meta.computes.push({ target, expr: m[2].trim() });
        }
        continue;
      }

      // RELIABILITY /SCALE('nombre') → ayuda a identificar subescalas
      if (/^RELIABILITY\b/i.test(stmt)) {
        const vm = stmt.match(/\/VARIABLES\s*=?\s*([^/]+)/i);
        const sm = stmt.match(/\/SCALE\s*\(\s*('(?:''|[^'])*'|"(?:""|[^"])*")\s*\)/i);
        if (vm) {
          const vars = expandToRange(tokenizeSpsValues(vm[1]), meta.varOrder);
          const scName = sm ? unquote(sm[1]) : 'ESCALA_' + (Object.keys(meta.scales).length + 1);
          meta.scales[scName] = vars;
        }
        continue;
      }
    }

    // Parsear BEGIN DATA si existe
    if (dataBlock.length) {
      const sampleLine = dataBlock[0];
      let delim = meta.delimiter;
      if (!delim) {
        if (sampleLine.includes('\t')) delim = '\t';
        else if (sampleLine.includes(';')) delim = ';';
        else if (sampleLine.includes(',')) delim = ',';
        else delim = /\s+/;
      }
      meta.inlineRows = dataBlock.map(line => {
        if (delim instanceof RegExp) {
          return tokenizeSpsValues(line.trim()).map(unquote);
        }
        return parseDelimited(line, delim).rows[0] || [];
      }).filter(r => r.length > 0);
    }

    return meta;
  }

  /* ---------------- Evaluación segura de COMPUTE (sin eval) ---------------- */
  function expandExprToVars(argStr, varOrder) {
    const parts = argStr.split(',').map(p => p.trim()).filter(Boolean);
    const vars = [];
    for (const p of parts) {
      const toks = p.split(/\s+/).filter(Boolean);
      const exp = expandToRange(toks, varOrder);
      exp.forEach(v => vars.push(v));
    }
    return vars;
  }

  function resolveField(row, name) {
    if (name in row) return row[name];
    const up = name.toUpperCase();
    for (const k in row) {
      if (k.toUpperCase() === up) return row[k];
    }
    return null;
  }

  function evalComputeExpr(expr, row, varOrder) {
    const clean = String(expr || '').trim();
    // Caso SUM(v1, v2, ...) o SUM(v1 TO v4) o SUM.k(...)
    const fnMatch = clean.match(/^(SUM|MEAN)(?:\.(\d+))?\s*\(([^)]+)\)$/i);
    if (fnMatch) {
      const fn = fnMatch[1].toUpperCase();
      const minValid = fnMatch[2] ? parseInt(fnMatch[2], 10) : 1;
      const vars = expandExprToVars(fnMatch[3], varOrder);
      const vals = vars.map(v => resolveField(row, v)).filter(v => typeof v === 'number' && Number.isFinite(v));
      if (vals.length < minValid) return null;
      const sum = vals.reduce((a, b) => a + b, 0);
      return fn === 'SUM' ? sum : sum / vals.length;
    }

    // Expresión aritmética segura (solo números, nombres de variable, + - * / ( ) )
    const substituted = clean.replace(/[A-Za-z_][A-Za-z0-9_]*/g, tok => {
      const val = resolveField(row, tok);
      if (typeof val !== 'number' || !Number.isFinite(val)) return ' NaN ';
      return String(val);
    });
    if (!/^[\d\s+\-*/().NaE]+$/.test(substituted)) return null;
    try {
      const result = safeMathEval(substituted);
      return Number.isFinite(result) ? result : null;
    } catch (e) {
      return null;
    }
  }

  function safeMathEval(expr) {
    const tokens = expr.match(/NaN|\d+(?:\.\d+)?|[+\-*/()]/g);
    if (!tokens || !tokens.length) return NaN;
    let pos = 0;
    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];
    function parseExpr() {
      let left = parseTerm();
      while (peek() === '+' || peek() === '-') {
        const op = consume();
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }
    function parseTerm() {
      let left = parseFactor();
      while (peek() === '*' || peek() === '/') {
        const op = consume();
        const right = parseFactor();
        left = op === '*' ? left * right : left / right;
      }
      return left;
    }
    function parseFactor() {
      const tok = peek();
      if (tok === '(') {
        consume();
        const v = parseExpr();
        if (peek() === ')') consume();
        return v;
      }
      if (tok === '-') { consume(); return -parseFactor(); }
      if (tok === '+') { consume(); return parseFactor(); }
      if (tok === 'NaN') { consume(); return NaN; }
      const n = Number(consume());
      return Number.isFinite(n) ? n : NaN;
    }
    const out = parseExpr();
    return pos === tokens.length ? out : NaN;
  }

  function isMissingValue(v, spec) {
    if (v === null || v === undefined || v === '') return true;
    if (!spec) return false;
    for (const mv of spec.values || []) {
      if (v === mv || String(v) === String(mv)) return true;
    }
    if (typeof v === 'number' && Number.isFinite(v)) {
      for (const [lo, hi] of spec.ranges || []) {
        if (v >= lo && v <= hi) return true;
      }
    }
    return false;
  }

  function applyRecode(val, rules) {
    for (const r of rules) {
      if (r.type === 'range' && typeof val === 'number' && val >= r.lo && val <= r.hi) {
        return r.to === '__COPY__' ? val : r.to;
      }
      if (r.type === 'list' && r.values.some(x => x === val || String(x) === String(val))) {
        return r.to === '__COPY__' ? val : r.to;
      }
      if (r.type === 'else') {
        return r.to === '__COPY__' ? val : r.to;
      }
    }
    return val;
  }

  /* ---------------- Detección automática de variables y construcción de dataset genérico ---------------- */
  function extractComputeVars(expr, varOrder) {
    const fnMatch = String(expr || '').match(/^(SUM|MEAN)(?:\.\d+)?\s*\(([^)]+)\)$/i);
    if (fnMatch) return expandExprToVars(fnMatch[2], varOrder);
    const refs = String(expr || '').match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
    const upper = new Set(varOrder.map(v => v.toUpperCase()));
    return refs.filter(r => upper.has(r.toUpperCase()));
  }

  function buildUniversalDataset(rows, spsMeta, sourceName) {
    const meta = spsMeta || {
      sourceType: 'csv',
      varOrder: [],
      varTypes: {},
      varLabels: {},
      valueLabels: {},
      missingValues: {},
      recodes: [],
      computes: [],
      scales: {}
    };

    if (!rows || rows.length < 1) {
      throw new Error('No se encontraron filas de datos válidas para analizar.');
    }

    let headers;
    let rawBody;
    if (meta.sourceType === 'sps' && meta.inlineRows && meta.inlineRows.length && rows === meta.inlineRows) {
      headers = meta.varOrder.length ? meta.varOrder.slice() : rows[0].map((_, i) => 'VAR_' + (i + 1));
      rawBody = rows;
    } else {
      headers = rows[0].map((h, i) => String(h || '').trim() || ('VAR_' + (i + 1)));
      rawBody = rows.slice(1);
    }

    // Construir registros base
    const cases = rawBody.map((r, ri) => {
      const obj = { _fila: ri + 1, _id: null };
      headers.forEach((h, ci) => {
        const raw = r[ci] == null ? '' : String(r[ci]).trim();
        const typeHint = meta.varTypes[h] || '';
        const isStringType = /^A\d*/i.test(typeHint);
        let val;
        if (isStringType) {
          val = raw === '' ? null : raw;
        } else {
          const num = parseNumericToken(raw);
          val = Number.isNaN(num) ? (raw === '' ? null : raw) : num;
        }
        if (isMissingValue(val, meta.missingValues[h])) val = null;
        obj[h] = val;
      });
      return obj;
    });

    // Codificación ordinal automática si las columnas son ítems Likert en texto (p. ej. formularios exportados a .sav/.csv)
    const LIKERT_TEXT_RULES = [
      { re: /^(nada|nunca|ninguno|en absoluto)\b/i, code: 1, label: 'Nada / Nunca' },
      { re: /^totalmente en desacuerdo\b/i, code: 1, label: 'Totalmente en desacuerdo' },
      { re: /^muy en desacuerdo\b/i, code: 1, label: 'Muy en desacuerdo' },
      { re: /^(poco|casi nunca|raramente|en desacuerdo|algo en desacuerdo)\b/i, code: 2, label: 'Poco / En desacuerdo' },
      { re: /^(ocasionalmente|a veces|algunas veces|neutral|ni de acuerdo|indeciso|moderadamente|regular)\b/i, code: 3, label: 'Ocasionalmente / Neutral' },
      { re: /^(bastante|frecuentemente|casi siempre|de acuerdo|con frecuencia|mucho)\b/i, code: 4, label: 'Bastante / De acuerdo' },
      { re: /^(totalmente|siempre|completamente|muy de acuerdo)\b/i, code: 5, label: 'Totalmente / Siempre' }
    ];
    function matchLikertText(s) {
      const clean = String(s || '').trim().replace(/[.]+$/, '').replace(/\bidentificdo\b/gi, 'identificado');
      if (!clean) return null;
      for (const r of LIKERT_TEXT_RULES) {
        if (r.re.test(clean)) return r;
      }
      return null;
    }
    let initialNumericCount = 0;
    headers.forEach(h => {
      const nums = cases.map(c => c[h]).filter(v => typeof v === 'number' && Number.isFinite(v));
      if (nums.length >= Math.max(2, cases.length * 0.5)) initialNumericCount++;
    });
    if (initialNumericCount < 3) {
      headers.forEach(h => {
        const vals = cases.map(c => c[h]).filter(v => typeof v === 'string' && v.trim() !== '');
        if (vals.length < 3) return;
        const uniq = [...new Set(vals)];
        if (uniq.length < 3 || uniq.length > 7) return;
        const mapped = uniq.map(u => [u, matchLikertText(u)]);
        if (mapped.every(([, m]) => m !== null)) {
          const codeMap = {};
          const lblMap = meta.valueLabels[h] || {};
          mapped.forEach(([orig, m]) => {
            codeMap[orig] = m.code;
            if (!lblMap[m.code]) lblMap[m.code] = orig.replace(/[.]+$/, '');
          });
          meta.valueLabels[h] = lblMap;
          cases.forEach(c => {
            if (typeof c[h] === 'string' && c[h] in codeMap) {
              c[h] = codeMap[c[h]];
            }
          });
        }
      });
    }

    const allVars = headers.slice();
    const registerVar = name => {
      if (!allVars.some(v => v.toUpperCase() === name.toUpperCase())) allVars.push(name);
    };

    // Aplicar recodificaciones del .sps
    const recodeTargets = new Set();
    const recodeSources = new Map();
    for (const rc of meta.recodes) {
      registerVar(rc.target);
      recodeTargets.add(rc.target);
      recodeSources.set(rc.target, rc.source);
      cases.forEach(c => {
        const srcVal = resolveField(c, rc.source);
        c[rc.target] = applyRecode(srcVal, rc.rules);
      });
    }

    // Aplicar COMPUTE del .sps (en orden, respetando recodificaciones previas)
    const computedScales = {};
    for (const cp of meta.computes) {
      registerVar(cp.target);
      const refs = extractComputeVars(cp.expr, allVars);
      cases.forEach(c => {
        c[cp.target] = evalComputeExpr(cp.expr, c, allVars);
      });
      if (refs.length >= 2) {
        computedScales[cp.target] = refs;
      }
    }

    // Clasificar variables
    const idCandidates = [];
    const numericVars = [];
    const catVars = [];

    allVars.forEach(v => {
      const vals = cases.map(c => c[v]).filter(x => x !== null && x !== undefined && x !== '');
      if (!vals.length) return;
      const uniq = [...new Set(vals.map(x => String(x)))];
      const numVals = vals.filter(x => typeof x === 'number' && Number.isFinite(x));
      const isMostlyNumeric = numVals.length / vals.length >= 0.8;
      const isIdName = /^(ID|ID_SUJETO|SUJETO|CODIGO|PARTICIPANTE|CASO|FOLIO|MATRICULA|TIMESTAMP|MARCA)/i.test(v);

      if (isIdName && uniq.length >= Math.max(2, Math.floor(cases.length * 0.7))) {
        idCandidates.push(v);
        return;
      }
      if (isMostlyNumeric) {
        numericVars.push({
          name: v,
          label: meta.varLabels[v] || v,
          vals: numVals,
          min: Math.min(...numVals),
          max: Math.max(...numVals),
          uniqueCount: uniq.length,
          allInt: numVals.every(n => Math.abs(n - Math.round(n)) < 1e-9)
        });
      } else {
        const isConsentOrStamp = /^(CONSENTIMIENTO|MARCATEMPORAL|MARCA_TEMPORAL|TIMESTAMP|OBSERVACIONES|COMENTARIOS)/i.test(v);
        if (!isConsentOrStamp && uniq.length >= 2 && uniq.length <= 50) {
          catVars.push({ name: v, label: meta.varLabels[v] || v, uniqueCount: uniq.length, isNumeric: false });
        }
      }
    });

    const computedNames = new Set(Object.keys(computedScales));
    const scaleRefNames = new Set();
    Object.values(meta.scales).forEach(arr => arr.forEach(v => scaleRefNames.add(v)));
    Object.values(computedScales).forEach(arr => arr.forEach(v => scaleRefNames.add(v)));

    // Detectar ítems Likert / numéricos psicométricos
    const likertCandidates = numericVars.filter(info => {
      if (computedNames.has(info.name)) return false;
      if (/^(EDAD|AGE|RT_|TIEMPO|TIME|FLAG_|IMC_|CALIDAD|ID|PESO|TALLA|ANON|YEAR|ANO|AÑO)/i.test(info.name)) return false;
      if (meta.valueLabels[info.name] && Object.keys(meta.valueLabels[info.name]).length >= 3 && info.min >= 0 && info.max <= 10) return true;
      return info.allInt && info.min >= 0 && info.max <= 10 && info.uniqueCount >= 2 && info.uniqueCount <= 10;
    });

    // Preferir versiones recodificadas cuando existen en un COMPUTE
    const preferredItems = [];
    const seenBase = new Set();
    const recodeSourceSet = new Set(meta.recodes.filter(r => r.target !== r.source).map(r => r.source));
    likertCandidates.forEach(info => {
      if (recodeSourceSet.has(info.name) && !scaleRefNames.has(info.name)) return;
      if (!seenBase.has(info.name)) {
        seenBase.add(info.name);
        preferredItems.push(info.name);
      }
    });

    // Variables de agrupación (categóricas o numéricas discretas con 2..8 categorías, no ítems de escala)
    const itemNameSet = new Set([...preferredItems, ...recodeSourceSet]);
    const groupVars = [];
    catVars.forEach(cv => {
      if (!computedNames.has(cv.name)) groupVars.push(cv);
    });
    numericVars.forEach(info => {
      if (computedNames.has(info.name)) return;
      const hasDemoHint = /^(SEXO|GENERO|GENDER|CARRERA|GRUPO|GROUP|CURSO|ANO|AÑO|YEAR|NIVEL|FREC|FREQ|CONDICION|COHORTE|PAIS|CIUDAD|FACULTAD|TURNO|TIPO|CATEGORIA|ESTATUS|STATUS|ZONA|TRATAMIENTO|SECTOR|PROGRAMA)/i.test(info.name);
      const isDiscreteSmall = info.allInt && info.uniqueCount >= 2 && info.uniqueCount <= 8;
      if (!isDiscreteSmall) return;
      if (hasDemoHint || (!itemNameSet.has(info.name) && !scaleRefNames.has(info.name))) {
        groupVars.push({
          name: info.name,
          label: meta.varLabels[info.name] || info.name,
          uniqueCount: info.uniqueCount,
          isNumeric: true,
          valueLabels: meta.valueLabels[info.name] || null
        });
      }
    });
    // Si hay ítems pero no hay variables de agrupación explícitas, permitir también cualquier numérica discreta de 2..4 valores
    if (!groupVars.length) {
      numericVars.forEach(info => {
        if (!computedNames.has(info.name) && info.allInt && info.uniqueCount >= 2 && info.uniqueCount <= 4) {
          groupVars.push({
            name: info.name,
            label: meta.varLabels[info.name] || info.name,
            uniqueCount: info.uniqueCount,
            isNumeric: true,
            valueLabels: meta.valueLabels[info.name] || null
          });
        }
      });
    }

    // Variable continua auxiliar (equivalente a EDAD)
    const contVarInfo = numericVars.find(info => /^(EDAD|AGE|TIEMPO|SCORE|PUNTAJE|NOTA|PROMEDIO|INGRESO|SALARY|ANTIGUEDAD)/i.test(info.name))
      || numericVars.find(info => !itemNameSet.has(info.name) && !computedNames.has(info.name) && info.uniqueCount > 8)
      || null;

    // Definir subescalas
    let scales = {};
    // 1. Subescalas explícitas de COMPUTE (excluyendo un total que contenga otras subescalas)
    const compEntries = Object.entries(computedScales).filter(([, refs]) => refs.length >= 2);
    const compKeys = new Set(compEntries.map(([k]) => k));
    const subComp = compEntries.filter(([, refs]) => refs.every(r => !compKeys.has(r)));
    const totalComp = compEntries.find(([, refs]) => refs.some(r => compKeys.has(r)));
    if (subComp.length >= 1) {
      subComp.forEach(([k, refs]) => { scales[k] = refs; });
    } else if (Object.keys(meta.scales).length >= 1) {
      scales = Object.assign({}, meta.scales);
    } else {
      // 2. Agrupar por prefijo común (ej. ANS_01, DEP_01)
      const byPrefix = {};
      preferredItems.forEach(it => {
        const m = it.match(/^([A-Za-z]+)[_-]?\d+$/);
        const key = m ? m[1].toUpperCase() : 'GENERAL';
        if (!byPrefix[key]) byPrefix[key] = [];
        byPrefix[key].push(it);
      });
      const validGroups = Object.entries(byPrefix).filter(([, arr]) => arr.length >= 2);
      if (validGroups.length >= 2) {
        validGroups.forEach(([k, arr]) => { scales['SUB_' + k] = arr; });
      } else if (preferredItems.length >= 2) {
        scales.ESCALA_GLOBAL = preferredItems.slice();
      } else if (numericVars.length >= 2) {
        scales.VARIABLES_NUMERICAS = numericVars.filter(v => !computedNames.has(v.name)).map(v => v.name);
      }
    }

    // Construir lista de ítems reales presentes en escalas
    const scaleItems = [...new Set(Object.values(scales).flat())].filter(v => allVars.includes(v));
    const metricKeys = Object.keys(scales);

    // Calcular puntuaciones de subescala si no fueron ya calculadas por COMPUTE
    let totalKey = totalComp ? totalComp[0] : 'PUNTAJE_TOTAL';
    const casesWithScores = cases.map(c => {
      const row = Object.assign({}, c);
      metricKeys.forEach(sk => {
        if (typeof row[sk] !== 'number' || !Number.isFinite(row[sk])) {
          const vals = scales[sk].map(it => row[it]).filter(x => typeof x === 'number' && Number.isFinite(x));
          row[sk] = vals.length === scales[sk].length ? vals.reduce((a, b) => a + b, 0) : null;
        }
      });
      if (!totalComp) {
        const allItemsForTotal = scaleItems.length ? scaleItems : numericVars.map(v => v.name);
        const vals = allItemsForTotal.map(it => row[it]).filter(x => typeof x === 'number' && Number.isFinite(x));
        row[totalKey] = (allItemsForTotal.length && vals.length === allItemsForTotal.length)
          ? vals.reduce((a, b) => a + b, 0)
          : null;
      }
      row.ID_SUJETO = idCandidates.length ? String(row[idCandidates[0]] || ('C-' + row._fila)) : ('C-' + row._fila);
      return row;
    });

    // Casos válidos: tienen al menos una subescala/total numérico válido (o al menos 2 variables numéricas)
    const validos = casesWithScores.filter(r => {
      if (typeof r[totalKey] === 'number' && Number.isFinite(r[totalKey])) return true;
      return metricKeys.some(sk => typeof r[sk] === 'number' && Number.isFinite(r[sk]));
    });

    const ranges = {};
    metricKeys.forEach(sk => {
      const vals = validos.map(r => r[sk]).filter(x => typeof x === 'number' && Number.isFinite(x));
      if (vals.length) ranges[sk] = [Math.min(...vals), Math.max(...vals)];
      else ranges[sk] = [0, 0];
    });
    const totVals = validos.map(r => r[totalKey]).filter(x => typeof x === 'number' && Number.isFinite(x));
    ranges[totalKey] = totVals.length ? [Math.min(...totVals), Math.max(...totVals)] : [0, 0];

    return {
      isUniversal: true,
      sourceName: sourceName || 'Archivo importado',
      sourceType: meta.sourceType,
      meta,
      headers: allVars,
      scales,
      scaleKeys: metricKeys,
      scaleItems,
      totalKey,
      ranges,
      groupVars: groupVars.slice(0, 6),
      contVar: contVarInfo ? contVarInfo.name : null,
      validos,
      total: casesWithScores.length,
      nValidos: validos.length,
      nExcluidos: casesWithScores.length - validos.length,
      // Alias de compatibilidad para utilidades existentes
      numericVars: numericVars.map(v => v.name)
    };
  }

  /* ---------------- Renderizado universal usando las mismas funciones estadísticas y SVG ---------------- */
  function getValLabel(db, varName, rawVal) {
    const vl = db.meta && db.meta.valueLabels && db.meta.valueLabels[varName];
    if (vl) {
      if (rawVal in vl) return vl[rawVal];
      if (String(rawVal) in vl) return vl[String(rawVal)];
    }
    return String(rawVal);
  }

  function getVarLabel(db, varName) {
    let lbl = (db.meta && db.meta.varLabels && db.meta.varLabels[varName]) || varName;
    return String(lbl).replace(/[\r\n]+/g, ' ').replace(/\s+Por favor,?\s+inserta.*$/i, '').replace(/\s+/g, ' ').trim();
  }

  function formatP(p) {
    if (typeof fmtP === 'function') return fmtP(p);
    if (!Number.isFinite(p)) return 'n/d';
    return p < 0.001 ? '< .001' : f2(p);
  }

  function renderUniversal(db) {
    const { validos, total, nValidos, nExcluidos, scales, scaleKeys, scaleItems, totalKey, groupVars, contVar, meta } = db;
    const esc = typeof escHtml === 'function' ? escHtml : (s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    const safeTabla = (headers, rows) => tabla(headers, rows);
    let h = '';

    // 1. Resumen y diccionario detectado
    h += `<div class="sec"><h3>Resumen de la base importada (modo universal)</h3><div class="card-body">`;
    h += `<p>Origen: <strong>${esc(db.sourceName)}</strong> (${db.sourceType.toUpperCase()}) · Casos importados: <strong>${total}</strong> · Válidos: <strong>${nValidos}</strong> · Excluidos por valores perdidos: <strong>${nExcluidos}</strong></p>`;
    h += `<p class="muted">Variables detectadas: ${db.headers.length} · Ítems psicométricos/numéricos: ${scaleItems.length} · Subescalas: ${scaleKeys.length} · Variables de agrupación: ${groupVars.length}${meta.recodes.length ? ' · Recodificaciones aplicadas: ' + meta.recodes.length : ''}${meta.computes.length ? ' · Fórmulas COMPUTE aplicadas: ' + meta.computes.length : ''}.</p>`;
    h += `</div>`;

    const dictRows = db.headers.map(v => {
      const lbl = getVarLabel(db, v);
      const role = scaleItems.includes(v) ? 'Ítem'
        : scaleKeys.includes(v) ? 'Subescala'
        : v === totalKey ? 'Total'
        : groupVars.some(g => g.name === v) ? 'Agrupación'
        : v === contVar ? 'Continua' : 'Variable';
      const mv = meta.missingValues[v];
      const mvTxt = mv ? [...(mv.values || []), ...(mv.ranges || []).map(r => r[0] + '–' + r[1])].join(', ') : '—';
      const vlCount = meta.valueLabels[v] ? Object.keys(meta.valueLabels[v]).length : 0;
      return [esc(v), esc(lbl), role, vlCount ? vlCount + ' etiq.' : '—', esc(mvTxt)];
    });
    h += `<h4>Diccionario de variables y reglas detectadas</h4>` +
      safeTabla(['Variable', 'Etiqueta', 'Rol', 'Etiquetas de valor', 'Valores perdidos'], dictRows) + `</div>`;

    if (meta.recodes.length || meta.computes.length) {
      h += `<div class="sec"><h3>Transformaciones aplicadas desde sintaxis SPSS</h3>`;
      const trRows = [];
      meta.recodes.forEach(rc => {
        const desc = rc.rules.map(r => r.type === 'range' ? `${r.lo}–${r.hi}→${r.to}` : r.type === 'list' ? `${r.values.join(',')}→${r.to}` : `ELSE→${r.to}`).join('; ');
        trRows.push(['RECODE', esc(rc.source), esc(rc.target), esc(desc)]);
      });
      meta.computes.forEach(cp => {
        trRows.push(['COMPUTE', '—', esc(cp.target), esc(cp.expr)]);
      });
      h += safeTabla(['Comando', 'Origen', 'Destino', 'Regla'], trRows) + `</div>`;
    }

    if (!nValidos) {
      h += `<div class="sec"><div class="card-body"><p class="err">No hay casos válidos para analizar tras aplicar valores perdidos y transformaciones.</p></div></div>`;
      document.getElementById('p-out').innerHTML = h;
      document.getElementById('p-title').textContent = `Base procesada (universal) · n = 0 válidos`;
      return;
    }

    // 2. Descriptivos por subescala y total
    let targetMetrics = [...scaleKeys];
    if (!targetMetrics.includes(totalKey)) targetMetrics.push(totalKey);
    targetMetrics = [...new Set(targetMetrics)];
    if (targetMetrics.length >= 2) {
      const firstScaleItems = (scales[targetMetrics[0]] || []).join(',');
      const totalItems = scaleItems.join(',');
      if (firstScaleItems && firstScaleItems === totalItems) {
        targetMetrics = [totalKey];
      }
    }
    const descRows = targetMetrics.map(mk => {
      const vals = validos.map(c => c[mk]).filter(x => typeof x === 'number' && Number.isFinite(x));
      if (!vals.length) return [esc(mk), 0, '—', '—', '—', '—', '—'];
      const sk = typeof skewness === 'function' ? f2(skewness(vals)) : '—';
      const ku = typeof kurtosis === 'function' ? f2(kurtosis(vals)) : '—';
      return [esc(getVarLabel(db, mk)), vals.length, f2(mean(vals)), vals.length > 1 ? f2(sd(vals)) : '—', f2(Math.min(...vals)), f2(Math.max(...vals)), `${sk} / ${ku}`];
    });
    h += `<div class="sec"><h3>Descriptivos por subescala y puntuación total</h3>` +
      safeTabla(['Variable', 'n', 'Media', 'DE', 'Mín', 'Máx', 'Asim. / Curt.'], descRows) + `</div>`;

    // 3. Fiabilidad (Alfa de Cronbach, Split-half y ω de McDonald)
    const relRows = [];
    const extHtmlParts = [];
    scaleKeys.forEach(sk => {
      const items = scales[sk].filter(it => db.headers.includes(it));
      if (items.length < 2) return;
      const mat = validos.map(c => items.map(it => c[it])).filter(r => r.every(x => typeof x === 'number' && Number.isFinite(x)));
      if (mat.length < 5) return;
      const a = cronbach(mat);
      const cls = a >= 0.7 ? 'ok' : 'bad';
      relRows.push([`${esc(getVarLabel(db, sk))} (k=${items.length})`, `<span class="badge ${cls}">${Number.isFinite(a) ? f2(a) : 'n/d'}</span>`]);
      if (typeof itemTotal === 'function' && typeof alphaIfDeleted === 'function') {
        const idx = items.map((_, i) => i);
        const itCorr = itemTotal(mat, idx);
        const aid = alphaIfDeleted(mat, idx);
        const sh = typeof splitHalf === 'function' ? splitHalf(mat) : NaN;
        let om = NaN;
        try {
          if (typeof corrMatrix === 'function' && typeof paf === 'function' && typeof omegaMcDonald === 'function') {
            const Rm = corrMatrix(mat);
            const pafRes = paf(Rm, 1);
            om = omegaMcDonald(pafRes.loadings.map(r => r[0]));
          }
        } catch (e) { om = NaN; }
        const iRows = items.map((it, i) => [
          esc(it), Number.isFinite(itCorr[i]) ? f2(itCorr[i]) : '—',
          `<span class="badge ${aid[i] >= 0.7 ? 'ok' : 'bad'}">${Number.isFinite(aid[i]) ? f2(aid[i]) : 'n/d'}</span>`
        ]);
        extHtmlParts.push(`<h4>${esc(getVarLabel(db, sk))}</h4>` +
          safeTabla(['Ítem', 'Ítem-total corregida', 'α si se elimina'], iRows) +
          `<p class="muted">Split-half (Spearman-Brown): <strong>${Number.isFinite(sh) ? f2(sh) : 'n/d'}</strong> · ω de McDonald: <strong>${Number.isFinite(om) ? f2(om) : 'n/d'}</strong></p>`);
      }
    });
    if (relRows.length) {
      h += `<div class="sec"><h3>Fiabilidad — Alfa de Cronbach</h3>` +
        safeTabla(['Subescala', 'α'], relRows) +
        `<p class="muted">Referencia: α ≥ .70 aceptable, α ≥ .80 bueno.</p></div>`;
    }
    // Detección de ítems inversos (correlación ítem-total corregida < 0)
    const negItemsAll = [];
    scaleKeys.forEach(sk => {
      const items = (scales[sk] || []).filter(it => db.headers.includes(it));
      if (items.length < 2) return;
      const mat = validos.map(c => items.map(it => c[it])).filter(r => r.every(x => typeof x === 'number' && Number.isFinite(x)));
      if (mat.length < 5 || typeof itemTotal !== 'function') return;
      const idx = items.map((_, i) => i);
      const itCorr = itemTotal(mat, idx);
      items.forEach((it, i) => {
        if (itCorr[i] < 0) negItemsAll.push({ item: it, label: getVarLabel(db, it), scale: sk, r: itCorr[i] });
      });
    });
    if (negItemsAll.length) {
      h += `<div class="sec"><div class="demo-note" style="border-left:4px solid var(--warn, #935705);padding:0.75rem 1rem;margin-bottom:1rem;background:var(--warn-bg, #FFF7E6)">` +
        `<strong>Advertencia metodológica — Posibles ítems inversos detectados:</strong> ` +
        `Los siguientes ítems presentan correlación ítem-total corregida negativa (` +
        negItemsAll.map(ni => `<code>${esc(ni.item)}</code> [r = ${f2(ni.r)}]`).join(', ') +
        `). Verifique la clave de corrección antes de interpretar α y ω.</div></div>`;
    }
    if (extHtmlParts.length) {
      h += `<div class="sec"><h3>Fiabilidad extendida (ítem-total y ω de McDonald)</h3>` + extHtmlParts.join('') + `</div>`;
    }

    // 4. Análisis Factorial Exploratorio (si ≥3 ítems y n≥15)
    if (scaleItems.length >= 3 && nValidos >= 15 && typeof corrMatrix === 'function' && typeof kmo === 'function') {
      const matItems = validos.map(c => scaleItems.map(it => c[it])).filter(r => r.every(x => typeof x === 'number' && Number.isFinite(x)));
      if (matItems.length >= 15) {
        try {
          const R = corrMatrix(matItems);
          const k = kmo(R);
          const b = bartlett(R, matItems.length);
          const { values } = jacobiEigen(R, 3000);
          const p = scaleItems.length;
          const nFact = Math.max(1, Math.min(p - 1, values.filter(v => v >= 1.0 - 1e-5).length || 1));
          const kmoCls = k.global >= 0.6 ? 'ok' : 'bad';
          h += `<div class="sec"><h3>Análisis Factorial Exploratorio (PCA + Varimax)</h3><div class="card-body">`;
          h += `<p><strong>KMO:</strong> <span class="badge ${kmoCls}">${Number.isFinite(k.global) ? f2(k.global) : 'n/d'}</span> <span class="muted">(≥.80 meritorio, ≥.60 mediocre, &lt;.50 inaceptable)</span></p>`;
          h += `<p><strong>Prueba de Bartlett:</strong> χ² = ${Number.isFinite(b.chi2) ? f2(b.chi2) : 'n/d'}, gl = ${b.df}, p ${formatP(b.p)}</p></div>`;
          const eigRows = values.slice(0, Math.min(10, p)).map((v, i) => [
            'Factor ' + (i + 1), f2(v), f2(v / p * 100) + '%',
            v > 1 ? '<span class="badge ok">Retener</span>' : '<span class="badge bad">Descartar</span>'
          ]);
          h += `<h4>Autovalores (criterio Kaiser λ &gt; 1)</h4>` + safeTabla(['Factor', 'Autovalor', '% Varianza', 'Kaiser'], eigRows);
          if (nFact >= 1) {
            const pc = pca(R, nFact);
            const rawLoad = pc.loadings.map(r => r.slice(0, nFact));
            const rot = nFact >= 2 ? varimax(rawLoad) : rawLoad;
            const lHeaders = ['Ítem', ...Array.from({ length: nFact }, (_, i) => 'F' + (i + 1)), 'Factor principal', 'h²'];
            const lRows = scaleItems.map((it, i) => {
              let maxF = 0, maxV = -1;
              const vals = Array.from({ length: nFact }, (_, f) => {
                const v = rot[i][f];
                if (Math.abs(v) > maxV) { maxV = Math.abs(v); maxF = f; }
                return Math.abs(v) >= 0.40 ? `<strong>${f2(v)}</strong>` : f2(v);
              });
              return [esc(it), ...vals, 'F' + (maxF + 1), f2(pc.communalities[i])];
            });
            h += `<h4>Matriz de cargas ${nFact >= 2 ? 'rotadas (Varimax)' : 'factoriales'}</h4>` + safeTabla(lHeaders, lRows);
          }
          h += `</div>`;
        } catch (e) {
          h += `<div class="sec"><h3>Análisis Factorial Exploratorio</h3><p class="muted">No se pudo estimar sobre esta matriz (${esc(e.message)}).</p></div>`;
        }
      }
    }

    // 5. Correlaciones Pearson y Spearman entre subescalas
    if (targetMetrics.length >= 2) {
      const pRows = targetMetrics.map(a =>
        [esc(a)].concat(targetMetrics.map(b => {
          const pairs = validos.filter(c => Number.isFinite(c[a]) && Number.isFinite(c[b]));
          if (pairs.length < 3) return '—';
          const r = pearson(pairs.map(c => c[a]), pairs.map(c => c[b]));
          return Number.isFinite(r) ? f2(r) : '—';
        }))
      );
      h += `<div class="sec"><h3>Correlaciones entre subescalas (Pearson)</h3>` +
        safeTabla([''].concat(targetMetrics.map(esc)), pRows) + `</div>`;

      const sRows = targetMetrics.map(a =>
        [esc(a)].concat(targetMetrics.map(b => {
          const pairs = validos.filter(c => Number.isFinite(c[a]) && Number.isFinite(c[b]));
          if (pairs.length < 3) return '—';
          const rho = spearman(pairs.map(c => c[a]), pairs.map(c => c[b]));
          return Number.isFinite(rho) ? f2(rho) : '—';
        }))
      );
      h += `<div class="sec"><h3>Correlaciones entre subescalas (Spearman)</h3>` +
        safeTabla([''].concat(targetMetrics.map(esc)), sRows) + `</div>`;
    }

    // 6. Comparaciones de grupos dinámicas (t-test / Mann-Whitney para 2; ANOVA / Kruskal-Wallis / Levene / Post-hoc para ≥3)
    const primaryGroups = groupVars.slice(0, 3);
    if (primaryGroups.length) {
      h += `<div class="sec"><h3>Comparaciones de grupos</h3>`;
      primaryGroups.forEach(gv => {
        const uniq = [...new Set(validos.map(c => c[gv.name]).filter(v => v !== null && v !== undefined && v !== ''))].sort((a, b) => { const na = Number(a), nb = Number(b); if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb; return String(a).localeCompare(String(b), "es"); });
        if (uniq.length === 2) {
          h += `<h4>Por ${esc(gv.label)} (t de Student + U de Mann-Whitney)</h4>`;
          const rows = targetMetrics.map(mk => {
            const a = validos.filter(c => c[gv.name] === uniq[0] && Number.isFinite(c[mk])).map(c => c[mk]);
            const b = validos.filter(c => c[gv.name] === uniq[1] && Number.isFinite(c[mk])).map(c => c[mk]);
            if (a.length < 3 || b.length < 3) return [esc(mk), 'n/d', 'n/d', `n₁=${a.length}, n₂=${b.length}`];
            const t = tTestInd(a, b);
            const mw = mannWhitney(a, b);
            return [esc(mk), `t=${f2(t.t)}, p=${formatP(t.p)}, d=${f2(t.d)}`, `U=${f2(mw.U)}, p=${formatP(mw.p)}`, `n₁=${a.length}, n₂=${b.length}`];
          });
          h += safeTabla(['Variable', 't-test (paramétrico)', 'Mann-Whitney', 'n'], rows);
        } else if (uniq.length >= 3) {
          h += `<h4>Por ${esc(gv.label)} (ANOVA + Kruskal-Wallis)</h4>`;
          let anovaHasNd = false;
          let anovaSmallGroups = [];
          const rows = targetMetrics.map(mk => {
            const gs = uniq.map(u => validos.filter(c => c[gv.name] === u && Number.isFinite(c[mk])).map(c => c[mk]));
            const small = uniq.filter((u, idx) => gs[idx].length < 2).map((u, _, __) => `${getValLabel(db, gv.name, u)} (n=${validos.filter(c => c[gv.name] === u && Number.isFinite(c[mk])).length})`);
            if (gs.some(g => g.length < 2)) {
              anovaHasNd = true;
              if (!anovaSmallGroups.length) anovaSmallGroups = small;
              return [esc(mk), 'n/d', 'n/d'];
            }
            const an = anovaOneWay(gs);
            const kw = kruskalWallis(gs);
            return [esc(mk), `F=${f2(an.F)}, p=${formatP(an.p)}, η²=${f2(an.eta2)}`, `H=${f2(kw.H)}, p=${formatP(kw.p)}`];
          });
          h += safeTabla(['Variable', 'ANOVA', 'Kruskal-Wallis'], rows);
          if (anovaHasNd) {
            h += `<p class="muted">Nota: Se muestra «n/d» cuando al menos un grupo tiene n &lt; 2 casos válidos (${anovaSmallGroups.length} ${anovaSmallGroups.length === 1 ? 'grupo afectado' : 'grupos afectados'}: ${esc(anovaSmallGroups.slice(0, 6).join(', '))}${anovaSmallGroups.length > 6 ? ', …' : ''}), lo que impide estimar la varianza intragrupo en ANOVA/Kruskal-Wallis.</p>`;
          }
          let levHasNd = false;
          let levSmallGroups = [];
          const levRows = targetMetrics.map(mk => {
            const gs = uniq.map(u => validos.filter(c => c[gv.name] === u && Number.isFinite(c[mk])).map(c => c[mk]));
            const small = uniq.filter((u, idx) => gs[idx].length < 2).map(u => `${getValLabel(db, gv.name, u)} (n=${validos.filter(c => c[gv.name] === u && Number.isFinite(c[mk])).length})`);
            if (gs.some(g => g.length < 2)) {
              levHasNd = true;
              if (!levSmallGroups.length) levSmallGroups = small;
              return [esc(mk), 'n/d'];
            }
            const lv = levene(gs);
            return [esc(mk), `F=${f2(lv.F)}, p=${formatP(lv.p)}${lv.p < 0.05 ? ' <strong>(heterocedasticidad)</strong>' : ' (homocedasticidad)'}`];
          });
          h += `<h4>Homogeneidad de varianzas (Levene · ${esc(gv.label)})</h4>` + safeTabla(['Variable', 'Levene'], levRows);
          if (levHasNd) {
            h += `<p class="muted">Nota: La prueba de Levene muestra «n/d» porque al menos un grupo tiene n &lt; 2 casos válidos (${levSmallGroups.length} ${levSmallGroups.length === 1 ? 'grupo afectado' : 'grupos afectados'}), por lo que tampoco se ejecutan comparaciones post-hoc (Tukey/Games-Howell).</p>`;
          }
          if (typeof tukeyHSD === 'function' && typeof renderTukey === 'function') {
            const gsTotal = uniq.map(u => validos.filter(c => c[gv.name] === u && Number.isFinite(c[totalKey])).map(c => c[totalKey]));
            if (gsTotal.every(g => g.length >= 2)) {
              const labs = uniq.map(u => getValLabel(db, gv.name, u));
              h += renderTukey(tukeyHSD(gsTotal, labs), totalKey);
              h += renderGamesHowell(gamesHowell(gsTotal, labs), totalKey);
            }
          }
        }
      });
      h += `</div>`;
    }

    // 7. Frecuencias de agrupación y tabla de contingencia
    groupVars.slice(0, 4).forEach(gv => {
      const fr = {};
      validos.forEach(c => { const v = c[gv.name]; if (v !== null && v !== undefined && v !== '') fr[v] = (fr[v] || 0) + 1; });
      const rows = Object.keys(fr).sort((a, b) => { const na = Number(a), nb = Number(b); if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb; return String(a).localeCompare(String(b), "es"); }).map(k => [esc(getValLabel(db, gv.name, k)), fr[k], f2(fr[k] / nValidos * 100) + '%']);
      if (rows.length) {
        h += `<div class="sec"><h3>Frecuencias: ${esc(gv.label)}</h3>` + safeTabla(['Categoría', 'n', '%'], rows) + `</div>`;
      }
    });

    if (groupVars.length >= 2 && typeof crosstab === 'function' && typeof renderCrosstab === 'function') {
      try {
        const g1 = groupVars[0], g2 = groupVars[1];
        const ct = crosstab(validos.map(c => getValLabel(db, g1.name, c[g1.name])), validos.map(c => getValLabel(db, g2.name, c[g2.name])));
        h += renderCrosstab(ct, g1.label, g2.label);
      } catch (e) { /* silencioso */ }
    }

    // 8. Normalidad y variable continua auxiliar
    const nRows = targetMetrics.map(mk => {
      const v = validos.map(c => c[mk]).filter(x => Number.isFinite(x));
      if (v.length < 4) return [esc(mk), '—', '—', 'n/d'];
      const sk = skewness(v), ku = kurtosis(v);
      return [esc(mk), f2(sk), f2(ku), Math.abs(sk) < 1 && Math.abs(ku) < 1 ? '<span class="badge ok">Aprox. normal</span>' : '<span class="badge bad">No normal</span>'];
    });
    h += `<div class="sec"><h3>Normalidad</h3>` + safeTabla(['Variable', 'Asimetría', 'Curtosis', 'Evaluación'], nRows) +
      `<p class="muted">Criterio: |asimetría| &lt; 1 y |curtosis| &lt; 1 sugiere normalidad aproximada.</p></div>`;

    if (contVar) {
      const cv = validos.map(c => c[contVar]).filter(x => Number.isFinite(x));
      if (cv.length) {
        h += `<div class="sec"><h3>${esc(getVarLabel(db, contVar))}</h3>` +
          safeTabla(['n', 'Media', 'DE', 'Mín', 'Máx'], [[cv.length, f2(mean(cv)), cv.length > 1 ? f2(sd(cv)) : '—', f2(Math.min(...cv)), f2(Math.max(...cv))]]) + `</div>`;
      }
    }

    // 9. Gráficos SVG (reutilizando panel-charts.js)
    h += `<div class="sec"><h3>Gráficos</h3>`;
    const totVals = validos.map(c => c[totalKey]).filter(x => Number.isFinite(x));
    if (totVals.length && typeof svgHistogram === 'function') {
      h += `<h4>Histograma: ${esc(getVarLabel(db, totalKey))}</h4>` + svgHistogram(totVals, `Distribución de ${totalKey} (n=${totVals.length})`);
    }
    if (groupVars.length && typeof svgBar === 'function') {
      const g0 = groupVars[0];
      const fr0 = {};
      validos.forEach(c => { const v = c[g0.name]; if (v !== null && v !== undefined && v !== '') fr0[v] = (fr0[v] || 0) + 1; });
      const bData = Object.keys(fr0).sort((a, b) => { const na = Number(a), nb = Number(b); if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb; return String(a).localeCompare(String(b), "es"); }).map(k => [getValLabel(db, g0.name, k), fr0[k]]);
      if (bData.length) h += `<h4>Diagrama de barras: ${esc(g0.label)}</h4>` + svgBar(bData, `Participantes por ${g0.label}`);
    }
    if (scaleKeys.length >= 2 && typeof svgScatter === 'function') {
      const k1 = scaleKeys[0], k2 = scaleKeys[1];
      h += `<h4>Dispersión: ${esc(k1)} vs ${esc(k2)}</h4>` +
        svgScatter(validos.map(c => c[k1]), validos.map(c => c[k2]), `${k1} vs ${k2}`, k1, k2);
    }
    if (groupVars.length && typeof svgBoxplot === 'function') {
      const g0 = groupVars[0];
      const uniq = [...new Set(validos.map(c => c[g0.name]).filter(v => v !== null && v !== undefined && v !== ''))].sort((a, b) => { const na = Number(a), nb = Number(b); if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb; return String(a).localeCompare(String(b), "es"); });
      if (uniq.length >= 2) {
        h += `<h4>Boxplot: ${esc(totalKey)} por ${esc(g0.label)}</h4>` +
          svgBoxplot(uniq.map(u => [getValLabel(db, g0.name, u), validos.filter(c => c[g0.name] === u).map(c => c[totalKey])]),
            `${totalKey} por ${g0.label}`);
      }
    }
    h += `</div>`;

    document.getElementById('p-out').innerHTML = h;
    document.getElementById('p-title').textContent = `Base procesada (universal) · n = ${nValidos} válidos`;
  }

  function obtenerCSVLimpioUniversal(db) {
    if (!db || !db.validos) return '';
    const cols = db.headers.slice();
    db.scaleKeys.forEach(k => { if (!cols.includes(k)) cols.push(k); });
    if (db.totalKey && !cols.includes(db.totalKey)) cols.push(db.totalKey);
    const escCsv = v => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [cols.map(escCsv).join(',')];
    db.validos.forEach(r => lines.push(cols.map(k => escCsv(r[k])).join(',')));
    return '\uFEFF' + lines.join('\n');
  }

  function generarSPSUniversal(db) {
    if (!db) return '';
    const lines = [
      `* Sintaxis SPSS generada por EYA-28 · Modo universal.`,
      `* Origen: ${db.sourceName} · n válido = ${db.nValidos} de ${db.total}.`,
      `DESCRIPTIVES VARIABLES=${[...db.scaleKeys, db.totalKey].filter(Boolean).join(' ')}`,
      `  /STATISTICS=MEAN STDDEV MIN MAX SKEWNESS KURTOSIS.`,
      ``
    ];
    db.scaleKeys.forEach(sk => {
      const items = (db.scales[sk] || []).filter(Boolean);
      if (items.length >= 2) {
        lines.push(`RELIABILITY`, `  /VARIABLES=${items.join(' ')}`, `  /SCALE('${sk}') ALL`, `  /MODEL=ALPHA`, `  /STATISTICS=DESCRIPTIVE CORR`, `  /SUMMARY=TOTAL.`, ``);
      }
    });
    return lines.join('\n');
  }

  global.EYAAdapter = {
    detectDelimiter,
    parseDelimited,
    isSpsContent,
    isEya28Header,
    parseSps,
    buildUniversalDataset,
    renderUniversal,
    obtenerCSVLimpioUniversal,
    generarSPSUniversal
  };
})(window);
