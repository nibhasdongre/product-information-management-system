"use client";

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { imageUrl, type Card } from "@/lib/supabase";

/** Builds the wishlist deck in the browser: template cover, product pages, template closing page.
 *  Every page carries the watermark and every product page the disclaimer. Output is split so that
 *  no file is over MAX_BYTES; each file is a complete deck with its own cover and closing page. */

export const DISCLAIMER =
  "Please get stock availability and pricing confirmation before placing your order via email sent to sales@4syz.com";
const MAX_BYTES = 5_000_000;      // 5 MB, counted the strict way so it also passes as 5 MiB
const PER_PAGE = 3;               // 3 per page; never fewer than 2 unless the wishlist has only 1
const IMAGE_PX = 900;             // longest side of each product photo in the PDF
const W = 960, H = 540;           // same page size as the template (16:9 slides)
const NAVY = rgb(0.0, 0.12, 0.38), GOLD = rgb(0.66, 0.51, 0.23), GREY = rgb(0.35, 0.35, 0.35);

export type DeckFile = { name: string; blob: Blob };
type Photo = { bytes: Uint8Array; w: number; h: number } | null;
type Assets = { template: Uint8Array; watermark: Uint8Array };

export async function buildDeck(items: Card[], presentedTo: string | null): Promise<DeckFile[]> {
  const [template, watermark] = await Promise.all(["/deck/template.pdf", "/deck/watermark.png"].map(fetchBytes));
  const assets = { template, watermark };
  const photos = await mapPool(items, 4, loadPhoto);
  const pages = paginate(items.map((card, i) => ({ card, photo: photos[i] })));
  const date = new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

  // Greedy split by estimated size (photos are nearly all of it), then confirm with the real size.
  const base = (await render([], assets, presentedTo, date)).length;
  const parts: Uint8Array[] = [];
  let start = 0;
  while (start < pages.length || parts.length === 0) {
    let end = start, size = base;
    while (end < pages.length) {
      const add = pages[end].reduce((s, x) => s + (x.photo?.bytes.length ?? 0) + 3000, 0);
      if (end > start && size + add > MAX_BYTES * 0.95) break;
      size += add; end++;
    }
    let bytes = await render(pages.slice(start, end), assets, presentedTo, date);
    while (bytes.length > MAX_BYTES && end - start > 1) bytes = await render(pages.slice(start, --end), assets, presentedTo, date);
    parts.push(bytes);
    start = end;
  }

  const stem = `giftsyz-deck-${new Date().toISOString().slice(0, 10)}`;
  return parts.map((bytes, i) => ({
    name: parts.length === 1 ? `${stem}.pdf` : `${stem}-part-${i + 1}-of-${parts.length}.pdf`,
    blob: new Blob([bytes as BlobPart], { type: "application/pdf" }),
  }));
}

type Slot = { card: Card; photo: Photo };

/** Groups of 3; if that leaves a single product on the last page, the last two pages take 2 each. */
function paginate(slots: Slot[]): Slot[][] {
  const pages: Slot[][] = [];
  for (let i = 0; i < slots.length; i += PER_PAGE) pages.push(slots.slice(i, i + PER_PAGE));
  const last = pages[pages.length - 1];
  if (pages.length > 1 && last.length === 1) last.unshift(pages[pages.length - 2].pop()!);
  return pages;
}

