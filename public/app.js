// ---------- tiny helpers ----------
const $ = (sel) => document.querySelector(sel);

async function api(path, options = {}) {
  const isForm = options.body instanceof FormData;
  const res = await fetch(path, {
    ...options,
    headers: isForm ? undefined : { "Content-Type": "application/json" },
    body: isForm || options.body === undefined ? options.body : JSON.stringify(options.body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return res.status === 204 ? null : res.json();
}

let toastTimer;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3500);
}

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Minimal Markdown → HTML (headings, lists, bold, italic, code, citations).
function renderMarkdown(md) {
  const inline = (s) =>
    escapeHtml(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/\[(\d{1,2})\]/g, '<button class="cite" data-n="$1">$1</button>');

  const out = [];
  let list = null; // "ul" | "ol" | null
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };

  for (const raw of md.split("\n")) {
    const line = raw.trimEnd();
    let m;
    if ((m = line.match(/^#{1,6}\s+(.*)/))) {
      closeList();
      out.push(`<h4>${inline(m[1])}</h4>`);
    } else if ((m = line.match(/^\s*[-*]\s+(.*)/)) || (m = line.match(/^\s*\d+[.)]\s+(.*)/))) {
      const kind = /^\s*\d/.test(line) ? "ol" : "ul";
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if (line.trim() === "") {
      closeList();
    } else {
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return out.join("");
}

// ---------- state ----------
const state = {
  notebooks: [],
  notebook: null, // { id, title, guide, sources, messages }
  selected: new Set(), // source ids used for chat
  busy: false,
};

// ---------- notebooks ----------
async function loadNotebooks(selectId) {
  state.notebooks = await api("/api/notebooks");
  if (state.notebooks.length === 0) {
    const nb = await api("/api/notebooks", { method: "POST", body: { title: "My first notebook" } });
    state.notebooks = [nb];
  }
  const wanted = selectId || localStorage.getItem("notebookId");
  const id = state.notebooks.some((n) => n.id === wanted) ? wanted : state.notebooks[0].id;

  $("#notebookSelect").innerHTML = state.notebooks
    .map((n) => `<option value="${n.id}">${escapeHtml(n.title)}</option>`)
    .join("");
  $("#notebookSelect").value = id;
  await openNotebook(id);
}

async function openNotebook(id) {
  localStorage.setItem("notebookId", id);
  state.notebook = await api(`/api/notebooks/${id}`);
  state.selected = new Set(state.notebook.sources.map((s) => s.id));
  renderSources();
  renderMessages();
  renderGuide();
}

$("#notebookSelect").addEventListener("change", (e) => openNotebook(e.target.value));

$("#newNotebookBtn").addEventListener("click", async () => {
  const title = prompt("Notebook name", "Untitled notebook");
  if (!title) return;
  const nb = await api("/api/notebooks", { method: "POST", body: { title } });
  await loadNotebooks(nb.id);
});

$("#renameNotebookBtn").addEventListener("click", async () => {
  const title = prompt("Rename notebook", state.notebook.title);
  if (!title) return;
  await api(`/api/notebooks/${state.notebook.id}`, { method: "PATCH", body: { title } });
  await loadNotebooks(state.notebook.id);
});

$("#deleteNotebookBtn").addEventListener("click", async () => {
  if (!confirm(`Delete "${state.notebook.title}" and all its sources and chat?`)) return;
  await api(`/api/notebooks/${state.notebook.id}`, { method: "DELETE" });
  localStorage.removeItem("notebookId");
  await loadNotebooks();
});

// ---------- sources ----------
const ICONS = { file: "📄", url: "🌐", text: "📝" };

function renderSources() {
  const { sources } = state.notebook;
  $("#sourcesEmpty").classList.toggle("hidden", sources.length > 0);
  $("#selectAll").checked = sources.length > 0 && state.selected.size === sources.length;
  $("#sourceList").innerHTML = sources
    .map(
      (s) => `
      <li class="source-item" data-id="${s.id}">
        <input type="checkbox" class="pick" ${state.selected.has(s.id) ? "checked" : ""} aria-label="Use this source" />
        <span class="icon">${ICONS[s.type] || "📄"}</span>
        <div class="meta" title="View source">
          <div class="title">${escapeHtml(s.title)}</div>
          <div class="sub">${(s.chars / 1000).toFixed(1)}k chars</div>
        </div>
        <button class="btn ghost small danger remove" title="Remove source">✕</button>
      </li>`
    )
    .join("");
}

$("#sourceList").addEventListener("click", async (e) => {
  const item = e.target.closest(".source-item");
  if (!item) return;
  const id = item.dataset.id;

  if (e.target.classList.contains("pick")) {
    e.target.checked ? state.selected.add(id) : state.selected.delete(id);
    $("#selectAll").checked = state.selected.size === state.notebook.sources.length;
  } else if (e.target.closest(".remove")) {
    if (!confirm("Remove this source?")) return;
    await api(`/api/sources/${id}`, { method: "DELETE" });
    await openNotebook(state.notebook.id);
  } else if (e.target.closest(".meta")) {
    const src = await api(`/api/sources/${id}`);
    showViewer(src.title, src.content);
  }
});

$("#selectAll").addEventListener("change", (e) => {
  state.selected = e.target.checked ? new Set(state.notebook.sources.map((s) => s.id)) : new Set();
  renderSources();
});

// Add-source dialog
let activeTab = "file";
const sourceDialog = $("#sourceDialog");

$("#addSourceBtn").addEventListener("click", () => {
  $("#sourceForm").reset();
  $("#fileLabel").textContent = "Choose a PDF, TXT, MD, CSV or JSON file";
  $("#sourceError").classList.add("hidden");
  sourceDialog.showModal();
});
$("#cancelSource").addEventListener("click", () => sourceDialog.close());

document.querySelectorAll(".tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    activeTab = tab.dataset.tab;
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".tab-pane").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== activeTab));
  })
);

