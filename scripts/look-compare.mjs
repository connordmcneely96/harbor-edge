#!/usr/bin/env node
// Before/after picture comparison (runway 307, part 1, issue #335).
// Compares PNG screenshots produced by scripts/look.mjs by pixel content.
// No network and no external dependencies (uses Node built-in zlib only).
//
// Tolerance: per-channel absolute difference <= 8 (out of 255) is ignored
// to absorb minor subpixel font smoothing / anti-aliasing across runs while
// still catching real color, text, layout, or moved-button changes.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

export const CHANNEL_TOLERANCE = 8;
export const MAX_PAIRS = 12;
/** Under this share a change is still listed, but marked small: a clock that moved on between two runs looks like this. */
export const SMALL_SHARE = 0.002;

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Tiny 3x5 uppercase bitmap font for "BEFORE" and "AFTER" labels.
const GLYPHS = {
  A: ["010", "101", "111", "101", "101"],
  B: ["110", "101", "110", "101", "110"],
  E: ["111", "100", "110", "100", "111"],
  F: ["111", "100", "110", "100", "100"],
  O: ["111", "101", "101", "101", "111"],
  R: ["110", "101", "110", "101", "101"],
  T: ["111", "010", "010", "010", "010"],
};

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode an 8-bit non-interlaced PNG (color types 0, 2, 4, 6) to RGBA pixels. */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33) throw new Error("invalid PNG size");
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error("invalid PNG signature");
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idats = [];
  while (pos + 8 <= buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) throw new Error("truncated PNG chunk");
    const data = buf.subarray(dataStart, dataEnd);
    pos = dataEnd + 4;
    if (type === "IHDR") {
      if (length < 13) throw new Error("invalid IHDR");
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idats.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0) {
    throw new Error("unsupported PNG format");
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (channels === 0) throw new Error("unsupported PNG color type");
  const raw = inflateSync(Buffer.concat(idats));
  const stride = width * channels;
  const expected = (stride + 1) * height;
  if (raw.length < expected) throw new Error("truncated PNG pixel data");
  const decoded = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[rowStart + x];
      const left = x >= channels ? decoded[outStart + x - channels] : 0;
      const up = y > 0 ? decoded[outStart - stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? decoded[outStart - stride + x - channels] : 0;
      if (filter === 0) decoded[outStart + x] = byte;
      else if (filter === 1) decoded[outStart + x] = (byte + left) & 0xff;
      else if (filter === 2) decoded[outStart + x] = (byte + up) & 0xff;
      else if (filter === 3) decoded[outStart + x] = (byte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) decoded[outStart + x] = (byte + paeth(left, up, upLeft)) & 0xff;
      else throw new Error(`unsupported PNG filter ${filter}`);
    }
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    const d = i * 4;
    if (channels === 4) {
      rgba[d] = decoded[s];
      rgba[d + 1] = decoded[s + 1];
      rgba[d + 2] = decoded[s + 2];
      rgba[d + 3] = decoded[s + 3];
    } else if (channels === 3) {
      rgba[d] = decoded[s];
      rgba[d + 1] = decoded[s + 1];
      rgba[d + 2] = decoded[s + 2];
      rgba[d + 3] = 255;
    } else if (channels === 2) {
      rgba[d] = decoded[s];
      rgba[d + 1] = decoded[s];
      rgba[d + 2] = decoded[s];
      rgba[d + 3] = decoded[s + 1];
    } else {
      rgba[d] = decoded[s];
      rgba[d + 1] = decoded[s];
      rgba[d + 2] = decoded[s];
      rgba[d + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

/** Encode an RGBA pixel buffer as a valid 8-bit PNG. */
export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = deflateSync(raw);
  return Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

function drawText(rgba, width, height, text, startX, startY, scale, color) {
  let cursorX = startX;
  for (const ch of text.toUpperCase()) {
    const glyph = GLYPHS[ch];
    if (!glyph) {
      cursorX += 2 * scale;
      continue;
    }
    for (let gy = 0; gy < glyph.length; gy++) {
      for (let gx = 0; gx < glyph[gy].length; gx++) {
        if (glyph[gy][gx] !== "1") continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const x = cursorX + gx * scale + sx;
            const y = startY + gy * scale + sy;
            if (x < 0 || x >= width || y < 0 || y >= height) continue;
            const idx = (y * width + x) * 4;
            rgba[idx] = color[0];
            rgba[idx + 1] = color[1];
            rgba[idx + 2] = color[2];
            rgba[idx + 3] = 255;
          }
        }
      }
    }
    cursorX += 4 * scale;
  }
}

/** Render a side-by-side PNG with "BEFORE" and "AFTER" labels at the top. */
export function makeSideBySidePng(beforeImg, afterImg) {
  const scale = Math.max(2, Math.round(beforeImg.width / 130)); // readable once a phone shrinks the picture
  const headerH = 5 * scale + 14;
  const gap = 4;
  const width = beforeImg.width + gap + afterImg.width;
  const height = headerH + Math.max(beforeImg.height, afterImg.height);
  const rgba = Buffer.alloc(width * height * 4);
  // Dark neutral background.
  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    rgba[idx] = 28;
    rgba[idx + 1] = 30;
    rgba[idx + 2] = 36;
    rgba[idx + 3] = 255;
  }
  // Labels in the header bar.
  drawText(rgba, width, height, "BEFORE", 6, 7, scale, [240, 244, 248]);
  drawText(rgba, width, height, "AFTER", beforeImg.width + gap + 6, 7, scale, [240, 244, 248]);
  // Copy before pixels.
  for (let y = 0; y < beforeImg.height; y++) {
    const srcOff = y * beforeImg.width * 4;
    const dstOff = (headerH + y) * width * 4;
    beforeImg.data.copy(rgba, dstOff, srcOff, srcOff + beforeImg.width * 4);
  }
  // Copy after pixels.
  for (let y = 0; y < afterImg.height; y++) {
    const srcOff = y * afterImg.width * 4;
    const dstOff = ((headerH + y) * width + beforeImg.width + gap) * 4;
    afterImg.data.copy(rgba, dstOff, srcOff, srcOff + afterImg.width * 4);
  }
  return encodePng(width, height, rgba);
}