async function render(pages: Slot[][], a: Assets, presentedTo: string | null, date: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const tpl = await PDFDocument.load(a.template);
  const [cover, closing] = await doc.copyPages(tpl, [0, tpl.getPageCount() - 1]);
  const mark = await doc.embedPng(a.watermark);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  const watermark = (p: PDFPage) => {
    const s = 420 / mark.width;
    p.drawImage(mark, { x: (p.getWidth() - 420) / 2, y: (p.getHeight() - mark.height * s) / 2, width: 420, height: mark.height * s, opacity: 0.15 });
  };

  doc.addPage(cover);
  // Fill the "Presented to" and "Date" blanks on the cover.
  const white = rgb(0.85, 0.88, 0.95);
  if (presentedTo) cover.drawText(fit(clean(presentedTo, italic), italic, 9, 140), { x: 126, y: 10, size: 9, font: italic, color: white });
  cover.drawText(date, { x: 312, y: 10, size: 9, font: italic, color: white });
  watermark(cover);

  for (const slots of pages) {
    const p = doc.addPage([W, H]);
    p.drawText("Your selection", { x: 40, y: H - 46, size: 18, font: bold, color: NAVY });
    p.drawLine({ start: { x: 40, y: H - 58 }, end: { x: W - 40, y: H - 58 }, thickness: 0.75, color: GOLD });

    const gap = 30, colW = (W - 80 - gap * (slots.length - 1)) / slots.length;
    const boxW = Math.min(colW, 280), boxH = 300, top = H - 80;
    for (const [i, { card, photo }] of slots.entries()) {
      const cx = 40 + i * (colW + gap) + colW / 2;
      if (photo) {
        const img = await doc.embedJpg(photo.bytes);
        const s = Math.min(boxW / photo.w, boxH / photo.h);
        p.drawImage(img, { x: cx - (photo.w * s) / 2, y: top - boxH + (boxH - photo.h * s) / 2, width: photo.w * s, height: photo.h * s });
      } else {
        p.drawRectangle({ x: cx - boxW / 2, y: top - boxH, width: boxW, height: boxH, color: rgb(0.95, 0.94, 0.91) });
        centre(p, "Image coming soon", cx, top - boxH / 2, 11, font, GREY);
      }
      const name = [card.product_name, card.variant].map((t) => clean(t ?? "", bold)).filter(Boolean).join(", ");
      let y = top - boxH - 26;
      for (const line of wrap(name, bold, 13, colW, 2)) { centre(p, line, cx, y, 13, bold, NAVY); y -= 17; }
      centre(p, clean(price(card), bold), cx, y - 4, 14, bold, GOLD);
    }

    p.drawLine({ start: { x: 40, y: 34 }, end: { x: W - 40, y: 34 }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });
    centre(p, DISCLAIMER, W / 2, 18, 9, italic, GREY);
    watermark(p);                 // last, so it sits over the photos too
  }

  doc.addPage(closing);
  watermark(closing);
  return doc.save();
}

function price(c: Card) {
  const amount = new Intl.NumberFormat("en-IN", {
    style: "currency", currency: c.price_currency || "INR", currencyDisplay: "code",
    maximumFractionDigits: Number.isInteger(c.price_amount) ? 0 : 2,
  }).format(c.price_amount);
  return `Price: ${amount}${c.uom ? ` per ${c.uom}` : ""}`;
}

/** Standard PDF fonts cover Latin text only; drop anything they cannot draw. */
function clean(text: string, font: PDFFont) {
  const ok = new Set(font.getCharacterSet());
  return [...text.replace(/\s+/g, " ")].filter((ch) => ok.has(ch.codePointAt(0)!)).join("").trim();
}

function fit(text: string, font: PDFFont, size: number, max: number) {
  if (font.widthOfTextAtSize(text, size) <= max) return text;
  while (text && font.widthOfTextAtSize(text + "...", size) > max) text = text.slice(0, -1);
  return text + "...";
}

function wrap(text: string, font: PDFFont, size: number, max: number, maxLines: number) {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(" ")) {
    const next = cur ? `${cur} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= max || !cur) cur = next;
    else { lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) lines.splice(maxLines - 1, Infinity, lines.slice(maxLines - 1).join(" "));
  return lines.map((l) => fit(l, font, size, max));
}

function centre(p: PDFPage, text: string, cx: number, y: number, size: number, font: PDFFont, color: ReturnType<typeof rgb>) {
  p.drawText(text, { x: cx - font.widthOfTextAtSize(text, size) / 2, y, size, font, color });
}

async function fetchBytes(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not load ${url}`);
  return new Uint8Array(await r.arrayBuffer());
}

/** Product photos are WebP; PDFs take JPEG, so redraw each one on a canvas at deck size. */
async function loadPhoto(card: Card): Promise<Photo> {
  if (!card.image_path) return null;
  for (const size of ["detail", "card"] as const) {
    try {
      const r = await fetch(imageUrl(card.image_path, size));
      if (!r.ok) continue;
      const bmp = await createImageBitmap(await r.blob());
      const s = Math.min(1, IMAGE_PX / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bmp.width * s);
      canvas.height = Math.round(bmp.height * s);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const jpg = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.82));
      if (jpg) return { bytes: new Uint8Array(await jpg.arrayBuffer()), w: canvas.width, h: canvas.height };
    } catch { /* try the smaller image, then fall back to the placeholder */ }
  }
  return null;
}

async function mapPool<T, R>(list: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await fn(list[i]); }
  }));
  return out;
}