$("#fileInput").addEventListener("change", (e) => {
  $("#fileLabel").textContent = e.target.files[0]?.name || "Choose a file";
});

$("#sourceForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  let body;
  if (activeTab === "file") {
    const file = $("#fileInput").files[0];
    if (!file) return showSourceError("Choose a file first.");
    body = new FormData();
    body.append("file", file);
  } else if (activeTab === "url") {
    const url = $("#urlInput").value.trim();
    if (!url) return showSourceError("Enter a URL.");
    body = { url };
  } else {
    const text = $("#textInput").value.trim();
    if (!text) return showSourceError("Paste some text.");
    body = { text, title: $("#textTitle").value.trim() || undefined };
  }

  const btn = $("#submitSource");
  btn.disabled = true;
  btn.textContent = "Reading & indexing…";
  try {
    const src = await api(`/api/notebooks/${state.notebook.id}/sources`, { method: "POST", body });
    sourceDialog.close();
    toast(`Added "${src.title}" (${src.chunks} chunks indexed)`);
    await openNotebook(state.notebook.id);
  } catch (err) {
    showSourceError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Add source";
  }
});

function showSourceError(msg) {
  const el = $("#sourceError");
  el.textContent = msg;
  el.classList.remove("hidden");
}

// ---------- viewer ----------
function showViewer(title, body) {
  $("#viewTitle").textContent = title;
  $("#viewBody").textContent = body;
  $("#viewDialog").showModal();
}
$("#closeView").addEventListener("click", () => $("#viewDialog").close());

// ---------- chat ----------
function messageEl(msg) {
  const el = document.createElement("div");
  el.className = `msg ${msg.role}`;
  el._citations = msg.citations || [];
  if (msg.role === "user") el.textContent = msg.content;
  else el.innerHTML = renderMarkdown(msg.content);
  return el;
}