/** Compare two decoded RGBA images by pixel content using CHANNEL_TOLERANCE. */
export function compareImages(beforeImg, afterImg, tolerance = CHANNEL_TOLERANCE) {
  if (beforeImg.width !== afterImg.width || beforeImg.height !== afterImg.height) {
    return {
      changed: true,
      sizeChanged: true,
      share: 1,
      area: {
        x: 0,
        y: 0,
        width: Math.max(beforeImg.width, afterImg.width),
        height: Math.max(beforeImg.height, afterImg.height),
      },
      size: {
        before: { width: beforeImg.width, height: beforeImg.height },
        after: { width: afterImg.width, height: afterImg.height },
      },
    };
  }
  const { width, height } = beforeImg;
  let changedPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const dr = Math.abs(beforeImg.data[idx] - afterImg.data[idx]);
      const dg = Math.abs(beforeImg.data[idx + 1] - afterImg.data[idx + 1]);
      const db = Math.abs(beforeImg.data[idx + 2] - afterImg.data[idx + 2]);
      const da = Math.abs(beforeImg.data[idx + 3] - afterImg.data[idx + 3]);
      if (dr > tolerance || dg > tolerance || db > tolerance || da > tolerance) {
        changedPixels++;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  const total = width * height;
  const share = total > 0 ? Math.max(changedPixels ? 0.0001 : 0, Math.round((changedPixels / total) * 10000) / 10000) : 0;
  const changed = changedPixels > 0;
  return {
    changed,
    sizeChanged: false,
    share,
    area: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
    size: { before: { width, height }, after: { width, height } },
  };
}

function listPngs(dir) {
  // A folder that isn't there must not read as "nothing changed".
  if (!dir || !existsSync(dir)) throw new Error(`no such folder: ${dir}`);
  return readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".png"))
    .sort((a, b) => a.localeCompare(b));
}

function writeAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

