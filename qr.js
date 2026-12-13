(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.MiseQR = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // ISO/IEC 18004 QR Code encoder — Byte mode, Versions 1..20, ECC Levels L and M.

  const ECC_FORMAT_BITS = { L: 1, M: 0 };

  const ECC_CODEWORDS_PER_BLOCK = {
    L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28],
    M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26],
  };

  const NUM_ERROR_CORRECTION_BLOCKS = {
    L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8],
    M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16],
  };

  const ALIGNMENT_PATTERNS = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70],
    [6, 26, 50, 74],
    [6, 30, 54, 78],
    [6, 30, 56, 82],
    [6, 30, 58, 86],
    [6, 34, 62, 90],
  ];

  function totalRawModules(ver) {
    const size = ver * 4 + 17;
    let total = size * size - 192 - 2 * (size - 16) - 31;
    if (ver >= 7) total -= 36;
    if (ver >= 2) {
      const n = ALIGNMENT_PATTERNS[ver].length;
      total -= 25 * (n * n - 3) - 10 * (n - 2);
    }
    return total;
  }

  function dataCodewordCapacity(ver, ecc) {
    const totalCw = Math.floor(totalRawModules(ver) / 8);
    return totalCw - ECC_CODEWORDS_PER_BLOCK[ecc][ver] * NUM_ERROR_CORRECTION_BLOCKS[ecc][ver];
  }

  function gfMul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  function rsGeneratorPoly(degree) {
    const result = new Uint8Array(degree);
    result[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < degree; j++) {
        result[j] = gfMul(result[j], root);
        if (j + 1 < degree) result[j] ^= result[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return result;
  }

  function rsRemainder(data, genPoly) {
    const degree = genPoly.length;
    const rem = new Uint8Array(degree);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[degree - 1] = 0;
      for (let j = 0; j < degree; j++) {
        rem[j] ^= gfMul(genPoly[j], factor);
      }
    }
    return rem;
  }

  function appendBits(bits, val, len) {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  }

  function buildCodewords(utf8Bytes, ver, ecc) {
    const dataCap = dataCodewordCapacity(ver, ecc);
    const dataCapBits = dataCap * 8;
    const countBits = ver <= 9 ? 8 : 16;

    const bits = [];
    appendBits(bits, 0b0100, 4); // Byte mode
    appendBits(bits, utf8Bytes.length, countBits);
    for (let i = 0; i < utf8Bytes.length; i++) {
      appendBits(bits, utf8Bytes[i], 8);
    }

    // Terminator (up to 4 zero bits)
    const termLen = Math.min(4, dataCapBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);

    // Pad to byte boundary
    while (bits.length % 8 !== 0) bits.push(0);

    // Pad alternating 0xEC, 0x11
    for (let pad = 0xec; bits.length < dataCapBits; pad ^= 0xec ^ 0x11) {
      appendBits(bits, pad, 8);
    }

    const dataBytes = new Uint8Array(dataCap);
    for (let i = 0; i < dataCap; i++) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
      dataBytes[i] = b;
    }

    // Split into RS blocks & interleave
    const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecc][ver];
    const eccLen = ECC_CODEWORDS_PER_BLOCK[ecc][ver];
    const totalCw = Math.floor(totalRawModules(ver) / 8);
    const numShortBlocks = numBlocks - (totalCw % numBlocks);
    const shortBlockTotalLen = Math.floor(totalCw / numBlocks);
    const shortDataLen = shortBlockTotalLen - eccLen;

    const gen = rsGeneratorPoly(eccLen);
    const dataBlocks = [];
    const eccBlocks = [];
    let offset = 0;
    for (let i = 0; i < numBlocks; i++) {
      const len = shortDataLen + (i < numShortBlocks ? 0 : 1);
      const block = dataBytes.subarray(offset, offset + len);
      offset += len;
      dataBlocks.push(block);
      eccBlocks.push(rsRemainder(block, gen));
    }

    const out = new Uint8Array(totalCw);
    let k = 0;
    const maxDataLen = shortDataLen + (numShortBlocks < numBlocks ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < numBlocks; b++) {
        if (i < dataBlocks[b].length) out[k++] = dataBlocks[b][i];
      }
    }
    for (let i = 0; i < eccLen; i++) {
      for (let b = 0; b < numBlocks; b++) {
        out[k++] = eccBlocks[b][i];
      }
    }
    return out;
  }

  function makeGrid(size) {
    return {
      size,
      modules: new Uint8Array(size * size),
      isFunc: new Uint8Array(size * size),
      setFunc(x, y, dark) {
        const idx = y * size + x;
        this.modules[idx] = dark ? 1 : 0;
        this.isFunc[idx] = 1;
      },
      get(x, y) {
        return this.modules[y * size + x];
      },
    };
  }

  function drawFinder(grid, cx, cy) {
    const s = grid.size;
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || x >= s || y < 0 || y >= s) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        grid.setFunc(x, y, dist !== 2 && dist !== 4);
      }
    }
  }

  function drawAlignment(grid, cx, cy) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        grid.setFunc(cx + dx, cy + dy, dist !== 1);
      }
    }
  }

  function drawFormatBits(grid, ecc, mask) {
    const s = grid.size;
    const data = (ECC_FORMAT_BITS[ecc] << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;

    for (let i = 0; i <= 5; i++) grid.setFunc(8, i, ((bits >>> i) & 1) !== 0);
    grid.setFunc(8, 7, ((bits >>> 6) & 1) !== 0);
    grid.setFunc(8, 8, ((bits >>> 7) & 1) !== 0);
    grid.setFunc(7, 8, ((bits >>> 8) & 1) !== 0);
    for (let i = 9; i < 15; i++) grid.setFunc(14 - i, 8, ((bits >>> i) & 1) !== 0);

    for (let i = 0; i < 8; i++) grid.setFunc(s - 1 - i, 8, ((bits >>> i) & 1) !== 0);
    for (let i = 8; i < 15; i++) grid.setFunc(8, s - 15 + i, ((bits >>> i) & 1) !== 0);
    grid.setFunc(8, s - 8, true); // dark module
  }

  function drawVersionBits(grid, ver) {
    if (ver < 7) return;
    const s = grid.size;
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = s - 11 + (i % 3);
      const b = Math.floor(i / 3);
      grid.setFunc(a, b, dark);
      grid.setFunc(b, a, dark);
    }
  }

  function drawFunctionPatterns(grid, ver, ecc) {
    const s = grid.size;
    // Timing patterns
    for (let i = 0; i < s; i++) {
      grid.setFunc(6, i, i % 2 === 0);
      grid.setFunc(i, 6, i % 2 === 0);
    }
    // Finder patterns
    drawFinder(grid, 3, 3);
    drawFinder(grid, s - 4, 3);
    drawFinder(grid, 3, s - 4);

    // Alignment patterns
    const pos = ALIGNMENT_PATTERNS[ver];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) {
          continue;
        }
        drawAlignment(grid, pos[i], pos[j]);
      }
    }

    // Reserve format & version areas
    drawFormatBits(grid, ecc, 0);
    drawVersionBits(grid, ver);
  }

  function placeCodewords(grid, codewords) {
    const s = grid.size;
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    for (let right = s - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < s; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? s - 1 - vert : vert;
          const idx = y * s + x;
          if (!grid.isFunc[idx]) {
            let dark = 0;
            if (bitIdx < totalBits) {
              dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            grid.modules[idx] = dark;
          }
        }
      }
    }
  }

  function maskBit(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function applyMask(grid, mask) {
    const s = grid.size;
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const idx = y * s + x;
        if (!grid.isFunc[idx] && maskBit(mask, x, y)) {
          grid.modules[idx] ^= 1;
        }
      }
    }
  }

  function penaltyScore(grid) {
    const s = grid.size;
    const m = grid.modules;
    let penalty = 0;

    // N1: adjacent same-color runs in rows & cols
    for (let y = 0; y < s; y++) {
      let runColor = m[y * s];
      let runLen = 1;
      for (let x = 1; x < s; x++) {
        const c = m[y * s + x];
        if (c === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = c;
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }
    for (let x = 0; x < s; x++) {
      let runColor = m[x];
      let runLen = 1;
      for (let y = 1; y < s; y++) {
        const c = m[y * s + x];
        if (c === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = c;
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }

    // N2: 2x2 blocks
    for (let y = 0; y < s - 1; y++) {
      for (let x = 0; x < s - 1; x++) {
        const c = m[y * s + x];
        if (c === m[y * s + x + 1] && c === m[(y + 1) * s + x] && c === m[(y + 1) * s + x + 1]) {
          penalty += 3;
        }
      }
    }

    // N3: finder-like 1:1:3:1:1 with 4 light modules on either side
    const checkLine = (getVal) => {
      for (let i = 0; i <= s - 11; i++) {
        let bits = 0;
        for (let k = 0; k < 11; k++) bits = (bits << 1) | getVal(i + k);
        if (bits === 0b10111010000 || bits === 0b00001011101) penalty += 40;
      }
    };
    for (let y = 0; y < s; y++) checkLine((i) => m[y * s + i]);
    for (let x = 0; x < s; x++) checkLine((i) => m[i * s + x]);

    // N4: dark ratio balance
    let dark = 0;
    for (let i = 0; i < m.length; i++) dark += m[i];
    const total = m.length;
    const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    if (k > 0) penalty += k * 10;

    return penalty;
  }

  function encodeMatrix(text, eccLevel) {
    const ecc = eccLevel === "M" ? "M" : "L";
    const utf8 = new TextEncoder().encode(String(text));

    let ver = -1;
    for (let v = 1; v <= 20; v++) {
      const capBits = dataCodewordCapacity(v, ecc) * 8;
      const neededBits = 4 + (v <= 9 ? 8 : 16) + utf8.length * 8;
      if (neededBits <= capBits) {
        ver = v;
        break;
      }
    }
    if (ver === -1) {
      throw new Error(`QR payload too long (${utf8.length} bytes exceeds Version 20 capacity).`);
    }

    const codewords = buildCodewords(utf8, ver, ecc);
    const size = ver * 4 + 17;
    const grid = makeGrid(size);
    drawFunctionPatterns(grid, ver, ecc);
    placeCodewords(grid, codewords);

    let bestMask = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(grid, mask);
      drawFormatBits(grid, ecc, mask);
      const score = penaltyScore(grid);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
      }
      applyMask(grid, mask);
    }

    applyMask(grid, bestMask);
    drawFormatBits(grid, ecc, bestMask);

    return { size, version: ver, mask: bestMask, ecc, modules: grid.modules };
  }

  function toSvg(text, opts) {
    const o = opts || {};
    const ecc = o.ecc || "L";
    const quiet = Number.isInteger(o.quiet) && o.quiet >= 0 ? o.quiet : 4;
    const qr = encodeMatrix(text, ecc);
    const total = qr.size + quiet * 2;
    const parts = [];
    for (let y = 0; y < qr.size; y++) {
      for (let x = 0; x < qr.size; x++) {
        if (qr.modules[y * qr.size + x]) {
          parts.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
        }
      }
    }
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="Device pairing QR code" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${parts.join("")}" fill="#000000"/></svg>`,
      size: qr.size,
      version: qr.version,
    };
  }

  return {
    encodeMatrix,
    toSvg,
  };
});
