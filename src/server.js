import "dotenv/config";
import express from "express";
import multer from "multer";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as store from "./store.js";
import { fromFile, fromUrl, clean } from "./extract.js";
import { chunkText, embed, retrieve, answerStream, generateGuide } from "./rag.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

store.load();

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

const notFound = (res, what = "Notebook") => res.status(404).json({ error: `${what} not found` });

// ---------- notebooks ----------
app.get("/api/notebooks", (_req, res) => res.json(store.listNotebooks()));

app.post("/api/notebooks", (req, res) => {
  const title = String(req.body?.title || "Untitled notebook").trim().slice(0, 120);
  res.status(201).json(store.createNotebook(title));
});

app.get("/api/notebooks/:id", (req, res) => {
  const notebook = store.getNotebook(req.params.id);
  if (!notebook) return notFound(res);
  res.json({
    ...notebook,
    sources: store.listSources(notebook.id),
    messages: store.listMessages(notebook.id),
  });
});

app.patch("/api/notebooks/:id", (req, res) => {
  const title = String(req.body?.title || "").trim().slice(0, 120);
  if (!title) return res.status(400).json({ error: "Title is required" });
  const notebook = store.updateNotebook(req.params.id, { title });
  if (!notebook) return notFound(res);
  res.json(notebook);
});

app.delete("/api/notebooks/:id", (req, res) => {
  store.deleteNotebook(req.params.id);
  res.status(204).end();
});

// ---------- sources ----------
// One endpoint handles all three kinds: file upload, pasted text, or URL.
app.post("/api/notebooks/:id/sources", upload.single("file"), async (req, res) => {
  const notebook = store.getNotebook(req.params.id);
  if (!notebook) return notFound(res);

  let title, text, type;
  if (req.file) {
    type = "file";
    title = req.file.originalname;
    text = await fromFile(req.file);
  } else if (req.body?.url) {
    type = "url";
    ({ title, text } = await fromUrl(req.body.url));
  } else if (req.body?.text) {
    type = "text";
    title = String(req.body.title || "Pasted text").trim();
    text = clean(String(req.body.text));
  } else {
    return res.status(400).json({ error: "Send a file, a url, or text." });
  }

  const pieces = chunkText(text);
  const vectors = await embed(pieces);

  const source = {
    id: store.id(),
    notebookId: notebook.id,
    type,
    title: title.slice(0, 200),
    content: text,
    createdAt: store.now(),
  };
  const chunks = pieces.map((piece, i) => ({
    id: store.id(),
    notebookId: notebook.id,
    sourceId: source.id,
    sourceTitle: source.title,
    index: i,
    text: piece,
    embedding: vectors[i],
  }));

  store.addSource(source, chunks);
  store.updateNotebook(notebook.id, { guide: null }); // sources changed, guide is stale
  const { content, ...meta } = source;
  res.status(201).json({ ...meta, chars: content.length, chunks: chunks.length });
});

app.get("/api/sources/:sourceId", (req, res) => {
  const source = store.getSource(req.params.sourceId);
  if (!source) return notFound(res, "Source");
  res.json(source);
});

app.delete("/api/sources/:sourceId", (req, res) => {
  const source = store.getSource(req.params.sourceId);
  if (source) {
    store.deleteSource(source.id);
    store.updateNotebook(source.notebookId, { guide: null });
  }
  res.status(204).end();
});

// ---------- notebook guide ----------
app.post("/api/notebooks/:id/guide", async (req, res) => {
  const notebook = store.getNotebook(req.params.id);
  if (!notebook) return notFound(res);
  const sources = store.getSourcesFull(notebook.id);
  if (sources.length === 0) return res.status(400).json({ error: "Add a source first." });

  const guide = await generateGuide(sources);
  store.updateNotebook(notebook.id, { guide });
  res.json(guide);
});

// ---------- chat (streams NDJSON events) ----------
app.post("/api/notebooks/:id/chat", async (req, res) => {
  const notebook = store.getNotebook(req.params.id);
  if (!notebook) return notFound(res);

  const question = String(req.body?.message || "").trim();
  if (!question) return res.status(400).json({ error: "Message is required" });
  const sourceIds = Array.isArray(req.body?.sourceIds) ? req.body.sourceIds : null;

  const history = store.listMessages(notebook.id);
  const top = await retrieve(question, store.getChunks(notebook.id, sourceIds));
  const citations = top.map((c, i) => ({
    n: i + 1,
    sourceId: c.sourceId,
    sourceTitle: c.sourceTitle,
    text: c.text,
    score: Number(c.score.toFixed(3)),
  }));

  store.addMessage({ notebookId: notebook.id, role: "user", content: question });

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  const send = (event) => res.write(JSON.stringify(event) + "\n");

  send({ type: "citations", citations });
  let answer = "";
  try {
    for await (const delta of answerStream(question, top, history)) {
      answer += delta;
      send({ type: "delta", text: delta });
    }
    store.addMessage({ notebookId: notebook.id, role: "assistant", content: answer, citations });
    send({ type: "done" });
  } catch (err) {
    console.error(err);
    send({ type: "error", error: err.message });
  }
  res.end();
});

app.delete("/api/notebooks/:id/messages", (req, res) => {
  store.clearMessages(req.params.id);
  res.status(204).end();
});

// ---------- errors ----------
// Express 5 forwards rejected promises from async handlers here.
app.use((err, _req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: err.message || "Something went wrong" });
});

app.listen(PORT, () => {
  console.log(`Mini NotebookLM running at http://localhost:${PORT}`);
  if (!process.env.OPENAI_API_KEY) {
    console.warn("⚠  OPENAI_API_KEY is not set: adding sources and chatting will fail until you add it to .env");
  }
});
