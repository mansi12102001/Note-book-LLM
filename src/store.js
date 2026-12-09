// Tiny JSON-file database. Good enough for a single-user local app.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DATA_DIR = path.resolve(process.env.DATA_DIR || "data");
const DB_FILE = path.join(DATA_DIR, "db.json");

const empty = () => ({ notebooks: [], sources: [], chunks: [], messages: [] });

let db = empty();

export function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DB_FILE)) {
    db = { ...empty(), ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) };
  }
}

// Write to a temp file then rename, so a crash never leaves a half-written db.
export function save() {
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}

export const id = () => crypto.randomUUID();
export const now = () => new Date().toISOString();

// ---------- notebooks ----------
export function listNotebooks() {
  return db.notebooks
    .map((n) => ({
      ...n,
      sourceCount: db.sources.filter((s) => s.notebookId === n.id).length,
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getNotebook(notebookId) {
  return db.notebooks.find((n) => n.id === notebookId);
}

export function createNotebook(title) {
  const notebook = { id: id(), title, guide: null, createdAt: now() };
  db.notebooks.push(notebook);
  save();
  return notebook;
}

export function updateNotebook(notebookId, patch) {
  const notebook = getNotebook(notebookId);
  if (!notebook) return null;
  Object.assign(notebook, patch);
  save();
  return notebook;
}

export function deleteNotebook(notebookId) {
  db.notebooks = db.notebooks.filter((n) => n.id !== notebookId);
  db.sources = db.sources.filter((s) => s.notebookId !== notebookId);
  db.chunks = db.chunks.filter((c) => c.notebookId !== notebookId);
  db.messages = db.messages.filter((m) => m.notebookId !== notebookId);
  save();
}

// ---------- sources & chunks ----------
export function listSources(notebookId) {
  return db.sources
    .filter((s) => s.notebookId === notebookId)
    .map(({ content, ...rest }) => ({ ...rest, chars: content.length }));
}

export function getSource(sourceId) {
  return db.sources.find((s) => s.id === sourceId);
}

export function addSource(source, chunks) {
  db.sources.push(source);
  db.chunks.push(...chunks);
  save();
}

export function deleteSource(sourceId) {
  db.sources = db.sources.filter((s) => s.id !== sourceId);
  db.chunks = db.chunks.filter((c) => c.sourceId !== sourceId);
  save();
}

export function getChunks(notebookId, sourceIds) {
  return db.chunks.filter(
    (c) =>
      c.notebookId === notebookId &&
      (!sourceIds || sourceIds.includes(c.sourceId))
  );
}

export function getSourcesFull(notebookId) {
  return db.sources.filter((s) => s.notebookId === notebookId);
}

// ---------- messages ----------
export function listMessages(notebookId) {
  return db.messages.filter((m) => m.notebookId === notebookId);
}

export function addMessage(message) {
  const full = { id: id(), createdAt: now(), ...message };
  db.messages.push(full);
  save();
  return full;
}

export function clearMessages(notebookId) {
  db.messages = db.messages.filter((m) => m.notebookId !== notebookId);
  save();
}
