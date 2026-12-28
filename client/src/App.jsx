/**
 * DocuGraph AI — single-page React client.
 *
 * Layout: left sidebar (auth, document upload/list with ingestion
 * status), main panel (chat). Every assistant answer shows its
 * citations, validation verdict and the LangGraph node trace, so the
 * retrieval pipeline is visible instead of being a black box.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, getToken, setToken } from "./api.js";

// Human-readable labels for the six LangGraph nodes, in graph order.
const NODE_LABELS = {
  queryUnderstanding: "1 · Query understanding",
  queryRewriting: "2 · Query rewriting",
  documentRetrieval: "3 · Document retrieval (hybrid)",
  contextRelevanceChecking: "4 · Context relevance check",
  answerGeneration: "5 · Answer generation",
  answerValidation: "6 · Answer validation",
};

function AuthForm({ onAuthenticated }) {
  const [mode, setMode] = useState("login");
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data =
        mode === "register"
          ? await api.register(form.name, form.email, form.password)
          : await api.login(form.email, form.password);
      setToken(data.token);
      onAuthenticated(data.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card auth" onSubmit={submit}>
      <h2>{mode === "register" ? "Create account" : "Welcome back"}</h2>
      {mode === "register" && (
        <input
          placeholder="Name"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          required
        />
      )}
      <input
        type="email"
        placeholder="Email"
        value={form.email}
        onChange={(e) => setForm({ ...form, email: e.target.value })}
        required
      />
      <input
        type="password"
        placeholder="Password (8+ characters)"
        value={form.password}
        onChange={(e) => setForm({ ...form, password: e.target.value })}
        required
      />
      {error && <p className="error">{error}</p>}
      <button disabled={busy}>{busy ? "Please wait…" : mode === "register" ? "Register" : "Login"}</button>
      <button
        type="button"
        className="ghost"
        onClick={() => setMode(mode === "register" ? "login" : "register")}
      >
        {mode === "register" ? "Already have an account? Login" : "New here? Create account"}
      </button>
    </form>
  );
}

function DocumentPanel({ documents, refresh, selected, toggleSelected }) {
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef(null);

  async function onFileChosen(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploading(true);
    setError("");
    try {
      await api.uploadDocument(file);
      await refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className="card">
      <div className="row between">
        <h2>Documents</h2>
        <button onClick={() => fileInput.current?.click()} disabled={uploading}>
          {uploading ? "Uploading…" : "+ Upload"}
        </button>
      </div>
      <input
        ref={fileInput}
        type="file"
        hidden
        accept=".pdf,.docx,.txt,.md,.csv,.json,.png,.jpg,.jpeg,.webp"
        onChange={onFileChosen}
      />
      <p className="muted small">
        PDF, DOCX, TXT, CSV or image. Scanned pages are OCR'd automatically.
        Tick documents to search only those; none ticked = search all.
      </p>
      {error && <p className="error">{error}</p>}
      {documents.length === 0 && <p className="muted">No documents yet.</p>}
      <ul className="doc-list">
        {documents.map((doc) => (
          <li key={doc.id} className="doc">
            <label className="row">
              <input
                type="checkbox"
                checked={selected.includes(doc.id)}
                disabled={doc.status !== "READY"}
                onChange={() => toggleSelected(doc.id)}
              />
              <span className="doc-name" title={doc.fileName}>
                {doc.fileName}
              </span>
            </label>
            <div className="row between small muted">
              <span>
                <span className={`badge ${doc.status.toLowerCase()}`}>{doc.status}</span>{" "}
                {doc.status === "READY" &&
                  `${doc.chunkCount} chunks${doc.extractionMethod !== "text" ? ` · ${doc.extractionMethod.toUpperCase()}` : ""}`}
                {doc.status === "FAILED" && doc.error}
              </span>
              <button
                className="ghost danger"
                onClick={async () => {
                  await api.deleteDocument(doc.id);
                  refresh();
                }}
              >
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TraceView({ trace, validation }) {
  if (!trace?.length) return null;
  return (
    <details className="trace">
      <summary>
        LangGraph trace ({trace.length} node visits)
        {validation &&
          ` · validation: ${validation.grounded ? "grounded ✓" : "not grounded ⚠"} (${validation.score})`}
      </summary>
      <ol>
        {trace.map((entry, index) => (
          <li key={index}>
            <strong>{NODE_LABELS[entry.node] || entry.node}</strong>
            <span className="muted"> — {entry.detail}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Citations({ citations }) {
  if (!citations?.length) return null;
  return (
    <div className="citations">
      {citations.map((citation) => (
        <div key={`${citation.documentId}-${citation.chunkIndex}`} className="citation">
          <strong>
            [{citation.index}] {citation.fileName}
            {citation.page ? ` · page ${citation.page}` : ""} · chunk {citation.chunkIndex}
          </strong>
          <p className="muted small">{citation.excerpt}</p>
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [selected, setSelected] = useState([]);
  const [messages, setMessages] = useState([]);
  const [chatId, setChatId] = useState(undefined);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [health, setHealth] = useState(null);

  const refreshDocuments = useCallback(async () => {
    const data = await api.listDocuments();
    setDocuments(data.documents);
  }, []);

  // Restore the session and show which pipeline mode the server runs.
  useEffect(() => {
    api.health().then(setHealth).catch(() => {});
    if (getToken()) {
      api
        .me()
        .then((data) => setUser(data.user))
        .catch(() => setToken(null));
    }
  }, []);

  useEffect(() => {
    if (user) refreshDocuments().catch(() => {});
  }, [user, refreshDocuments]);

  // Poll while any document is still ingesting (OCR can take a while).
  useEffect(() => {
    if (!documents.some((doc) => doc.status === "PROCESSING")) return undefined;
    const timer = setInterval(() => refreshDocuments().catch(() => {}), 2500);
    return () => clearInterval(timer);
  }, [documents, refreshDocuments]);

  async function ask(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text || asking) return;
    setQuestion("");
    setError("");
    setAsking(true);
    setMessages((prev) => [...prev, { role: "user", content: text }]);
    try {
      const data = await api.ask(text, chatId, selected);
      setChatId(data.chatId);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: data.answer,
          citations: data.citations,
          trace: data.trace,
          validation: data.validation,
        },
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="layout">
      <header>
        <div>
          <h1>DocuGraph AI</h1>
          <p className="muted">
            MERN RAG · LangChain · LangGraph (6 nodes) · hybrid search · OCR
          </p>
        </div>
        {health && (
          <div className="muted small health">
            <div>LLM: {health.llmMode}</div>
            <div>
              Embeddings: {health.embeddingModel} · Search: {health.hybridSearch}
            </div>
          </div>
        )}
        {user && (
          <div className="row">
            <span className="muted">{user.name}</span>
            <button
              className="ghost"
              onClick={() => {
                setToken(null);
                setUser(null);
                setMessages([]);
                setChatId(undefined);
              }}
            >
              Logout
            </button>
          </div>
        )}
      </header>

      {!user ? (
        <main className="center">
          <AuthForm onAuthenticated={setUser} />
        </main>
      ) : (
        <main className="grid">
          <DocumentPanel
            documents={documents}
            refresh={refreshDocuments}
            selected={selected}
            toggleSelected={(id) =>
              setSelected((prev) =>
                prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
              )
            }
          />
          <section className="card chat">
            <div className="row between">
              <h2>Chat with your documents</h2>
              <button
                className="ghost"
                onClick={() => {
                  setMessages([]);
                  setChatId(undefined);
                }}
              >
                New chat
              </button>
            </div>
            <div className="messages">
              {messages.length === 0 && (
                <p className="muted">
                  Upload a document, wait for READY, then ask a question. Answers cite
                  their sources — and say so when the documents don't contain the answer.
                </p>
              )}
              {messages.map((message, index) => (
                <article key={index} className={`message ${message.role}`}>
                  <p>{message.content}</p>
                  {message.role === "assistant" && (
                    <>
                      <Citations citations={message.citations} />
                      <TraceView trace={message.trace} validation={message.validation} />
                    </>
                  )}
                </article>
              ))}
              {asking && <p className="muted">Running the graph: understand → rewrite → retrieve → check → answer → validate…</p>}
            </div>
            {error && <p className="error">{error}</p>}
            <form className="ask" onSubmit={ask}>
              <input
                placeholder="Ask about your documents…"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
              <button disabled={asking || !question.trim()}>Ask</button>
            </form>
          </section>
        </main>
      )}
    </div>
  );
}
