// Retrieval-augmented generation: chunk -> embed -> retrieve -> answer with citations.
import OpenAI from "openai";

const CHAT_MODEL = process.env.CHAT_MODEL || "gpt-4o-mini";
const EMBED_MODEL = process.env.EMBED_MODEL || "text-embedding-3-small";
const TOP_K = Number(process.env.TOP_K || 6);

let client;
function openai() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is not set. Copy .env.example to .env and add your key.");
  }
  client ??= new OpenAI();
  return client;
}

// ---------- chunking ----------
// Word-based sliding window: ~220 words per chunk, 40 words of overlap so
// sentences that straddle a boundary are still retrievable.
export function chunkText(text, size = 220, overlap = 40) {
  const words = text.split(/\s+/).filter(Boolean);
  const chunks = [];
  for (let start = 0; start < words.length; start += size - overlap) {
    chunks.push(words.slice(start, start + size).join(" "));
    if (start + size >= words.length) break;
  }
  return chunks;
}

// ---------- embeddings ----------
export async function embed(texts) {
  const out = [];
  for (let i = 0; i < texts.length; i += 100) {
    const res = await openai().embeddings.create({
      model: EMBED_MODEL,
      input: texts.slice(i, i + 100),
    });
    out.push(...res.data.map((d) => d.embedding));
  }
  return out;
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

export async function retrieve(question, chunks, k = TOP_K) {
  if (chunks.length === 0) return [];
  const [q] = await embed([question]);
  return chunks
    .map((c) => ({ ...c, score: cosine(q, c.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// ---------- chat ----------
const SYSTEM_PROMPT = `You are a research assistant inside a notebook app.
Answer ONLY using the numbered source excerpts provided.
Cite every claim with the excerpt number in square brackets, e.g. [1] or [2][4].
If the excerpts do not contain the answer, say so plainly instead of guessing.
Use concise Markdown (short paragraphs, bullet lists when helpful).`;

export async function* answerStream(question, contextChunks, history) {
  const context = contextChunks
    .map((c, i) => `[${i + 1}] (from "${c.sourceTitle}")\n${c.text}`)
    .join("\n\n---\n\n");

  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    ...history.slice(-6).map((m) => ({ role: m.role, content: m.content })),
    {
      role: "user",
      content: `Source excerpts:\n\n${context || "(no sources yet)"}\n\nQuestion: ${question}`,
    },
  ];

  const stream = await openai().chat.completions.create({
    model: CHAT_MODEL,
    messages,
    stream: true,
    temperature: 0.2,
  });
  for await (const part of stream) {
    const delta = part.choices[0]?.delta?.content;
    if (delta) yield delta;
  }
}

// ---------- notebook guide ----------
export async function generateGuide(sources) {
  const material = sources
    .map((s) => `## ${s.title}\n${s.content.slice(0, 6000)}`)
    .join("\n\n")
    .slice(0, 24000);

  const res = await openai().chat.completions.create({
    model: CHAT_MODEL,
    temperature: 0.3,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          'You create study guides. Reply with JSON: {"summary": string (2 short paragraphs of Markdown), "keyTopics": string[] (4-6 items), "questions": string[] (4 insightful questions a reader could ask about these sources)}.',
      },
      { role: "user", content: material },
    ],
  });
  return JSON.parse(res.choices[0].message.content);
}
