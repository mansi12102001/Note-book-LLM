# ◆ Mini NotebookLM

A lightweight, self-hosted take on Google's NotebookLM. Upload your sources (PDFs, notes, web pages), then chat with them. Every answer is grounded in your documents and carries clickable `[n]` citations that show the exact passage it came from.

Built with **Node.js + Express**, **OpenAI** (embeddings + chat), and a **vanilla HTML/CSS/JS** frontend. It needs no database, vector store or build step.

## Features

- **Notebooks**: keep separate collections of sources for each topic
- **Multiple source types**: upload PDF / TXT / MD / CSV / JSON, add a website URL, or paste text
- **RAG chat with citations**: answers stream in live, and each `[n]` opens the passage it came from
- **Source filtering**: tick which sources the chat may use
- **Notebook guide**: a generated summary, key topics and suggested questions (click a question to ask it)
- **Persistent**: everything is saved locally in `data/db.json`
- Light and dark mode, responsive layout

## How it works

```
 Source ──► extract text ──► split into overlapping chunks ──► embed (OpenAI) ──► data/db.json
                                                                                     │
 Question ──► embed ──► cosine similarity vs. chunks ──► top-K passages ─────────────┘
                                                              │
                                         prompt: "answer only from these, cite [n]"
                                                              │
                                                  streamed answer + citations
```

1. **Ingest**: text is extracted (`unpdf` for PDFs, a simple HTML stripper for URLs) and split into ~220-word chunks with 40 words of overlap.
2. **Embed**: each chunk is embedded with `text-embedding-3-small` and stored with its vector.
3. **Retrieve**: the question is embedded and compared with the notebook's chunks by cosine similarity, and the top 6 are kept.
4. **Generate**: the model answers using only those numbered passages and cites them. The response streams to the browser as newline-delimited JSON.

## Getting started

**Requirements:** Node.js 20+ and an [OpenAI API key](https://platform.openai.com/api-keys).

```bash
git clone https://github.com/<your-username>/mini-notebook-llm.git
cd mini-notebook-llm
npm install
cp .env.example .env      # then paste your OPENAI_API_KEY into .env
npm run dev
```

Open <http://localhost:3000>.

### Configuration (`.env`)

| Variable         | Default                  | Description                          |
| ---------------- | ------------------------ | ------------------------------------ |
| `OPENAI_API_KEY` | (required)               | Your OpenAI API key                  |
| `PORT`           | `3000`                   | Server port                          |
| `CHAT_MODEL`     | `gpt-4o-mini`            | Model used for answers and the guide |
| `EMBED_MODEL`    | `text-embedding-3-small` | Embedding model                      |
| `TOP_K`          | `6`                      | Passages retrieved per question      |

## Project structure

```
mini-notebook-llm/
├── src/
│   ├── server.js    # Express app and REST + streaming chat API
│   ├── rag.js       # chunking, embeddings, retrieval, prompting
│   ├── extract.js   # PDF / text / URL → plain text
│   └── store.js     # JSON-file persistence
└── public/
    ├── index.html   # three-panel UI: Sources · Chat · Guide
    ├── styles.css
    └── app.js       # frontend logic, Markdown + citation rendering
```

## API

| Method   | Endpoint                       | Description                                     |
| -------- | ------------------------------ | ----------------------------------------------- |
| `GET`    | `/api/notebooks`               | List notebooks                                  |
| `POST`   | `/api/notebooks`               | Create a notebook `{ title }`                   |
| `GET`    | `/api/notebooks/:id`           | Notebook with its sources and messages          |
| `PATCH`  | `/api/notebooks/:id`           | Rename `{ title }`                              |
| `DELETE` | `/api/notebooks/:id`           | Delete a notebook and everything in it          |
| `POST`   | `/api/notebooks/:id/sources`   | Add a source: multipart `file`, `{ url }` or `{ text, title }` |
| `GET`    | `/api/sources/:sourceId`       | Full text of a source                           |
| `DELETE` | `/api/sources/:sourceId`       | Remove a source                                 |
| `POST`   | `/api/notebooks/:id/chat`      | `{ message, sourceIds? }` → NDJSON stream       |
| `DELETE` | `/api/notebooks/:id/messages`  | Clear chat history                              |
| `POST`   | `/api/notebooks/:id/guide`     | Generate the notebook guide                     |

## Limitations and ideas

This is a learning-sized project. The vector search is brute force in memory, and storage is one JSON file, which works well for a few hundred documents. Natural next steps:

- Swap the JSON store for SQLite or Postgres + pgvector
- Add YouTube transcripts and audio sources
- Add audio overviews (text-to-speech podcast summaries)
- Add authentication and multiple users
