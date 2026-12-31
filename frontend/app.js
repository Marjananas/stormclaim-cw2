// StormClaim front end – talks to five Logic App REST endpoints:
//   IUPS  POST   /claims/{claimId}/evidence        upload a file + metadata
//   RAI   GET    /claims/{claimId}/evidence        list all evidence for a claim
//   RIPS  GET    /claims/{claimId}/evidence/{id}   one record, with a time-limited SAS link
//   UIPS  PUT    /claims/{claimId}/evidence/{id}   update caption / review status
//   DIPS  DELETE /claims/{claimId}/evidence/{id}   delete the blob and the record
(function () {
  "use strict";

  const cfg = Object.assign({ MOCK: false, USER_ID: 20871, USER_NAME: "A. Khan" }, window.STORMCLAIM_CONFIG || {});
  const MAX_BYTES = 25 * 1024 * 1024;
  const ALLOWED = ["image/jpeg", "image/png", "application/pdf"];
  const $ = (id) => document.getElementById(id);

  // ---------- Application Insights (advanced feature) ----------
  let ai = null;
  try {
    if (cfg.APPINSIGHTS_CONNECTION_STRING && window.Microsoft && Microsoft.ApplicationInsights) {
      ai = new Microsoft.ApplicationInsights.ApplicationInsights({
        config: {
          connectionString: cfg.APPINSIGHTS_CONNECTION_STRING,
          enableAutoRouteTracking: true,
          disableFetchTracking: false, // records each API call (duration, status) as a dependency
          enableCorsCorrelation: false // keeps calls to Logic Apps simple (no extra headers)
        }
      });
      ai.loadAppInsights();
      ai.trackPageView({ name: "StormClaim upload page" });
    }
  } catch (e) { console.warn("Application Insights not started", e); }
  const track = (name, props) => { try { ai && ai.trackEvent({ name }, props); } catch (e) { /* ignore */ } };
  const trackError = (err, where) => { try { ai && ai.trackException({ exception: err, properties: { where } }); } catch (e) { /* ignore */ } };

  // ---------- helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtSize = (b) => (!b && b !== 0) ? "" : b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";
  const typeLabel = { photo: "Photo", quote: "Quote", invoice: "Invoice" };
  const statusLabel = { pending: "Pending", reviewed: "Reviewed", "more-info": "More info needed", accepted: "Reviewed" };

  function url(template, claimId, id) {
    return template
      .replace(/\{claimId\}|%7BclaimId%7D/gi, encodeURIComponent(claimId))
      .replace(/\{id\}|%7Bid%7D/gi, encodeURIComponent(id || ""));
  }

  function toast(msg, isError) {
    const t = $("toast");
    t.textContent = msg;
    t.className = "toast" + (isError ? " error" : "");
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, isError ? 7000 : 3500);
  }

  async function readJson(res) {
    const text = await res.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch { return text; }
  }

  // Cosmos DB connector responses come in a few shapes; normalise to an array.
  function asList(body) {
    if (Array.isArray(body)) return body;
    if (!body || typeof body !== "object") return [];
    return body.Documents || body.documents || body.value || body.items || [];
  }

  async function call(method, template, claimId, id, body) {
    if (!template) throw new Error("This endpoint URL is missing in config.js");
    const opts = { method };
    if (body instanceof FormData) opts.body = body;
    else if (body) { opts.body = JSON.stringify(body); opts.headers = { "Content-Type": "application/json" }; }
    const res = await fetch(url(template, claimId, id), opts);
    const data = await readJson(res);
    if (!res.ok) {
      const detail = data && (data.error?.message || data.message || (typeof data === "string" ? data : ""));
      throw new Error(`${method} failed (${res.status})${detail ? ": " + String(detail).slice(0, 160) : ""}`);
    }
    return data;
  }

  // ---------- Demo (mock) API: browser-only, for trying the page without Azure ----------
  const mock = {
    key: "stormclaim-demo",
    all() { try { return JSON.parse(localStorage.getItem(this.key)) || []; } catch { return []; } },
    save(list) { localStorage.setItem(this.key, JSON.stringify(list)); },
    async upload(form) {
      const file = form.get("File");
      let preview = null;
      if (file.type.startsWith("image/") && file.size < 1.5e6) {
        preview = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
      }
      const id = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now());
      const doc = {
        id, claimId: form.get("claimId"), fileName: form.get("FileName"), fileType: form.get("fileType"),
        fileSizeBytes: Number(form.get("fileSize")), userID: Number(form.get("userID")), userName: form.get("userName"),
        fileLocator: id, filePath: `/evidence/${form.get("claimId")}/${id}`, evidenceType: form.get("evidenceType"),
        caption: form.get("caption"), uploadedAt: new Date().toISOString(), reviewStatus: "pending", reviewedBy: null, _preview: preview
      };
      const list = this.all(); list.push(doc);
      try { this.save(list); } catch { doc._preview = null; this.save(list.map((d) => d.id === id ? doc : d)); }
      return doc;
    },
    list(claimId) { return this.all().filter((d) => d.claimId === claimId); },
    get(claimId, id) { const d = this.all().find((x) => x.id === id && x.claimId === claimId); if (!d) throw new Error("Not found (404)"); return Object.assign({}, d, { sasUrl: d._preview }); },
    update(claimId, id, patch) {
      const list = this.all(); const d = list.find((x) => x.id === id && x.claimId === claimId); if (!d) throw new Error("Not found (404)");
      Object.keys(patch).forEach((k) => { if (patch[k] !== undefined && patch[k] !== null) d[k] = patch[k]; });
      this.save(list); return d;
    },
    remove(claimId, id) { this.save(this.all().filter((x) => !(x.id === id && x.claimId === claimId))); return null; }
  };

  // ---------- API (Azure or mock) ----------
  const api = {
    upload: (claimId, form) => cfg.MOCK ? mock.upload(form) : call("POST", cfg.IUPS_URL, claimId, null, form),
    list: async (claimId) => cfg.MOCK ? mock.list(claimId) : asList(await call("GET", cfg.RAI_URL, claimId)),
    get: (claimId, id) => cfg.MOCK ? mock.get(claimId, id) : call("GET", cfg.RIPS_URL, claimId, id),
    update: (claimId, id, patch) => cfg.MOCK ? mock.update(claimId, id, patch) : call("PUT", cfg.UIPS_URL, claimId, id, patch),
    remove: (claimId, id) => cfg.MOCK ? mock.remove(claimId, id) : call("DELETE", cfg.DIPS_URL, claimId, id)
  };

  // ---------- state ----------
  let claimId = $("claimId").value.trim();
  let selectedFile = null;
  let items = [];
  let editing = null;

  // ---------- rendering ----------
  function render() {
    const box = $("fileList");
    if (!items.length) {
      box.innerHTML = `<div class="empty">No evidence uploaded for ${esc(claimId)} yet.</div>`;
      return;
    }
    items.sort((a, b) => String(b.uploadedAt || "").localeCompare(String(a.uploadedAt || "")));
    box.innerHTML = items.map((d) => {
      const status = d.reviewStatus || "pending";
      const isImage = String(d.fileType || "").startsWith("image/") || /\.(jpe?g|png)$/i.test(d.fileName || "");
      const thumb = d.sasUrl
        ? (isImage
            ? `<a href="${esc(d.sasUrl)}" target="_blank" rel="noopener"><img class="thumb" src="${esc(d.sasUrl)}" alt="${esc(d.fileName)}"></a>`
            : `<a class="thumb" href="${esc(d.sasUrl)}" target="_blank" rel="noopener">PDF</a>`)
        : `<span class="thumb">${isImage ? "IMG" : "PDF"}</span>`;
      return `<div class="file-row" data-id="${esc(d.id)}">
        ${thumb}
        <div><div class="file-name">${esc(d.fileName)}</div>${d.caption ? `<div class="file-caption">${esc(d.caption)}</div>` : ""}</div>
        <div class="file-meta">${esc(typeLabel[d.evidenceType] || d.evidenceType || "File")} · ${esc(fmtSize(d.fileSizeBytes))}</div>
        <div class="badge-cell"><span class="badge badge-${esc(status === "accepted" ? "reviewed" : status)}">${esc(statusLabel[status] || status)}</span></div>
        <div class="row-actions">
          <button class="btn btn-small" data-action="edit" type="button">Edit</button>
          <button class="btn btn-small" data-action="delete" type="button">Delete</button>
        </div>
      </div>`;
    }).join("");
  }

  async function loadList() {
    $("fileList").innerHTML = `<div class="empty">Loading…</div>`;
    try {
      items = await api.list(claimId);
      render();
      // Ask RIPS for each record so it can return a short-lived SAS link for the preview.
      await Promise.all(items.map(async (d, i) => {
        try {
          const full = await api.get(claimId, d.id);
          if (full && typeof full === "object") items[i] = Object.assign({}, d, full);
        } catch (e) { console.warn("RIPS failed for", d.id, e); }
      }));
      render();
      track("ListEvidence", { claimId, count: String(items.length) });
    } catch (e) {
      items = [];
      $("fileList").innerHTML = `<div class="empty">Could not load files: ${esc(e.message)}</div>`;
      trackError(e, "list");
    }
  }

  // ---------- file choosing ----------
  function chooseFile(file) {
    if (!file) return;
    if (!ALLOWED.includes(file.type)) { toast("Only JPEG, PNG or PDF files are allowed.", true); return; }
    if (file.size > MAX_BYTES) { toast("That file is over 25 MB.", true); return; }
    selectedFile = file;
    $("dropText").textContent = `${file.name} (${fmtSize(file.size)})`;
    $("dropZone").classList.add("has-file");
    if (file.type === "application/pdf") $("evidenceType").value = "quote";
  }
  $("fileInput").addEventListener("change", (e) => chooseFile(e.target.files[0]));
  const dz = $("dropZone");
  ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
  dz.addEventListener("drop", (e) => chooseFile(e.dataTransfer.files[0]));
  dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileInput").click(); } });

  // ---------- upload (IUPS) ----------
  $("uploadForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!selectedFile) { toast("Choose a photo or PDF first.", true); return; }
    const btn = $("uploadBtn");
    btn.disabled = true; btn.textContent = "Uploading…";
    // Field names follow Lab 6 (File, FileName, userID, userName) plus claim fields.
    const form = new FormData();
    form.append("File", selectedFile, selectedFile.name);
    form.append("FileName", selectedFile.name);
    form.append("userID", String(cfg.USER_ID));
    form.append("userName", cfg.USER_NAME);
    form.append("claimId", claimId);
    form.append("evidenceType", $("evidenceType").value);
    form.append("caption", $("caption").value.trim());
    form.append("fileType", selectedFile.type);
    form.append("fileSize", String(selectedFile.size));
    const started = performance.now();
    try {
      await api.upload(claimId, form);
      track("UploadEvidence", { claimId, fileType: selectedFile.type, sizeBytes: String(selectedFile.size), ms: String(Math.round(performance.now() - started)) });
      toast(`Uploaded ${selectedFile.name}`);
      selectedFile = null;
      $("fileInput").value = "";
      $("caption").value = "";
      $("evidenceType").value = "photo";
      $("dropText").textContent = "Drop photos or PDFs here, or click to choose";
      $("dropZone").classList.remove("has-file");
      await loadList();
    } catch (err) {
      toast(`Upload failed: ${err.message}`, true);
      trackError(err, "upload");
    } finally {
      btn.disabled = false; btn.textContent = "Upload";
    }
  });

  // ---------- edit (UIPS) and delete (DIPS) ----------
  $("fileList").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const id = btn.closest(".file-row").dataset.id;
    editing = items.find((d) => d.id === id);
    if (!editing) return;
    if (btn.dataset.action === "edit") {
      $("editName").textContent = editing.fileName;
      $("editCaption").value = editing.caption || "";
      $("editStatus").value = editing.reviewStatus === "accepted" ? "reviewed" : (editing.reviewStatus || "pending");
      $("editDialog").showModal();
    } else {
      $("deleteName").textContent = editing.fileName;
      $("deleteDialog").showModal();
    }
  });

  $("editDialog").addEventListener("close", async () => {
    if ($("editDialog").returnValue !== "save" || !editing) return;
    const patch = { caption: $("editCaption").value.trim(), reviewStatus: $("editStatus").value };
    if (patch.reviewStatus !== "pending") patch.reviewedBy = 101; // demo handler ID
    try {
      await api.update(claimId, editing.id, patch);
      track("UpdateEvidence", { claimId, status: patch.reviewStatus });
      toast("Changes saved");
      await loadList();
    } catch (err) {
      toast(`Update failed: ${err.message}`, true);
      trackError(err, "update");
    }
  });

  $("deleteDialog").addEventListener("close", async () => {
    if ($("deleteDialog").returnValue !== "delete" || !editing) return;
    const name = editing.fileName;
    try {
      await api.remove(claimId, editing.id);
      track("DeleteEvidence", { claimId });
      toast(`Deleted ${name}`);
      await loadList();
    } catch (err) {
      toast(`Delete failed: ${err.message}`, true);
      trackError(err, "delete");
    }
  });

  // ---------- claim switching ----------
  $("claimForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("claimId").value.trim().toUpperCase();
    if (!v) return;
    claimId = v;
    $("claimId").value = v;
    $("claimTitle").textContent = v;
    loadList();
  });
  $("refreshBtn").addEventListener("click", loadList);

  // ---------- start ----------
  $("userBadge").textContent = cfg.USER_NAME;
  const configured = cfg.MOCK || (cfg.IUPS_URL && cfg.RAI_URL);
  $("setupBanner").hidden = !!configured;
  $("mockBanner").hidden = !cfg.MOCK;
  if (configured) loadList(); else render();
})();