function renderMessages() {
  const box = $("#messages");
  box.querySelectorAll(".msg").forEach((m) => m.remove());
  const msgs = state.notebook.messages;
  $("#chatEmpty").classList.toggle("hidden", msgs.length > 0);
  msgs.forEach((m) => box.appendChild(messageEl(m)));
  box.scrollTop = box.scrollHeight;
}

// Click a [n] chip to see the exact passage the answer relied on.
$("#messages").addEventListener("click", (e) => {
  const chip = e.target.closest(".cite");
  if (!chip) return;
  const c = chip.closest(".msg")._citations.find((x) => x.n === Number(chip.dataset.n));
  if (c) showViewer(`[${c.n}] ${c.sourceTitle}`, c.text);
});

async function ask(question) {
  if (state.busy || !question.trim()) return;
  if (state.notebook.sources.length > 0 && state.selected.size === 0) {
    return toast("Select at least one source to chat with.");
  }
  state.busy = true;
  $("#sendBtn").disabled = true;

  const box = $("#messages");
  $("#chatEmpty").classList.add("hidden");
  box.appendChild(messageEl({ role: "user", content: question }));
  const reply = messageEl({ role: "assistant", content: "" });
  reply.classList.add("typing");
  box.appendChild(reply);
  box.scrollTop = box.scrollHeight;

  let answer = "";
  try {
    const res = await fetch(`/api/notebooks/${state.notebook.id}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: question, sourceIds: [...state.selected] }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Chat failed");

    // Read newline-delimited JSON events as they stream in.
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.type === "citations") reply._citations = event.citations;
        if (event.type === "delta") {
          answer += event.text;
          reply.innerHTML = renderMarkdown(answer);
          box.scrollTop = box.scrollHeight;
        }
        if (event.type === "error") throw new Error(event.error);
      }
    }
    state.notebook.messages.push(
      { role: "user", content: question },
      { role: "assistant", content: answer, citations: reply._citations }
    );
  } catch (err) {
    reply.classList.add("error");
    reply.textContent = `⚠ ${err.message}`;
  } finally {
    reply.classList.remove("typing");
    state.busy = false;
    $("#sendBtn").disabled = false;
  }
}

const input = $("#chatInput");
$("#chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = input.value;
  input.value = "";
  input.style.height = "auto";
  ask(q);
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("#chatForm").requestSubmit();
  }
});
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
});

$("#clearChatBtn").addEventListener("click", async () => {
  if (!state.notebook.messages.length || !confirm("Clear this chat?")) return;
  await api(`/api/notebooks/${state.notebook.id}/messages`, { method: "DELETE" });
  state.notebook.messages = [];
  renderMessages();
});

// ---------- guide ----------
function renderGuide() {
  const g = state.notebook.guide;
  const body = $("#guideBody");
  $("#guideBtn").textContent = g ? "Regenerate" : "Generate";
  if (!g) {
    body.innerHTML = `<p class="empty" style="padding:0">Generate a summary, key topics and suggested questions from your sources.</p>`;
    return;
  }
  body.innerHTML = `
    <h4>Summary</h4>
    ${renderMarkdown(g.summary || "")}
    <h4>Key topics</h4>
    <div class="chips">${(g.keyTopics || []).map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join("")}</div>
    <h4>Suggested questions</h4>
    ${(g.questions || []).map((q) => `<button class="btn question">${escapeHtml(q)}</button>`).join("")}
  `;
}

$("#guideBody").addEventListener("click", (e) => {
  const q = e.target.closest(".question");
  if (q) ask(q.textContent);
});

$("#guideBtn").addEventListener("click", async () => {
  const btn = $("#guideBtn");
  btn.disabled = true;
  btn.textContent = "Thinking…";
  try {
    state.notebook.guide = await api(`/api/notebooks/${state.notebook.id}/guide`, { method: "POST" });
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    renderGuide();
  }
});

// ---------- boot ----------
loadNotebooks().catch((err) => toast(err.message));