/** Compare two folders of PNG screenshots and write side-by-side PNGs + changes.json. */
export function compareFolders(beforeDir, afterDir, outDir, tolerance = CHANNEL_TOLERANCE) {
  const beforeFiles = new Set(listPngs(beforeDir));
  const afterFiles = new Set(listPngs(afterDir));
  const allNames = [...new Set([...beforeFiles, ...afterFiles])].sort((a, b) => a.localeCompare(b));
  if (allNames.length === 0) throw new Error("no pictures in either folder: nothing was compared");
  const findings = [];
  const unreadable = (screen, name) =>
    findings.push({ screen, file: name, status: "could not compare", share: 1, area: null, size: null, pair: null });

  for (const name of allNames) {
    const screen = name.replace(/\.png$/i, "");
    const inBefore = beforeFiles.has(name);
    const inAfter = afterFiles.has(name);

    if (inBefore !== inAfter) {
      const side = inAfter ? "after" : "before";
      let img;
      try {
        img = decodePng(readFileSync(join(inAfter ? afterDir : beforeDir, name)));
      } catch {
        unreadable(screen, name);
        continue;
      }
      findings.push({
        screen,
        file: name,
        status: inAfter ? "new" : "removed",
        share: 1,
        area: null,
        size: { [side]: { width: img.width, height: img.height } },
        pair: null,
      });
      continue;
    }

    let beforeImg;
    let afterImg;
    try {
      beforeImg = decodePng(readFileSync(join(beforeDir, name)));
      afterImg = decodePng(readFileSync(join(afterDir, name)));
    } catch {
      unreadable(screen, name);
      continue;
    }
    const cmp = compareImages(beforeImg, afterImg, tolerance);
    if (!cmp.changed) continue;
    findings.push({
      screen,
      file: name,
      status: "changed",
      share: cmp.share,
      area: cmp.area,
      size: cmp.size,
      sizeChanged: cmp.sizeChanged,
      small: cmp.share < SMALL_SHARE,
      pair: `${screen}-compare.png`,
      _beforeImg: beforeImg,
      _afterImg: afterImg,
    });
  }

  findings.sort((a, b) => b.share - a.share || a.screen.localeCompare(b.screen));
  // The limit is on pairs. A new, removed or unreadable screen makes no pair, so it is always named.
  const pairs = findings.filter((f) => f.pair);
  const kept = [...findings.filter((f) => !f.pair), ...pairs.slice(0, MAX_PAIRS)];
  const leftOut = Math.max(0, pairs.length - MAX_PAIRS);

  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    for (const item of kept) {
      if (item._beforeImg && item._afterImg && item.pair) {
        writeAtomic(join(outDir, item.pair), makeSideBySidePng(item._beforeImg, item._afterImg));
      }
    }
  }

  const changes = kept.map(({ _beforeImg, _afterImg, ...rest }) => rest);
  const summary = {
    tolerance,
    maxPairs: MAX_PAIRS,
    totalChanged: findings.length,
    leftOut,
    leftOutText: leftOut > 0 ? `${leftOut} more` : "",
    changes,
  };
  if (outDir) {
    writeAtomic(join(outDir, "changes.json"), JSON.stringify(summary, null, 2) + "\n");
  }
  return summary;
}

const SAYS = { changed: "Looks different", new: "New screen", removed: "Screen is gone", "could not compare": "Could not compare" };
/** The page a person reads on the run's Summary. "small" is usually a clock or a made-up time that moved on. */
export function comparePage(s) {
  if (!s) return "### Before and after\n\nCould not compare, so nobody knows yet whether a screen looks different.\n";
  const big = s.changes.filter((c) => !c.small), small = s.changes.filter((c) => c.small);
  const lines = ["### Before and after", ""];
  if (!s.totalChanged) return [...lines, "Every picture looks the same as before this change.", ""].join("\n");
  if (big.length) {
    lines.push("| Screen | What | How much of it |", "|---|---|---|");
    for (const c of big) lines.push(`| ${c.screen} | ${SAYS[c.status] ?? c.status} | ${c.status === "changed" ? `${Math.max(0.1, c.share * 100).toFixed(1)}%` : "-"} |`);
  } else lines.push("No screen looks clearly different.");
  if (small.length) lines.push("", `Tiny differences, often only a clock: ${small.map((c) => c.screen).join(", ")}.`);
  if (s.leftOut) lines.push("", `${s.leftOutText} changed and have no picture side by side.`);
  lines.push("", "The pictures are in the download named look, folder compare: before on the left, after on the right. A difference is not a fault. Look, then decide.", "");
  return lines.join("\n");
}

function parseArgs(argv) {
  const positional = [];
  let out = null, page = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") out = argv[++i] ?? null;
    else if (a === "--page") page = argv[++i] ?? null;
    else positional.push(a);
  }
  return { before: positional[0] ?? null, after: positional[1] ?? null, out, page };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.before || !args.after || !args.out) {
    process.stderr.write("Usage: node scripts/look-compare.mjs <before folder> <after folder> --out <folder> [--page <file>]\n");
    process.exit(1);
  }
  let summary;
  try {
    summary = compareFolders(resolve(args.before), resolve(args.after), resolve(args.out));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    if (args.page) writeAtomic(resolve(args.page), comparePage(null));
    process.exit(2);
  }
  if (args.page) writeAtomic(resolve(args.page), comparePage(summary));
  if (summary.leftOut > 0) {
    process.stdout.write(`Wrote ${summary.changes.length} change(s) (${summary.leftOutText}).\n`);
  } else {
    process.stdout.write(`Wrote ${summary.changes.length} change(s), ${summary.changes.filter((c) => c.small).length} of them small.\n`);
  }
}
