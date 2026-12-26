/* EYA-28 · Parser SPSS .sav 100 % en navegador (carga diferida)
 * Soporta cabecera $FL2/$FL3, endianness, registros tipo 2 (numéricos, cadenas cortas/largas,
 * continuaciones -1, valores perdidos), tipo 3/4 (etiquetas de valor por índice de ranura),
 * tipo 7 subtipos 4 (SYSMIS), 13 (nombres largos), 14 (cadenas >255 bytes), 20 (codificación),
 * y descompresión continua por bytecode SPSS (compression=0 y compression=1), además de
 * recuperación automática de UTF-8 / Windows-1252 para tildes y eñes.
 */
'use strict';

(function (global) {
  function decodeBytes(bytes, encoding) {
    const clean = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    // Recortar en primer byte nulo si existe
    let end = clean.length;
    for (let i = 0; i < clean.length; i++) {
      if (clean[i] === 0) { end = i; break; }
    }
    const slice = clean.subarray(0, end);
    const enc = (encoding || 'utf-8').toLowerCase();
    try {
      if (enc === 'utf-8' || enc === 'utf8' || enc === '65001') {
        const s = new TextDecoder('utf-8', { fatal: true }).decode(slice);
        return s.replace(/\s+$/g, '');
      }
    } catch (e) {
      // Si falla UTF-8 estricto, intentar Windows-1252
      try {
        return new TextDecoder('windows-1252', { fatal: false }).decode(slice).replace(/\s+$/g, '');
      } catch (e2) { /* fallback abajo */ }
    }
    try {
      return new TextDecoder(enc === 'windows-1252' || enc === 'cp1252' ? 'windows-1252' : enc, { fatal: false })
        .decode(slice).replace(/\s+$/g, '');
    } catch (e) {
      return new TextDecoder('windows-1252', { fatal: false }).decode(slice).replace(/\s+$/g, '');
    }
  }

  function decodeRawSlotBytes(bytes, encoding) {
    // Decodificación para una cadena completa ya ensamblada (puede tener NUL internos en segmentos VLS)
    const clean = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let end = clean.length;
    while (end > 0 && (clean[end - 1] === 0 || clean[end - 1] === 32)) end--;
    const slice = clean.subarray(0, end);
    if (!slice.length) return '';
    const enc = (encoding || 'utf-8').toLowerCase();
    if (enc === 'utf-8' || enc === 'utf8' || enc === '65001') {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(slice).replace(/\0/g, '').trimEnd();
      } catch (e) {
        return new TextDecoder('windows-1252', { fatal: false }).decode(slice).replace(/\0/g, '').trimEnd();
      }
    }
    try {
      return new TextDecoder(enc, { fatal: false }).decode(slice).replace(/\0/g, '').trimEnd();
    } catch (e) {
      return new TextDecoder('windows-1252', { fatal: false }).decode(slice).replace(/\0/g, '').trimEnd();
    }
  }

  async function inflateZlibBytes(compressedBytes) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Este navegador no soporta DecompressionStream para archivos .sav comprimidos con ZLIB ($FL3). Guárdelo sin comprimir o use Chrome/Edge/Firefox reciente.');
    }
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const reader = ds.readable.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const ch of chunks) {
      out.set(ch, off);
      off += ch.byteLength;
    }
    return out;
  }

  async function decompressZsavStream(data, view, dataStart, le) {
    const rI32At = off => view.getInt32(off, le);
    const rU32At = off => view.getUint32(off, le);
    const rI64At = off => {
      const lo = rU32At(le ? off : off + 4);
      const hi = rI32At(le ? off + 4 : off);
      return hi * 4294967296 + lo;
    };
    if (dataStart + 24 > data.length) {
      throw new Error('Cabecera ZLIB ($FL3) incompleta en el archivo .sav.');
    }
    const ztrailerOfs = rI64At(dataStart + 8);
    if (ztrailerOfs < dataStart || ztrailerOfs + 24 > data.length) {
      throw new Error('Tabla de bloques ZLIB ($FL3) no válida en el archivo .sav.');
    }
    const zBias = Math.abs(rI64At(ztrailerOfs));
    const nBlocks = rI32At(ztrailerOfs + 20);
    if (nBlocks <= 0 || ztrailerOfs + 24 + nBlocks * 24 > data.length) {
      throw new Error('Número de bloques ZLIB no válido en el archivo .sav.');
    }
    const blocks = [];
    let totalBytes = 0;
    for (let i = 0; i < nBlocks; i++) {
      const entryOff = ztrailerOfs + 24 + i * 24;
      const compOfs = rI64At(entryOff + 8);
      const compSz = rI32At(entryOff + 20);
      if (compOfs < 0 || compSz <= 0 || compOfs + compSz > data.length) {
        throw new Error(`Bloque ZLIB ${i} fuera de rango en el archivo .sav.`);
      }
      const inflated = await inflateZlibBytes(data.subarray(compOfs, compOfs + compSz));
      blocks.push(inflated);
      totalBytes += inflated.byteLength;
    }
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const b of blocks) {
      combined.set(b, offset);
      offset += b.byteLength;
    }
    return { stream: combined, zBias: zBias || 100 };
  }

  function decodeBytecodeCases(stream, nSlots, slots, targetCases, bias, le, isSysmisNum) {
    const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
    const rF64 = off => view.getFloat64(off, le);
    const rawSlotCases = [];
    let dPos = 0;
    let instrBlock = null;
    let instrPos = 8;
    let eofReached = false;

    const nextByte = () => {
      while (true) {
        if (instrPos >= 8) {
          if (dPos + 8 > stream.length) return -1;
          instrBlock = stream.subarray(dPos, dPos + 8);
          dPos += 8;
          instrPos = 0;
        }
        const code = instrBlock[instrPos++];
        if (code === 0) continue;
        return code;
      }
    };

    for (let c = 0; c < targetCases && !eofReached; c++) {
      const caseSlots = new Array(nSlots);
      let filled = 0;
      for (let s = 0; s < nSlots; s++) {
        const code = nextByte();
        if (code === -1 || code === 252) {
          eofReached = true;
          break;
        }
        const slotMeta = slots[s];
        const isNumericSlot = slotMeta && slotMeta.typeVal === 0;
        if (code === 255) {
          // 255 = SYSMIS en especificación SPSS .sav
          caseSlots[s] = isNumericSlot ? null : new Uint8Array(8).fill(32);
        } else if (code === 253) {
          if (dPos + 8 > stream.length) { eofReached = true; break; }
          if (isNumericSlot) {
            const val = rF64(dPos);
            caseSlots[s] = isSysmisNum(val) ? null : val;
          } else {
            caseSlots[s] = stream.slice(dPos, dPos + 8);
          }
          dPos += 8;
        } else if (code === 254) {
          caseSlots[s] = isNumericSlot ? null : new Uint8Array(8).fill(32);
        } else {
          caseSlots[s] = isNumericSlot ? (code - bias) : new Uint8Array(8).fill(32);
        }
        filled++;
      }
      if (filled === nSlots) {
        rawSlotCases.push(caseSlots);
      } else {
        break;
      }
    }
    return rawSlotCases;
  }

  function parseSavFile(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength < 176) {
      throw new Error('Archivo .sav demasiado pequeño o dañado.');
    }
    const data = new Uint8Array(arrayBuffer);
    const view = new DataView(arrayBuffer);
    const magic = String.fromCharCode(data[0], data[1], data[2], data[3]);
    if (magic !== '$FL2' && magic !== '$FL3') {
      throw new Error('Formato SPSS .sav no válido (se esperaba firma $FL2 o $FL3).');
    }

    let le = true;
    const layoutLe = view.getInt32(64, true);
    const layoutBe = view.getInt32(64, false);
    if (layoutLe !== 2 && layoutLe !== 3 && (layoutBe === 2 || layoutBe === 3)) {
      le = false;
    }

    const rI32 = off => view.getInt32(off, le);
    const rF64 = off => view.getFloat64(off, le);

    const nominalCaseSize = rI32(68);
    const compression = rI32(72);
    const ncasesHeader = rI32(80);
    const bias = rF64(84) || 100;
    const fileLabelBytes = data.slice(109, 173);

    let sysmisVal = -Number.MAX_VALUE;
    let encoding = 'utf-8';
    let hasExplicitEncoding = false;
    let ncasesExt = -1;

    // Cada elemento de `slots` representa un bloque de 8 bytes del registro de caso.
    // `vars` agrupa las variables reales (excluyendo ranuras de continuación typeVal === -1).
    const slots = [];
    const vars = [];
    const pendingValLabels = [];
    const longNamesMap = {}; // SHORT -> Long
    const vlsMap = {};       // SHORT -> byteLength
    const rawVarLabelsByShort = {};
    const rawMissingByShort = {};

    let pos = 176;
    let dataStart = -1;

    while (pos + 4 <= data.length) {
      const recType = rI32(pos);
      pos += 4;

      if (recType === 999) {
        if (pos + 4 <= data.length) pos += 4; // filler 4 bytes
        dataStart = pos;
        break;
      }

      if (recType === 2) {
        if (pos + 28 > data.length) break;
        const typeVal = rI32(pos);
        const hasLabel = rI32(pos + 4);
        const missingCode = rI32(pos + 8);
        const nameBytes = data.slice(pos + 20, pos + 28);
        pos += 28;

        let varLabelBytes = null;
        if (hasLabel === 1) {
          if (pos + 4 > data.length) break;
          const lblLen = rI32(pos);
          pos += 4;
          if (lblLen > 0 && pos + lblLen <= data.length) {
            varLabelBytes = data.slice(pos, pos + lblLen);
          }
          pos += Math.ceil(Math.max(0, lblLen) / 4) * 4;
        }

        const missRaw = [];
        if (missingCode !== 0) {
          const nMiss = Math.abs(missingCode);
          for (let m = 0; m < nMiss; m++) {
            if (pos + 8 > data.length) break;
            if (typeVal === 0) {
              missRaw.push(rF64(pos));
            } else {
              missRaw.push(data.slice(pos, pos + 8));
            }
            pos += 8;
          }
        }

        const slotIdx = slots.length; // 0-based
        if (typeVal === -1) {
          // Ranura de continuación de cadena larga
          slots.push({ isContinuation: true, typeVal: -1, varIndex: vars.length - 1 });
          if (vars.length > 0) vars[vars.length - 1].slotCount++;
        } else {
          const shortName = decodeBytes(nameBytes, 'utf-8') || ('VAR_' + (vars.length + 1));
          const varObj = {
            index: vars.length,
            firstSlot1Based: slotIdx + 1,
            shortName,
            longName: shortName,
            typeVal, // 0 = numérico, >0 = cadena
            slotCount: 1,
            varLabelBytes,
            missingCode,
            missRaw
          };
          vars.push(varObj);
          slots.push({ isContinuation: false, typeVal, varIndex: varObj.index });
          if (varLabelBytes) rawVarLabelsByShort[shortName] = varLabelBytes;
          if (missRaw.length) rawMissingByShort[shortName] = { missingCode, missRaw, typeVal };
        }
      } else if (recType === 3) {
        if (pos + 4 > data.length) break;
        const nLabels = rI32(pos);
        pos += 4;
        const entries = [];
        for (let l = 0; l < nLabels; l++) {
          if (pos + 9 > data.length) break;
          const rawValBytes = data.slice(pos, pos + 8);
          const valNum = rF64(pos);
          const lblLen = data[pos + 8];
          pos += 9;
          const totalAfterVal = 1 + lblLen;
          const padBytes = (8 - (totalAfterVal % 8)) % 8;
          const lblBytes = data.slice(pos, pos + lblLen);
          pos += lblLen + padBytes;
          entries.push({ valNum, rawValBytes, lblBytes });
        }
        pendingValLabels.push({ entries, slotIndices: [] });
      } else if (recType === 4) {
        if (pos + 4 > data.length) break;
        const nVars = rI32(pos);
        pos += 4;
        const slotList = [];
        for (let i = 0; i < nVars; i++) {
          if (pos + 4 > data.length) break;
          slotList.push(rI32(pos)); // 1-based slot index
          pos += 4;
        }
        if (pendingValLabels.length > 0) {
          pendingValLabels[pendingValLabels.length - 1].slotIndices = slotList;
        }
      } else if (recType === 6) {
        if (pos + 4 > data.length) break;
        const nLines = rI32(pos);
        pos += 4 + Math.max(0, nLines) * 80;
      } else if (recType === 7) {
        if (pos + 12 > data.length) break;
        const subtype = rI32(pos);
        const size = rI32(pos + 4);
        const count = rI32(pos + 8);
        pos += 12;
        const payloadLen = size * count;
        if (payloadLen < 0 || pos + payloadLen > data.length) break;
        const payload = data.slice(pos, pos + payloadLen);
        pos += payloadLen;

        if (subtype === 4 && size === 8 && count >= 1) {
          // Floating-point info: [0]=sysmis, [1]=highest, [2]=lowest
          const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
          sysmisVal = dv.getFloat64(0, le);
        } else if (subtype === 13) {
          // Long variable names: SHORT=Long\tSHORT2=Long2...
          const txt = new TextDecoder('utf-8', { fatal: false }).decode(payload);
          txt.split('\t').forEach(pair => {
            const eq = pair.indexOf('=');
            if (eq > 0) {
              const sName = pair.slice(0, eq).trim();
              const lName = pair.slice(eq + 1).replace(/\0/g, '').trim();
              if (sName && lName) longNamesMap[sName] = lName;
            }
          });
        } else if (subtype === 14) {
          // Very long strings: VAR=LEN\0\t...
          const txt = new TextDecoder('utf-8', { fatal: false }).decode(payload);
          txt.split('\t').forEach(pair => {
            const cleanPair = pair.replace(/\0/g, '').trim();
            const eq = cleanPair.indexOf('=');
            if (eq > 0) {
              const vName = cleanPair.slice(0, eq).trim();
              const vLen = parseInt(cleanPair.slice(eq + 1).trim(), 10);
              if (vName && Number.isFinite(vLen) && vLen > 0) vlsMap[vName] = vLen;
            }
          });
        } else if (subtype === 16 && size === 8 && count >= 2) {
          // Extended number of cases: [0..8] = element_count (1), [8..16] = ncases (64-bit)
          const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
          const readU64 = (off) => {
            const lo = dv.getUint32(le ? off : off + 4, le);
            const hi = dv.getUint32(le ? off + 4 : off, le);
            return hi * 4294967296 + lo;
          };
          const elemCount = readU64(0);
          const n64 = readU64(8);
          if (elemCount >= 1 && n64 > 0 && n64 < 50000000) {
            ncasesExt = n64;
          } else if (ncasesHeader > 0 && n64 === 0) {
            ncasesExt = ncasesHeader;
          }
        } else if (subtype === 20) {
          const enc = decodeBytes(payload, 'ascii').trim();
          if (enc) {
            encoding = enc;
            hasExplicitEncoding = true;
          }
        }
      } else {
        throw new Error(`Registro .sav no soportado (tipo ${recType} en byte ${pos - 4}).`);
      }
    }

    if (dataStart < 0) {
      throw new Error('No se encontró el marcador de inicio de datos (registro 999) en el archivo .sav.');
    }

    if (!hasExplicitEncoding) {
      let hasInvalidUtf8 = false;
      const samples = [fileLabelBytes];
      vars.forEach(v => { if (v.varLabelBytes) samples.push(v.varLabelBytes); });
      pendingValLabels.forEach(g => g.entries.forEach(e => samples.push(e.lblBytes)));
      const utf8Strict = new TextDecoder('utf-8', { fatal: true });
      for (const sBytes of samples) {
        if (!sBytes || !sBytes.length) continue;
        let hasHigh = false;
        for (let i = 0; i < sBytes.length; i++) { if (sBytes[i] >= 0x80) { hasHigh = true; break; } }
        if (!hasHigh) continue;
        try { utf8Strict.decode(sBytes); } catch (e) { hasInvalidUtf8 = true; break; }
      }
      encoding = hasInvalidUtf8 ? 'windows-1252' : 'utf-8';
    }

    // Construir mapa de variables lógicas fusionando segmentos VLS (registro 7 subtipo 14)
    const logicalVars = [];
    for (let vi = 0; vi < vars.length; vi++) {
      const v = vars[vi];
      const vlsLen = vlsMap[v.shortName] || (longNamesMap[v.shortName] && vlsMap[longNamesMap[v.shortName]]) || 0;
      if (v.typeVal > 0 && vlsLen > 255) {
        const nSegs = Math.ceil(vlsLen / 252);
        const segments = [{ firstSlot1Based: v.firstSlot1Based, slotCount: v.slotCount, typeVal: v.typeVal }];
        let totalSlots = v.slotCount;
        for (let k = 1; k < nSegs && (vi + k) < vars.length; k++) {
          const segV = vars[vi + k];
          if (segV.typeVal <= 0) break;
          segments.push({ firstSlot1Based: segV.firstSlot1Based, slotCount: segV.slotCount, typeVal: segV.typeVal });
          totalSlots += segV.slotCount;
        }
        logicalVars.push(Object.assign({}, v, { vlsLen, segments, slotCount: totalSlots }));
        vi += segments.length - 1;
      } else {
        logicalVars.push(Object.assign({}, v, {
          vlsLen: 0,
          segments: [{ firstSlot1Based: v.firstSlot1Based, slotCount: v.slotCount, typeVal: v.typeVal }]
        }));
      }
    }

    // Construir mapa 1-based slot -> variable lógica
    const slotToVar = {};
    const usedNames = new Set();
    logicalVars.forEach(v => {
      let nm = longNamesMap[v.shortName] || v.shortName;
      if (usedNames.has(nm)) {
        let k = 2;
        while (usedNames.has(`${nm}_${k}`)) k++;
        nm = `${nm}_${k}`;
      }
      usedNames.add(nm);
      v.longName = nm;
      slotToVar[v.firstSlot1Based] = v;
    });

    // Metadatos finales decodificados
    const varOrder = logicalVars.map(v => v.longName);
    const varTypes = {};
    const varLabels = {};
    const valueLabels = {};
    const missingValues = {};

    logicalVars.forEach(v => {
      const effectiveLen = v.vlsLen || vlsMap[v.shortName] || vlsMap[v.longName] || v.typeVal;
      varTypes[v.longName] = v.typeVal === 0 ? 'numeric' : `A${effectiveLen}`;
      if (v.varLabelBytes) {
        const lbl = decodeBytes(v.varLabelBytes, encoding);
        if (lbl) varLabels[v.longName] = lbl;
      }
      if (v.missingCode !== 0 && v.missRaw.length) {
        if (v.typeVal === 0) {
          if (v.missingCode === -2 && v.missRaw.length >= 2) {
            missingValues[v.longName] = { values: [], ranges: [[v.missRaw[0], v.missRaw[1]]] };
          } else if (v.missingCode === -3 && v.missRaw.length >= 3) {
            missingValues[v.longName] = { values: [v.missRaw[2]], ranges: [[v.missRaw[0], v.missRaw[1]]] };
          } else {
            missingValues[v.longName] = { values: v.missRaw.slice(), ranges: [] };
          }
        } else {
          missingValues[v.longName] = {
            values: v.missRaw.map(b => decodeBytes(b, encoding)),
            ranges: []
          };
        }
      }
    });

    pendingValLabels.forEach(grp => {
      grp.slotIndices.forEach(sIdx => {
        const v = slotToVar[sIdx];
        if (!v) return;
        const map = valueLabels[v.longName] || {};
        grp.entries.forEach(e => {
          const key = v.typeVal === 0 ? String(e.valNum) : decodeBytes(e.rawValBytes, encoding);
          const text = decodeBytes(e.lblBytes, encoding);
          if (key !== '' && text !== '') map[key] = text;
        });
        if (Object.keys(map).length) valueLabels[v.longName] = map;
      });
    });

    const nSlots = slots.length || nominalCaseSize;
    if (nSlots <= 0) throw new Error('No se encontraron variables en el diccionario del archivo .sav.');

    const isSysmisNum = val => (
      !Number.isFinite(val) ||
      val === sysmisVal ||
      val <= -1e300 ||
      Math.abs(val) > 1e300
    );

    const targetCases = ncasesExt > 0 ? ncasesExt : (ncasesHeader > 0 ? ncasesHeader : 2000000);

    const buildSavResult = (slotCases) => {
      const rows = slotCases.map(caseSlots => {
        const row = new Array(logicalVars.length);
        for (let vi = 0; vi < logicalVars.length; vi++) {
          const v = logicalVars[vi];
          const sStart = v.firstSlot1Based - 1;
          if (v.typeVal === 0) {
            const val = caseSlots[sStart];
            row[vi] = val == null ? '' : val;
          } else if (v.segments && v.segments.length > 1) {
            // Cada segmento no final de VLS almacena 255 bytes útiles en sus 32 ranuras (el byte 256 es relleno)
            const parts = [];
            let totalLen = 0;
            for (let si = 0; si < v.segments.length; si++) {
              const seg = v.segments[si];
              const segBytes = new Uint8Array(seg.slotCount * 8);
              const segStart = seg.firstSlot1Based - 1;
              for (let k = 0; k < seg.slotCount; k++) {
                const chunk = caseSlots[segStart + k];
                if (chunk instanceof Uint8Array) segBytes.set(chunk, k * 8);
                else segBytes.fill(32, k * 8, (k + 1) * 8);
              }
              const usefulLen = si < v.segments.length - 1
                ? Math.min(255, segBytes.length)
                : Math.min(seg.typeVal, segBytes.length);
              const slice = segBytes.subarray(0, usefulLen);
              parts.push(slice);
              totalLen += slice.length;
            }
            const combined = new Uint8Array(totalLen);
            let off = 0;
            for (const p of parts) { combined.set(p, off); off += p.length; }
            const trimmed = v.vlsLen > 0 && v.vlsLen < combined.length ? combined.subarray(0, v.vlsLen) : combined;
            row[vi] = decodeRawSlotBytes(trimmed, encoding);
          } else {
            const totalBytes = v.slotCount * 8;
            const buf = new Uint8Array(totalBytes);
            for (let k = 0; k < v.slotCount; k++) {
              const chunk = caseSlots[sStart + k];
              if (chunk instanceof Uint8Array) buf.set(chunk, k * 8);
              else buf.fill(32, k * 8, (k + 1) * 8);
            }
            const strLen = v.typeVal;
            const trimmed = strLen > 0 && strLen < buf.length ? buf.subarray(0, strLen) : buf;
            row[vi] = decodeRawSlotBytes(trimmed, encoding);
          }
        }
        return row;
      });
      const inlineRows = [varOrder.slice()].concat(rows);
      return {
        sourceType: 'sav',
        fileLabel: decodeBytes(fileLabelBytes, encoding),
        encoding,
        varOrder,
        varTypes,
        varLabels,
        valueLabels,
        missingValues,
        recodes: [],
        computes: [],
        scales: {},
        inlineRows
      };
    };

    let rawSlotCases = [];
    let dPos = dataStart;

    if (compression === 1) {
      rawSlotCases = decodeBytecodeCases(data.subarray(dataStart), nSlots, slots, targetCases, bias, le, isSysmisNum);
    } else if (compression === 0) {
      const stride = nSlots * 8;
      for (let c = 0; c < targetCases && dPos + stride <= data.length; c++) {
        const caseSlots = new Array(nSlots);
        for (let s = 0; s < nSlots; s++) {
          const slotMeta = slots[s];
          const off = dPos + s * 8;
          if (slotMeta && slotMeta.typeVal === 0) {
            const val = rF64(off);
            caseSlots[s] = isSysmisNum(val) ? null : val;
          } else {
            caseSlots[s] = data.slice(off, off + 8);
          }
        }
        rawSlotCases.push(caseSlots);
        dPos += stride;
      }
    } else if (compression === 2) {
      return {
        _needsZlibAsync: true,
        data, view, dataStart, le, nSlots, slots, targetCases, bias, isSysmisNum,
        buildSavResult
      };
    } else {
      throw new Error(`Modo de compresión .sav desconocido (${compression}).`);
    }

    return buildSavResult(rawSlotCases);
  }

  async function parseSavFileAsync(arrayBuffer) {
    const res = parseSavFile(arrayBuffer);
    if (!res || !res._needsZlibAsync) return res;
    const { data, view, dataStart, le, nSlots, slots, targetCases, bias, isSysmisNum, buildSavResult } = res;
    const { stream, zBias } = await decompressZsavStream(data, view, dataStart, le);
    const effectiveBias = Number.isFinite(zBias) && zBias > 0 ? zBias : (bias || 100);
    const slotCases = decodeBytecodeCases(stream, nSlots, slots, targetCases, effectiveBias, le, isSysmisNum);
    return buildSavResult(slotCases);
  }

  global.EYASavParser = {
    parseSavFile,
    parseSavFileAsync
  };
})(window);
