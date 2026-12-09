// Turn uploaded files, pasted text, or URLs into plain text.
import path from "node:path";
import { extractText } from "unpdf";

// User-facing input errors -> HTTP 400 instead of 500.
const badInput = (msg) => Object.assign(new Error(msg), { status: 400 });

const MAX_CHARS = 500_000; // keep sources a sane size for a local JSON db

export async function fromFile(file) {
  const ext = path.extname(file.originalname).toLowerCase();
  let text;
  if (ext === ".pdf") {
    const { text: pdfText } = await extractText(new Uint8Array(file.buffer), {
      mergePages: true,
    });
    text = pdfText;
  } else if ([".txt", ".md", ".markdown", ".csv", ".json"].includes(ext)) {
    text = file.buffer.toString("utf8");
  } else {
    throw badInput(`Unsupported file type "${ext}". Use PDF, TXT, MD, CSV or JSON.`);
  }
  return clean(text);
}

export async function fromUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw badInput("That doesn't look like a valid URL.");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw badInput("Only http and https URLs are supported.");
  }

  const res = await fetch(url, {
    headers: { "User-Agent": "mini-notebook-llm/1.0" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw badInput(`Fetching the URL failed (${res.status}).`);

  const html = await res.text();
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || url.hostname).trim();
  return { title: decodeEntities(title), text: clean(htmlToText(html)) };
}

function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(p|div|h[1-6]|li|br|tr|section|article)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  );
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function clean(text) {
  const cleaned = text
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
  if (!cleaned) throw badInput("No readable text was found in this source.");
  return cleaned.slice(0, MAX_CHARS);
}
