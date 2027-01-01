(() => {
  "use strict";

  const ALLOWED_IMAGE = new Set([".jpg", ".jpeg", ".png", ".webp"]);
  const ALLOWED_VIDEO = new Set([".mp4", ".mov", ".avi", ".mkv", ".webm"]);
  const ALLOWED_AUDIO = new Set([".wav", ".mp3", ".flac", ".m4a"]);
  const ALLOWED_ALL = new Set([...ALLOWED_IMAGE, ...ALLOWED_VIDEO, ...ALLOWED_AUDIO]);

  const POLL_INTERVAL_MS = 1500;
  const HEALTH_POLL_MS = 1500;
  const MAX_POLL_ERRORS = 4;

  const VERDICT_META = {
    AUTHENTIC: {
      tag: "Low Risk",
      summary: "All available modalities stayed below the 0.50 synthetic probability threshold.",
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5 4.5 5.6v5.8c0 4.9 3.2 9.1 7.5 10.6 4.3-1.5 7.5-5.7 7.5-10.6V5.6L12 2.5Z"/><path d="m9 12 2 2 4-4.2"/></svg>`,
    },
    VISUAL_MANIPULATION: {
      tag: "Visual Risk",
      summary: "Face deepfake or full-frame AI detectors exceeded the 0.50 threshold while audio stayed below threshold or unavailable.",
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.8 19.5h18.4L12 3Z"/><path d="M12 9.5v4.5m0 3h.01"/></svg>`,
    },
    AUDIO_SPOOF: {
      tag: "Audio Risk",
      summary: "Audio speech windows exceeded the 0.50 spoof probability threshold while visual detectors stayed below threshold or unavailable.",
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.8 19.5h18.4L12 3Z"/><path d="M12 9.5v4.5m0 3h.01"/></svg>`,
    },
    FULL_SYNTHETIC: {
      tag: "Critical Risk",
      summary: "Visual detection (face or full-frame AI) and audio detection both exceeded the 0.50 synthetic probability threshold.",
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5 4.5 5.6v5.8c0 4.9 3.2 9.1 7.5 10.6 4.3-1.5 7.5-5.7 7.5-10.6V5.6L12 2.5Z"/><path d="m9.5 9.5 5 5m0-5-5 5"/></svg>`,
    },
    UNANALYZABLE: {
      tag: "No Signal",
      summary: "No decodable image, detectable face, or usable audio stream was found in the uploaded media.",
      icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 4.9.8c0 1.6-2.4 2-2.4 3.4m0 2.8h.01"/></svg>`,
    },
  };

  const state = {
    selectedFile: null,
    previewUrl: null,
    activeMediaEl: null,
    pollTimer: null,
    healthTimer: null,
    elapsedTimer: null,
    startTimeMs: 0,
    isBusy: false,
    modelsReady: false,
    initError: null,
    deployMode: "compose",
    visionChart: null,
    audioChart: null,
    lastBundle: null,
    lastReportId: null,
    maxUploadMb: 50,
    rateLimitPerMin: 10,
  };

  const $ = (id) => document.getElementById(id);

  const els = {
    tabBtnAnalyze: $("tabBtnAnalyze"),
    tabBtnVerify: $("tabBtnVerify"),
    viewAnalyze: $("viewAnalyze"),
    viewVerify: $("viewVerify"),
    healthBadge: $("healthBadge"),
    healthText: $("healthText"),

    modelLoaderCard: $("modelLoaderCard"),
    loaderSpinner: $("loaderSpinner"),
    loaderEyebrow: $("loaderEyebrow"),
    loaderTitle: $("loaderTitle"),
    loaderStage: $("loaderStage"),
    loaderCountPill: $("loaderCountPill"),
    loaderProgressTrack: $("loaderProgressTrack"),
    loaderProgressFill: $("loaderProgressFill"),
    loaderNote: $("loaderNote"),
    loaderErrorBox: $("loaderErrorBox"),

    dropZone: $("dropZone"),
    fileInput: $("fileInput"),
    dropEmpty: $("dropEmpty"),
    dropSelected: $("dropSelected"),
    fileKindIcon: $("fileKindIcon"),
    fileName: $("fileName"),
    fileExtBadge: $("fileExtBadge"),
    fileSize: $("fileSize"),
    fileStreamType: $("fileStreamType"),
    clearFileBtn: $("clearFileBtn"),
    uploadError: $("uploadError"),
    analyzeBtn: $("analyzeBtn"),
    analyzeBtnLabel: $("analyzeBtnLabel"),
    newAnalysisBtn: $("newAnalysisBtn"),
    limitsNote: $("limitsNote"),

    previewPlaceholder: $("previewPlaceholder"),
    imagePreview: $("imagePreview"),
    videoPreview: $("videoPreview"),
    audioPreviewWrap: $("audioPreviewWrap"),
    audioPreview: $("audioPreview"),
    previewCodecNote: $("previewCodecNote"),

    progressCard: $("progressCard"),
    progressSpinner: $("progressSpinner"),
    progressTitle: $("progressTitle"),
    progressSubtitle: $("progressSubtitle"),
    progressTimer: $("progressTimer"),
    jobIdPill: $("jobIdPill"),
    stepper: $("stepper"),
    stepUploadingDetail: $("stepUploadingDetail"),
    stepQueuedDetail: $("stepQueuedDetail"),
    stepProcessingDetail: $("stepProcessingDetail"),
    stepSignedDetail: $("stepSignedDetail"),
    uploadProgressBarWrap: $("uploadProgressBarWrap"),
    uploadProgressBar: $("uploadProgressBar"),
    pipelineError: $("pipelineError"),

    resultsSection: $("resultsSection"),
    verdictBanner: $("verdictBanner"),
    verdictIcon: $("verdictIcon"),
    verdictTitle: $("verdictTitle"),
    verdictTag: $("verdictTag"),
    verdictSummary: $("verdictSummary"),
    statThreshold: $("statThreshold"),
    statProcTime: $("statProcTime"),
    statFilename: $("statFilename"),

    visionStatusBadge: $("visionStatusBadge"),
    visionGauge: $("visionGauge"),
    visionMean: $("visionMean"),
    visionMax: $("visionMax"),
    visionCount: $("visionCount"),
    visionFlagCount: $("visionFlagCount"),
    visionFlagWrap: $("visionFlagWrap"),
    visionFlagChips: $("visionFlagChips"),

    sceneStatusBadge: $("sceneStatusBadge"),
    sceneGauge: $("sceneGauge"),
    sceneScoreLabel: $("sceneScoreLabel"),
    sceneScore: $("sceneScore"),
    sceneMax: $("sceneMax"),
    sceneCount: $("sceneCount"),
    sceneFlagCount: $("sceneFlagCount"),
    sceneFlagWrap: $("sceneFlagWrap"),
    sceneFlagChips: $("sceneFlagChips"),

    audioStatusBadge: $("audioStatusBadge"),
    audioGauge: $("audioGauge"),
    audioMean: $("audioMean"),
    audioMax: $("audioMax"),
    audioCount: $("audioCount"),
    audioFlagCount: $("audioFlagCount"),
    audioFlagWrap: $("audioFlagWrap"),
    audioFlagChips: $("audioFlagChips"),

    visionChart: $("visionChart"),
    visionChartFallback: $("visionChartFallback"),
    visionChartEmpty: $("visionChartEmpty"),
    audioChart: $("audioChart"),
    audioChartFallback: $("audioChartFallback"),
    audioChartEmpty: $("audioChartEmpty"),

    custodyAlgorithm: $("custodyAlgorithm"),
    custodyVerifyBadge: $("custodyVerifyBadge"),
    custodyReportId: $("custodyReportId"),
    custodySigBytes: $("custodySigBytes"),
    custodyPubBytes: $("custodyPubBytes"),
    custodyDbTag: $("custodyDbTag"),
    custodyCreatedAt: $("custodyCreatedAt"),
    custodySha256: $("custodySha256"),
    downloadJsonBtn: $("downloadJsonBtn"),
    reverifyBtn: $("reverifyBtn"),
    sigHexDetails: $("sigHexDetails"),
    custodySigHex: $("custodySigHex"),
    custodyPubHex: $("custodyPubHex"),

    rawJsonPre: $("rawJsonPre"),
    copyRawJsonBtn: $("copyRawJsonBtn"),

    verifyHeroDesc: $("verifyHeroDesc"),
    verifyForm: $("verifyForm"),
    verifyInput: $("verifyInput"),
    verifySubmitBtn: $("verifySubmitBtn"),
    verifyError: $("verifyError"),
    verifyResult: $("verifyResult"),
    verifyStatusBanner: $("verifyStatusBanner"),
    verifyStatusIcon: $("verifyStatusIcon"),
    verifyStatusTitle: $("verifyStatusTitle"),
    verifyStatusDesc: $("verifyStatusDesc"),
    verifyVerdictBadge: $("verifyVerdictBadge"),
    vrReportId: $("vrReportId"),
    vrAlgorithm: $("vrAlgorithm"),
    vrSigBytes: $("vrSigBytes"),
    vrPubBytes: $("vrPubBytes"),
    vrCreatedAt: $("vrCreatedAt"),
    vrSha256: $("vrSha256"),
    verifyRawJson: $("verifyRawJson"),
  };

  /* -------------------- Utilities -------------------- */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "—";
    if (bytes === 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const val = bytes / Math.pow(1024, i);
    return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
  }

  function formatExactBytes(n) {
    return typeof n === "number" && Number.isFinite(n) ? `${n.toLocaleString()} B` : "—";
  }

  function formatProb(prob) {
    if (typeof prob !== "number" || !Number.isFinite(prob)) return "N/A";
    return `${(prob * 100).toFixed(2)}% (${prob.toFixed(4)})`;
  }

  function formatSec(sec) {
    if (typeof sec !== "number" || !Number.isFinite(sec)) return "—";
    return `${sec.toFixed(sec < 10 ? 2 : 1)}s`;
  }

  function formatTimestamp(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
  }

  function fileExt(name) {
    const idx = name.lastIndexOf(".");
    return idx >= 0 ? name.slice(idx).toLowerCase() : "";
  }

  function shortHash(str, left = 10, right = 6) {
    if (!str || str.length <= left + right + 3) return str || "";
    return `${str.slice(0, left)}…${str.slice(-right)}`;
  }

  function highlightJson(obj) {
    const json = JSON.stringify(obj, null, 2) || "";
    const escaped = escapeHtml(json);
    return escaped.replace(
      /(&quot;(?:\\u[a-zA-Z0-9]{4}|\\[^u]|(?!&quot;).)*&quot;(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      (match) => {
        let cls = "j-num";
        if (match.startsWith("&quot;")) {
          cls = match.endsWith(":") ? "j-key" : "j-str";
        } else if (match === "true" || match === "false") {
          cls = "j-bool";
        } else if (match === "null") {
          cls = "j-null";
        }
        return `<span class="${cls}">${match}</span>`;
      }
    );
  }

  async function copyText(text, btn) {
    if (!text || text === "—") return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = "Copied";
      btn.classList.add("is-copied");
      setTimeout(() => {
        btn.textContent = orig;
        btn.classList.remove("is-copied");
      }, 1400);
    }
  }

  function seekPreview(sec) {
    if (!state.activeMediaEl || !Number.isFinite(sec)) return;
    try {
      const maxDur = Number.isFinite(state.activeMediaEl.duration) ? state.activeMediaEl.duration : sec;
      state.activeMediaEl.currentTime = Math.max(0, Math.min(sec, maxDur));
      state.activeMediaEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
      state.activeMediaEl.play().catch(() => {});
    } catch {
      // Ignore seek errors on unseekable local codecs
    }
  }

  function isStandalone() {
    return state.deployMode === "standalone";
  }

  function syncAnalyzeButton() {
    if (state.isBusy) {
      els.analyzeBtn.disabled = true;
      els.analyzeBtnLabel.textContent = "Analyzing…";
      return;
    }
    if (state.initError) {
      els.analyzeBtn.disabled = true;
      els.analyzeBtnLabel.textContent = "Models Unavailable";
      return;
    }
    if (!state.modelsReady) {
      els.analyzeBtn.disabled = true;
      els.analyzeBtnLabel.textContent = "Loading Models…";
      return;
    }
    els.analyzeBtn.disabled = !state.selectedFile;
    els.analyzeBtnLabel.textContent = "Run Forensic Analysis";
  }

  function applyModeLabels() {
    const standalone = isStandalone();
    if (!state.isBusy && els.resultsSection.hidden) {
      els.stepQueuedDetail.textContent = standalone ? "In-process queue" : "Redis job queue";
      els.stepSignedDetail.textContent = standalone ? "ML-DSA-65 + SQLite" : "ML-DSA-65 + Postgres";
    }
    els.custodyDbTag.textContent = standalone ? "SQLite (WAL)" : "PostgreSQL";
    els.verifyHeroDesc.innerHTML = standalone
      ? `Queries SQLite for the canonical report payload and re-verifies its stored NIST FIPS 204 <code>ML-DSA-65</code> signature in real time via <code>GET /v1/verify/{report_id}</code>.`
      : `Queries PostgreSQL for the canonical report payload and re-verifies its stored NIST FIPS 204 <code>ML-DSA-65</code> signature in real time via <code>GET /v1/verify/{report_id}</code>.`;
  }

  /* -------------------- Tabs, Readiness & Limits -------------------- */
  function switchTab(tab) {
    const isVerify = tab === "verify";
    els.tabBtnAnalyze.classList.toggle("is-active", !isVerify);
    els.tabBtnVerify.classList.toggle("is-active", isVerify);
    els.tabBtnAnalyze.setAttribute("aria-selected", String(!isVerify));
    els.tabBtnVerify.setAttribute("aria-selected", String(isVerify));
    els.viewAnalyze.hidden = isVerify;
    els.viewVerify.hidden = !isVerify;
  }

  function updateLoaderSteps(stageText, hasError) {
    const match = String(stageText || "").match(/\((\d)\s*\/\s*3\)/);
    const activeNum = match ? Number(match[1]) : 0;
    const fillPct = hasError ? 100 : activeNum > 0 ? Math.round(((activeNum - 0.35) / 3) * 100) : 12;
    els.loaderProgressFill.style.width = `${fillPct}%`;
    els.loaderProgressTrack.setAttribute("aria-valuenow", String(Math.max(0, activeNum - 1)));
    els.loaderCountPill.textContent = activeNum > 0 ? `${activeNum} / 3` : "0 / 3";

    els.modelLoaderCard.querySelectorAll(".loader-step").forEach((el) => {
      const n = Number(el.dataset.modelStep);
      el.classList.remove("is-active", "is-done", "is-error");
      if (hasError && n === activeNum) el.classList.add("is-error");
      else if (activeNum > 0 && n < activeNum) el.classList.add("is-done");
      else if (activeNum > 0 && n === activeNum) el.classList.add("is-active");
    });
  }

  function stopHealthPoll() {
    if (state.healthTimer) {
      clearTimeout(state.healthTimer);
      state.healthTimer = null;
    }
  }

  async function checkHealth() {
    stopHealthPoll();
    try {
      const res = await fetch("/v1/health", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      const ready = typeof data.models_ready === "boolean" ? data.models_ready : data.status === "ok";
      const stage = data.loading_stage || (ready ? "Ready" : "Loading models…");
      const err = data.init_error || null;

      state.modelsReady = ready;
      state.initError = err;

      if (err) {
        els.healthBadge.className = "health-pill is-down";
        els.healthText.textContent = "Models Failed";
        els.healthBadge.title = err;

        els.modelLoaderCard.hidden = false;
        els.modelLoaderCard.classList.add("is-error");
        els.loaderSpinner.hidden = true;
        els.loaderEyebrow.textContent = "Initialization Error";
        els.loaderTitle.textContent = "Failed to load forensics models";
        els.loaderStage.textContent = stage;
        els.loaderErrorBox.textContent = err;
        els.loaderErrorBox.hidden = false;
        updateLoaderSteps(stage, true);
        syncAnalyzeButton();
        return;
      }

      if (ready) {
        els.healthBadge.className = "health-pill is-ok";
        els.healthText.textContent = "Gateway Ready";
        els.healthBadge.title = "GET /v1/health — all models ready";
        els.modelLoaderCard.hidden = true;
        els.modelLoaderCard.classList.remove("is-error");
        els.loaderErrorBox.hidden = true;
        syncAnalyzeButton();
        return;
      }

      // Still loading models
      els.healthBadge.className = "health-pill is-loading";
      els.healthText.textContent = "Loading Models…";
      els.healthBadge.title = stage;

      els.modelLoaderCard.hidden = false;
      els.modelLoaderCard.classList.remove("is-error");
      els.loaderSpinner.hidden = false;
      els.loaderEyebrow.textContent = "Warming Up Inference Engines";
      els.loaderTitle.textContent = "Preparing forensics models…";
      els.loaderStage.textContent = stage;
      els.loaderErrorBox.hidden = true;
      updateLoaderSteps(stage, false);
      syncAnalyzeButton();

      state.healthTimer = setTimeout(checkHealth, HEALTH_POLL_MS);
    } catch {
      state.modelsReady = false;
      els.healthBadge.className = "health-pill is-down";
      els.healthText.textContent = "Offline";
      els.healthBadge.title = "Could not reach GET /v1/health";
      syncAnalyzeButton();
      state.healthTimer = setTimeout(checkHealth, HEALTH_POLL_MS * 2);
    }
  }

  async function loadLimits() {
    try {
      const res = await fetch("/v1/limits", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data.max_upload_mb === "number" && data.max_upload_mb > 0) {
        state.maxUploadMb = data.max_upload_mb;
      }
      if (typeof data.rate_limit_per_min === "number" && data.rate_limit_per_min >= 0) {
        state.rateLimitPerMin = data.rate_limit_per_min;
      }
      if (data.mode === "standalone" || data.mode === "compose") {
        state.deployMode = data.mode;
      }
      const parts = [`Max ${state.maxUploadMb} MB`];
      if (state.rateLimitPerMin > 0) parts.push(`${state.rateLimitPerMin} uploads/min`);
      parts.push("files purged after inference");
      els.limitsNote.textContent = `${parts.join(" · ")}.`;
      applyModeLabels();
    } catch {
      // Keep default display text when limits endpoint isn't reachable
    }
  }

  /* -------------------- Upload & Local Preview -------------------- */
  function showUploadError(msg) {
    if (!msg) {
      els.uploadError.hidden = true;
      els.uploadError.textContent = "";
      return;
    }
    els.uploadError.textContent = msg;
    els.uploadError.hidden = false;
  }

  function revokePreviewUrl() {
    if (state.previewUrl) {
      URL.revokeObjectURL(state.previewUrl);
      state.previewUrl = null;
    }
    state.activeMediaEl = null;
    els.imagePreview.removeAttribute("src");
    els.videoPreview.removeAttribute("src");
    els.videoPreview.load();
    els.audioPreview.removeAttribute("src");
    els.audioPreview.load();
  }

  function resetFileSelection() {
    if (state.isBusy) return;
    state.selectedFile = null;
    els.fileInput.value = "";
    revokePreviewUrl();
    showUploadError("");
    els.dropEmpty.hidden = false;
    els.dropSelected.hidden = true;
    els.dropZone.classList.remove("has-file");
    els.previewPlaceholder.hidden = false;
    els.imagePreview.hidden = true;
    els.videoPreview.hidden = true;
    els.audioPreviewWrap.hidden = true;
    els.previewCodecNote.hidden = true;
    syncAnalyzeButton();
  }

  function selectFile(file) {
    if (!file || state.isBusy) return;
    const ext = fileExt(file.name);
    if (!ALLOWED_ALL.has(ext)) {
      showUploadError(
        `Unsupported file type "${ext || "unknown"}". Allowed: ${[...ALLOWED_ALL].join(", ")}.`
      );
      return;
    }
    if (file.size === 0) {
      showUploadError("Selected file is empty (0 B).");
      return;
    }
    if (file.size > state.maxUploadMb * 1024 * 1024) {
      showUploadError(
        `File is ${formatBytes(file.size)}, exceeding the ${state.maxUploadMb} MB upload limit.`
      );
      return;
    }

    showUploadError("");
    revokePreviewUrl();
    state.selectedFile = file;

    const isImage = ALLOWED_IMAGE.has(ext);
    const isAudio = ALLOWED_AUDIO.has(ext);
    els.dropEmpty.hidden = true;
    els.dropSelected.hidden = false;
    els.dropZone.classList.add("has-file");
    els.fileName.textContent = file.name;
    els.fileExtBadge.textContent = ext.replace(".", "").toUpperCase();
    els.fileSize.textContent = formatBytes(file.size);
    els.fileStreamType.textContent = isImage ? "Image File" : isAudio ? "Audio Track" : "Video Container";

    els.fileKindIcon.classList.toggle("is-audio", isAudio);
    els.fileKindIcon.classList.toggle("is-image", isImage);
    if (isImage) {
      els.fileKindIcon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-6 6-2-2-5 5"/></svg>`;
    } else if (isAudio) {
      els.fileKindIcon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 10v4m4-7v10m4-12v14m4-9v4m4-5v6"/></svg>`;
    } else {
      els.fileKindIcon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5" width="14" height="14" rx="2.5"/><path d="m17 10 4-2.5v9L17 14v-4Z"/></svg>`;
    }

    const url = URL.createObjectURL(file);
    state.previewUrl = url;
    els.previewPlaceholder.hidden = true;
    els.previewCodecNote.hidden = true;
    els.imagePreview.hidden = true;
    els.videoPreview.hidden = true;
    els.audioPreviewWrap.hidden = true;

    if (isImage) {
      els.imagePreview.hidden = false;
      els.imagePreview.src = url;
      state.activeMediaEl = null;
      els.imagePreview.onerror = () => {
        els.previewCodecNote.hidden = false;
      };
    } else if (isAudio) {
      els.audioPreviewWrap.hidden = false;
      els.audioPreview.src = url;
      state.activeMediaEl = els.audioPreview;
      els.audioPreview.onerror = () => {
        els.previewCodecNote.hidden = false;
      };
    } else {
      els.videoPreview.hidden = false;
      els.videoPreview.src = url;
      state.activeMediaEl = els.videoPreview;
      els.videoPreview.onerror = () => {
        els.previewCodecNote.hidden = false;
      };
    }

    els.newAnalysisBtn.hidden = true;
    syncAnalyzeButton();
  }

  /* -------------------- Stepper & Polling -------------------- */
  function setStepState(stepName, mode, detailText) {
    const stepEl = els.stepper.querySelector(`.step[data-step="${stepName}"]`);
    if (!stepEl) return;
    stepEl.classList.remove("is-active", "is-done", "is-error");
    if (mode) stepEl.classList.add(`is-${mode}`);
    if (detailText != null) {
      const d = stepEl.querySelector(".step-detail");
      if (d) d.textContent = detailText;
    }
  }

  function resetStepper() {
    const standalone = isStandalone();
    els.pipelineError.hidden = true;
    els.pipelineError.textContent = "";
    els.uploadProgressBarWrap.hidden = false;
    els.uploadProgressBar.style.width = "0%";
    els.progressSpinner.hidden = false;
    els.jobIdPill.hidden = true;
    setStepState("uploading", "active", "0%");
    setStepState("queued", null, standalone ? "In-process queue" : "Redis job queue");
    setStepState("processing", null, "B2 + ConvNeXt + Wav2Vec2");
    setStepState("signed", null, standalone ? "ML-DSA-65 + SQLite" : "ML-DSA-65 + Postgres");
  }

  function stopTimers() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
    if (state.elapsedTimer) {
      clearInterval(state.elapsedTimer);
      state.elapsedTimer = null;
    }
  }

  function startElapsedTimer() {
    state.startTimeMs = performance.now();
    els.progressTimer.textContent = "0.0s";
    state.elapsedTimer = setInterval(() => {
      const sec = (performance.now() - state.startTimeMs) / 1000;
      els.progressTimer.textContent = `${sec.toFixed(1)}s`;
    }, 100);
  }

  function uploadFileXhr(file) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/v1/analyze");
      xhr.responseType = "json";

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const pct = Math.round((ev.loaded / ev.total) * 100);
          els.uploadProgressBar.style.width = `${pct}%`;
          els.stepUploadingDetail.textContent = `${pct}% (${formatBytes(ev.loaded)})`;
        }
      };

      xhr.onload = () => {
        const body = xhr.response ?? (() => {
          try { return JSON.parse(xhr.responseText); } catch { return null; }
        })();
        if (xhr.status >= 200 && xhr.status < 300 && body && body.job_id) {
          resolve(body);
        } else {
          const retryAfter = xhr.getResponseHeader("Retry-After");
          let msg = (body && body.detail) || `Upload failed (HTTP ${xhr.status})`;
          if (xhr.status === 413 && !(body && body.detail)) {
            msg = `File exceeds the maximum upload size of ${state.maxUploadMb} MB.`;
          } else if (xhr.status === 429 && retryAfter && !msg.includes("Try again")) {
            msg = `${msg} Try again in ${retryAfter}s.`;
          } else if (xhr.status === 503 && retryAfter && !msg.includes("retry")) {
            msg = `${msg} Retry in ${retryAfter}s.`;
          }
          reject(new Error(msg));
        }
      };

      xhr.onerror = () => reject(new Error("Network error while uploading media."));
      xhr.ontimeout = () => reject(new Error("Upload timed out."));

      const fd = new FormData();
      fd.append("file", file);
      xhr.send(fd);
    });
  }

  function handlePipelineFailure(message, failedStep) {
    stopTimers();
    state.isBusy = false;
    els.progressSpinner.hidden = true;
    els.progressTitle.textContent = "Analysis Failed";
    els.progressSubtitle.textContent = "The pipeline stopped before producing a signed report.";
    els.pipelineError.textContent = message;
    els.pipelineError.hidden = false;
    if (failedStep) setStepState(failedStep, "error", "Failed");
    syncAnalyzeButton();
    if (state.modelsReady && state.selectedFile) els.analyzeBtnLabel.textContent = "Retry Analysis";
    els.newAnalysisBtn.hidden = false;
    els.clearFileBtn.disabled = false;
  }

  async function runAnalysis() {
    if (!state.selectedFile || state.isBusy || !state.modelsReady) return;
    stopTimers();
    state.isBusy = true;
    syncAnalyzeButton();
    els.clearFileBtn.disabled = true;
    els.newAnalysisBtn.hidden = true;
    els.resultsSection.hidden = true;
    els.progressCard.hidden = false;
    resetStepper();
    els.progressTitle.textContent = "Uploading Media";
    els.progressSubtitle.textContent = `Streaming ${state.selectedFile.name} to gateway and computing SHA-256…`;
    startElapsedTimer();

    let jobId = null;
    try {
      const accepted = await uploadFileXhr(state.selectedFile);
      jobId = accepted.job_id;
      els.uploadProgressBar.style.width = "100%";
      els.uploadProgressBarWrap.hidden = true;
      setStepState("uploading", "done", "100% uploaded");
      setStepState("queued", "active", `SHA ${shortHash(accepted.media_sha256, 8, 4)}`);
      els.jobIdPill.textContent = `job ${shortHash(jobId, 8, 4)}`;
      els.jobIdPill.title = jobId;
      els.jobIdPill.hidden = false;
      els.progressTitle.textContent = "Queued for Analysis";
      els.progressSubtitle.textContent = `Job ${jobId} accepted (202). Waiting for worker…`;
    } catch (err) {
      handlePipelineFailure(err.message || String(err), "uploading");
      return;
    }

    let consecutiveErrors = 0;
    const pollOnce = async () => {
      try {
        const res = await fetch(`/v1/status/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        if (!res.ok) {
          let detail = `Status check failed (HTTP ${res.status})`;
          try {
            const b = await res.json();
            if (b && b.detail) detail = b.detail;
          } catch {}
          throw new Error(detail);
        }
        const sr = await res.json();
        consecutiveErrors = 0;

        if (sr.status === "queued") {
          setStepState("queued", "active", "Waiting in queue");
          els.progressTitle.textContent = "Queued for Analysis";
          els.progressSubtitle.textContent = "Waiting for the forensics worker…";
          state.pollTimer = setTimeout(pollOnce, POLL_INTERVAL_MS);
          return;
        }

        if (sr.status === "processing") {
          setStepState("queued", "done", "Dequeued");
          setStepState("processing", "active", "Running ONNX");
          els.progressTitle.textContent = "Running ONNX Inference";
          els.progressSubtitle.textContent = "Scoring with EfficientNet-B2, ConvNeXt-Tiny, and/or Wav2Vec2-base…";
          state.pollTimer = setTimeout(pollOnce, POLL_INTERVAL_MS);
          return;
        }

        if (sr.status === "failed") {
          handlePipelineFailure(sr.error || "Worker reported a processing failure.", "processing");
          return;
        }

        if (sr.status === "completed") {
          const dbLabel = isStandalone() ? "SQLite" : "PostgreSQL";
          setStepState("queued", "done", "Dequeued");
          setStepState("processing", "done", formatSec(sr.report?.processing_time_sec));
          setStepState("signed", "active", "Verifying signature");
          els.progressTitle.textContent = "Verifying ML-DSA-65 Signature";
          els.progressSubtitle.textContent = `Re-verifying canonical JSON payload against ${dbLabel}…`;

          let verification = null;
          let verifyErrMsg = null;
          try {
            const vr = await fetch(`/v1/verify/${encodeURIComponent(sr.report?.report_id || jobId)}`, { cache: "no-store" });
            if (vr.ok) verification = await vr.json();
            else verifyErrMsg = `Verification returned HTTP ${vr.status}`;
          } catch (ve) {
            verifyErrMsg = ve.message || "Could not reach verification endpoint";
          }

          stopTimers();
          state.isBusy = false;
          els.progressSpinner.hidden = true;

          if (verification && verification.signature_valid) {
            setStepState("signed", "done", "FIPS 204 valid");
            els.progressTitle.textContent = "Signed & Verified";
            els.progressSubtitle.textContent = "Multimodal inference complete and post-quantum signature verified.";
          } else if (verification && verification.signature_valid === false) {
            setStepState("signed", "error", "Invalid sig");
            els.progressTitle.textContent = "Signature Check Failed";
            els.progressSubtitle.textContent = "Report completed, but ML-DSA-65 signature verification returned invalid.";
          } else {
            setStepState("signed", "done", "Unverified");
            els.progressTitle.textContent = "Analysis Complete";
            els.progressSubtitle.textContent = verifyErrMsg || "Report completed.";
          }

          syncAnalyzeButton();
          els.newAnalysisBtn.hidden = false;
          els.clearFileBtn.disabled = false;

          renderResults(sr, verification, verifyErrMsg);
          return;
        }

        state.pollTimer = setTimeout(pollOnce, POLL_INTERVAL_MS);
      } catch (err) {
        consecutiveErrors += 1;
        if (consecutiveErrors >= MAX_POLL_ERRORS) {
          handlePipelineFailure(err.message || "Lost contact with status endpoint.", "processing");
          return;
        }
        state.pollTimer = setTimeout(pollOnce, POLL_INTERVAL_MS * 1.5);
      }
    };

    state.pollTimer = setTimeout(pollOnce, 500);
  }

  /* -------------------- Gauge SVG Renderer -------------------- */
  function renderGauge(container, prob, threshold, available, accentColor) {
    const cx = 98;
    const cy = 96;
    const r = 74;
    const startX = cx - r;
    const startY = cy;
    const endX = cx + r;
    const endY = cy;
    const arcLen = Math.PI * r;

    const threshAngle = Math.PI * (1 - threshold);
    const tx1 = cx + (r - 10) * Math.cos(threshAngle);
    const ty1 = cy - (r - 10) * Math.sin(threshAngle);
    const tx2 = cx + (r + 10) * Math.cos(threshAngle);
    const ty2 = cy - (r + 10) * Math.sin(threshAngle);

    if (!available || typeof prob !== "number" || !Number.isFinite(prob)) {
      container.innerHTML = `
        <svg viewBox="0 0 196 122" role="img" aria-label="Modality unavailable">
          <path d="M ${startX} ${startY} A ${r} ${r} 0 0 1 ${endX} ${endY}"
                fill="none" stroke="#1e2736" stroke-width="14" stroke-linecap="round" />
          <line x1="${tx1.toFixed(1)}" y1="${ty1.toFixed(1)}" x2="${tx2.toFixed(1)}" y2="${ty2.toFixed(1)}"
                stroke="#475569" stroke-width="2" stroke-dasharray="3 2" />
          <text x="${cx}" y="${cy - 18}" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="22" font-weight="700">N/A</text>
          <text x="${cx}" y="${cy + 4}" text-anchor="middle" fill="#475569" font-family="Inter, sans-serif" font-size="11">Unavailable</text>
          <text x="${startX}" y="${cy + 18}" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="10">0%</text>
          <text x="${endX}" y="${cy + 18}" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="10">100%</text>
        </svg>`;
      return;
    }

    const clamped = Math.max(0, Math.min(1, prob));
    const offset = arcLen * (1 - clamped);
    const isFlagged = clamped >= threshold;
    const strokeColor = isFlagged ? "#ef4444" : accentColor;
    const labelColor = isFlagged ? "#f87171" : "#eef2f8";

    container.innerHTML = `
      <svg viewBox="0 0 196 122" role="img" aria-label="Fake probability ${(clamped * 100).toFixed(1)} percent">
        <path d="M ${startX} ${startY} A ${r} ${r} 0 0 1 ${endX} ${endY}"
              fill="none" stroke="#1e2736" stroke-width="14" stroke-linecap="round" />
        <path d="M ${startX} ${startY} A ${r} ${r} 0 0 1 ${endX} ${endY}"
              fill="none" stroke="${strokeColor}" stroke-width="14" stroke-linecap="round"
              stroke-dasharray="${arcLen.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"
              style="transition: stroke-dashoffset 0.6s cubic-bezier(0.22, 1, 0.36, 1);" />
        <line x1="${tx1.toFixed(1)}" y1="${ty1.toFixed(1)}" x2="${tx2.toFixed(1)}" y2="${ty2.toFixed(1)}"
              stroke="#f59e0b" stroke-width="2.2" />
        <text x="${cx}" y="${cy - 20}" text-anchor="middle" fill="${labelColor}" font-family="JetBrains Mono, monospace" font-size="24" font-weight="700">${(clamped * 100).toFixed(1)}%</text>
        <text x="${cx}" y="${cy + 1}" text-anchor="middle" fill="${isFlagged ? "#fca5a5" : "#94a3b8"}" font-family="Inter, sans-serif" font-size="11" font-weight="500">${isFlagged ? "Above threshold" : "Below threshold"}</text>
        <text x="${startX}" y="${cy + 18}" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="10">0%</text>
        <text x="${cx}" y="${cy - r - 12}" text-anchor="middle" fill="#f59e0b" font-family="JetBrains Mono, monospace" font-size="9.5">${Math.round(threshold * 100)}%</text>
        <text x="${endX}" y="${cy + 18}" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="10">100%</text>
      </svg>`;
  }

  /* -------------------- Timeline Charts -------------------- */
  function makeThresholdPlugin(threshold) {
    return {
      id: "aegisThresholdLine",
      afterDatasetsDraw(chart) {
        const { ctx, chartArea, scales } = chart;
        if (!chartArea || !scales.y) return;
        const y = scales.y.getPixelForValue(threshold);
        ctx.save();
        ctx.beginPath();
        ctx.setLineDash([6, 5]);
        ctx.strokeStyle = "rgba(245, 158, 11, 0.9)";
        ctx.lineWidth = 1.6;
        ctx.moveTo(chartArea.left, y);
        ctx.lineTo(chartArea.right, y);
        ctx.stroke();

        ctx.fillStyle = "rgba(245, 158, 11, 0.95)";
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        ctx.fillText(`τ = ${threshold.toFixed(2)}`, chartArea.right - 4, y - 4);
        ctx.restore();
      },
    };
  }

  function destroyCharts() {
    if (state.visionChart) {
      state.visionChart.destroy();
      state.visionChart = null;
    }
    if (state.audioChart) {
      state.audioChart.destroy();
      state.audioChart = null;
    }
  }

  function renderSvgVisualFallback(el, vItems, sItems, threshold) {
    const w = 500;
    const h = 210;
    const pad = { l: 38, r: 16, t: 16, b: 28 };
    const iw = w - pad.l - pad.r;
    const ih = h - pad.t - pad.b;
    const allT = [...vItems.map((d) => d.time_sec), ...sItems.map((d) => d.t)];
    const maxT = Math.max(1, ...allT);
    const xOf = (t) => pad.l + (allT.length <= 1 ? iw / 2 : (t / maxT) * iw);
    const yOf = (p) => pad.t + (1 - Math.max(0, Math.min(1, p))) * ih;
    const ty = yOf(threshold).toFixed(1);

    const drawSeries = (arr, xKey, yKey, color, dashed) => {
      if (!arr.length) return "";
      const pts = arr.map((d) => `${xOf(d[xKey]).toFixed(1)},${yOf(d[yKey]).toFixed(1)}`).join(" ");
      const dashAttr = dashed ? `stroke-dasharray="5 3"` : "";
      const line = arr.length > 1 ? `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" ${dashAttr}/>` : "";
      const circles = arr
        .map((d) => {
          const flagged = d[yKey] >= threshold;
          return `<circle cx="${xOf(d[xKey]).toFixed(1)}" cy="${yOf(d[yKey]).toFixed(1)}" r="3.5" fill="${flagged ? "#ef4444" : color}"><title>${d[xKey]}s: ${(d[yKey] * 100).toFixed(1)}%</title></circle>`;
        })
        .join("");
      return line + circles;
    };

    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:100%;">
      <line x1="${pad.l}" y1="${ty}" x2="${w - pad.r}" y2="${ty}" stroke="#f59e0b" stroke-dasharray="5 4" stroke-width="1.5"/>
      <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${h - pad.b}" stroke="#1e2736"/>
      <line x1="${pad.l}" y1="${h - pad.b}" x2="${w - pad.r}" y2="${h - pad.b}" stroke="#1e2736"/>
      ${drawSeries(vItems, "time_sec", "fake_prob", "#38bdf8", false)}
      ${drawSeries(sItems, "t", "prob", "#2dd4bf", true)}
      <text x="${pad.l - 6}" y="${pad.t + 6}" text-anchor="end" fill="#64748b" font-size="10">1.0</text>
      <text x="${pad.l - 6}" y="${Number(ty) + 3}" text-anchor="end" fill="#f59e0b" font-size="10">0.5</text>
      <text x="${pad.l - 6}" y="${h - pad.b}" text-anchor="end" fill="#64748b" font-size="10">0.0</text>
    </svg>`;
  }

  function renderSvgBarFallback(el, items, threshold, color) {
    const w = 500;
    const h = 210;
    const pad = { l: 38, r: 16, t: 16, b: 28 };
    const iw = w - pad.l - pad.r;
    const ih = h - pad.t - pad.b;
    const bw = Math.max(4, iw / items.length - 4);
    const yOf = (p) => pad.t + (1 - Math.max(0, Math.min(1, p))) * ih;
    const ty = yOf(threshold).toFixed(1);
    const bars = items
      .map((d, idx) => {
        const x = pad.l + idx * (iw / items.length) + 2;
        const y = yOf(d.fake_prob);
        const bh = Math.max(2, h - pad.b - y);
        const flagged = d.fake_prob >= threshold;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${flagged ? "#ef4444" : color}"><title>${d.start_sec}–${d.end_sec}s: ${(d.fake_prob * 100).toFixed(1)}%</title></rect>`;
      })
      .join("");
    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:100%;">
      <line x1="${pad.l}" y1="${ty}" x2="${w - pad.r}" y2="${ty}" stroke="#f59e0b" stroke-dasharray="5 4" stroke-width="1.5"/>
      <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${h - pad.b}" stroke="#1e2736"/>
      <line x1="${pad.l}" y1="${h - pad.b}" x2="${w - pad.r}" y2="${h - pad.b}" stroke="#1e2736"/>
      ${bars}
      <text x="${pad.l - 6}" y="${pad.t + 6}" text-anchor="end" fill="#64748b" font-size="10">1.0</text>
      <text x="${pad.l - 6}" y="${Number(ty) + 3}" text-anchor="end" fill="#f59e0b" font-size="10">0.5</text>
      <text x="${pad.l - 6}" y="${h - pad.b}" text-anchor="end" fill="#64748b" font-size="10">0.0</text>
    </svg>`;
  }

  function renderTimelines(report) {
    destroyCharts();
    const threshold = typeof report.fusion?.threshold === "number" ? report.fusion.threshold : 0.5;
    const vTimeline = Array.isArray(report.vision?.timeline) ? report.vision.timeline : [];
    const sTimeline = Array.isArray(report.fusion?.scene_timeline)
      ? report.fusion.scene_timeline
      : Array.isArray(report.scene?.scene_timeline)
        ? report.scene.scene_timeline
        : [];
    const aTimeline = Array.isArray(report.audio?.timeline) ? report.audio.timeline : [];
    const hasChartJs = typeof window.Chart === "function";
    const thresholdPlugin = makeThresholdPlugin(threshold);

    // Visual + Full-Frame AI Chart (linear X-axis in seconds so both series align cleanly)
    if (!vTimeline.length && !sTimeline.length) {
      els.visionChart.hidden = true;
      els.visionChartFallback.hidden = true;
      els.visionChartEmpty.hidden = false;
    } else if (!hasChartJs) {
      els.visionChart.hidden = true;
      els.visionChartEmpty.hidden = true;
      els.visionChartFallback.hidden = false;
      renderSvgVisualFallback(els.visionChartFallback, vTimeline, sTimeline, threshold);
    } else {
      els.visionChartEmpty.hidden = true;
      els.visionChartFallback.hidden = true;
      els.visionChart.hidden = false;

      const datasets = [];
      if (vTimeline.length) {
        const vColors = vTimeline.map((p) => (p.fake_prob >= threshold ? "#ef4444" : "#38bdf8"));
        datasets.push({
          label: "Face Deepfake",
          data: vTimeline.map((p) => ({ x: p.time_sec, y: p.fake_prob })),
          borderColor: "#38bdf8",
          borderWidth: 2,
          backgroundColor: (ctx) => {
            const { chartArea, ctx: c } = ctx.chart;
            if (!chartArea) return "rgba(56, 189, 248, 0.14)";
            const grad = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            grad.addColorStop(0, "rgba(56, 189, 248, 0.24)");
            grad.addColorStop(1, "rgba(56, 189, 248, 0.01)");
            return grad;
          },
          fill: true,
          tension: 0.24,
          pointBackgroundColor: vColors,
          pointBorderColor: vColors,
          pointRadius: vTimeline.length > 60 ? 2 : 3.5,
          pointHoverRadius: 6,
        });
      }
      if (sTimeline.length) {
        const sColors = sTimeline.map((p) => (p.prob >= threshold ? "#ef4444" : "#2dd4bf"));
        datasets.push({
          label: "Full-Frame AI",
          data: sTimeline.map((p) => ({ x: p.t, y: p.prob })),
          borderColor: "#2dd4bf",
          borderWidth: 2,
          borderDash: [5, 3],
          backgroundColor: "rgba(45, 212, 191, 0.08)",
          fill: !vTimeline.length,
          tension: 0.2,
          pointStyle: "rectRot",
          pointBackgroundColor: sColors,
          pointBorderColor: sColors,
          pointRadius: 4.5,
          pointHoverRadius: 7,
        });
      }

      const maxTime = Math.max(
        1,
        ...vTimeline.map((p) => p.time_sec),
        ...sTimeline.map((p) => p.t)
      );

      state.visionChart = new window.Chart(els.visionChart.getContext("2d"), {
        type: "line",
        data: { datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: "nearest", intersect: false },
          onClick: (_evt, elements) => {
            if (!elements.length) return;
            const el = elements[0];
            const raw = datasets[el.datasetIndex]?.data[el.index];
            if (raw && Number.isFinite(raw.x)) seekPreview(raw.x);
          },
          scales: {
            y: {
              min: 0,
              max: 1,
              ticks: {
                stepSize: 0.25,
                color: "#64748b",
                font: { family: "JetBrains Mono, monospace", size: 10 },
                callback: (v) => Number(v).toFixed(2),
              },
              grid: { color: "rgba(30, 39, 54, 0.9)" },
              border: { color: "#1e2736" },
            },
            x: {
              type: "linear",
              min: 0,
              max: maxTime,
              ticks: {
                color: "#64748b",
                maxTicksLimit: 8,
                font: { family: "JetBrains Mono, monospace", size: 10 },
                callback: (v) => `${Number(v).toFixed(v < 10 ? 1 : 0)}s`,
              },
              grid: { display: false },
              border: { color: "#1e2736" },
            },
          },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: "#0c111a",
              borderColor: "#2d3a4f",
              borderWidth: 1,
              titleColor: "#e2e8f0",
              bodyColor: "#cbd5e1",
              titleFont: { family: "JetBrains Mono, monospace", size: 11 },
              bodyFont: { family: "JetBrains Mono, monospace", size: 11 },
              padding: 10,
              callbacks: {
                title: (items) => `t = ${Number(items[0].parsed.x).toFixed(2)}s`,
                label: (item) => {
                  const val = Number(item.parsed.y);
                  return `${item.dataset.label}: ${val.toFixed(4)} (${(val * 100).toFixed(1)}%) — ${val >= threshold ? "FLAGGED" : "OK"}`;
                },
              },
            },
          },
        },
        plugins: [thresholdPlugin],
      });
    }

    // Audio Chart
    if (!aTimeline.length) {
      els.audioChart.hidden = true;
      els.audioChartFallback.hidden = true;
      els.audioChartEmpty.hidden = false;
    } else if (!hasChartJs) {
      els.audioChart.hidden = true;
      els.audioChartEmpty.hidden = true;
      els.audioChartFallback.hidden = false;
      renderSvgBarFallback(els.audioChartFallback, aTimeline, threshold, "#a78bfa");
    } else {
      els.audioChartEmpty.hidden = true;
      els.audioChartFallback.hidden = true;
      els.audioChart.hidden = false;
      const barColors = aTimeline.map((w) =>
        w.fake_prob >= threshold ? "rgba(239, 68, 68, 0.78)" : "rgba(167, 139, 250, 0.72)"
      );
      const barBorders = aTimeline.map((w) => (w.fake_prob >= threshold ? "#ef4444" : "#a78bfa"));
      state.audioChart = new window.Chart(els.audioChart.getContext("2d"), {
        type: "bar",
        data: {
          labels: aTimeline.map((w) => `${w.start_sec}–${w.end_sec}s`),
          datasets: [
            {
              label: "Audio fake_prob",
              data: aTimeline.map((w) => w.fake_prob),
              backgroundColor: barColors,
              borderColor: barBorders,
              borderWidth: 1,
              borderRadius: 5,
              maxBarThickness: 42,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          onClick: (_evt, elements) => {
            if (elements.length) {
              const span = aTimeline[elements[0].index];
              if (span) seekPreview(span.start_sec);
            }
          },
          scales: {
            y: {
              min: 0,
              max: 1,
              ticks: {
                stepSize: 0.25,
                color: "#64748b",
                font: { family: "JetBrains Mono, monospace", size: 10 },
                callback: (v) => Number(v).toFixed(2),
              },
              grid: { color: "rgba(30, 39, 54, 0.9)" },
              border: { color: "#1e2736" },
            },
            x: {
              ticks: {
                color: "#64748b",
                maxTicksLimit: 7,
                font: { family: "JetBrains Mono, monospace", size: 10 },
              },
              grid: { display: false },
              border: { color: "#1e2736" },
            },
          },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: "#0c111a",
              borderColor: "#2d3a4f",
              borderWidth: 1,
              titleColor: "#e2e8f0",
              bodyColor: "#cbd5e1",
              titleFont: { family: "JetBrains Mono, monospace", size: 11 },
              bodyFont: { family: "JetBrains Mono, monospace", size: 11 },
              padding: 10,
              callbacks: {
                title: (items) => {
                  const s = aTimeline[items[0].dataIndex];
                  return `Window ${s.start_sec.toFixed(2)}s – ${s.end_sec.toFixed(2)}s`;
                },
                label: (item) => {
                  const val = Number(item.raw);
                  return `fake_prob: ${val.toFixed(4)} (${(val * 100).toFixed(1)}%) — ${val >= threshold ? "FLAGGED" : "OK"}`;
                },
              },
            },
          },
        },
        plugins: [thresholdPlugin],
      });
    }
  }

  /* -------------------- Render Results -------------------- */
  function renderFlagChips(wrap, container, items, isSpan) {
    container.innerHTML = "";
    if (!Array.isArray(items) || !items.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const cap = 24;
    items.slice(0, cap).forEach((entry) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ts-chip";
      if (isSpan && Array.isArray(entry)) {
        btn.textContent = `${entry[0]}–${entry[1]}s`;
        btn.addEventListener("click", () => seekPreview(Number(entry[0])));
      } else {
        btn.textContent = `${entry}s`;
        btn.addEventListener("click", () => seekPreview(Number(entry)));
      }
      container.appendChild(btn);
    });
    if (items.length > cap) {
      const more = document.createElement("span");
      more.className = "mono-pill";
      more.textContent = `+${items.length - cap} more`;
      container.appendChild(more);
    }
  }

  function renderResults(statusRes, verification, verifyErrMsg) {
    const report = statusRes.report || {};
    const fusion = report.fusion || {};
    const vision = report.vision || { available: false, faces_detected: 0, mean_prob: null, timeline: [] };
    const scene = report.scene || {
      available: typeof fusion.scene_fake_prob === "number",
      scene_fake_prob: fusion.scene_fake_prob ?? null,
      frames_analyzed: Array.isArray(fusion.scene_timeline) ? fusion.scene_timeline.length : 0,
      flagged_scene_timestamps_sec: fusion.flagged_scene_timestamps_sec || [],
      scene_timeline: fusion.scene_timeline || [],
    };
    const audio = report.audio || { available: false, windows: 0, mean_prob: null, timeline: [] };
    const sig = statusRes.pqc_signature || null;
    const threshold = typeof fusion.threshold === "number" ? fusion.threshold : 0.5;
    const verdict = fusion.verdict || "UNANALYZABLE";
    const meta = VERDICT_META[verdict] || VERDICT_META.UNANALYZABLE;

    // Verdict banner
    els.verdictBanner.dataset.verdict = verdict;
    els.verdictIcon.innerHTML = meta.icon;
    els.verdictTitle.textContent = verdict;
    els.verdictTag.textContent = meta.tag;
    els.verdictSummary.textContent = meta.summary;
    els.statThreshold.textContent = threshold.toFixed(2);
    els.statProcTime.textContent = formatSec(report.processing_time_sec);
    els.statFilename.textContent = report.filename || "—";
    els.statFilename.title = report.filename || "";

    // Face Deepfake card
    const vAvail = Boolean(vision.available && typeof vision.mean_prob === "number");
    const vFlagged = vAvail && vision.mean_prob >= threshold;
    els.visionStatusBadge.textContent = !vAvail ? "Unavailable" : vFlagged ? "Flagged" : "Clean";
    els.visionStatusBadge.className = `status-badge ${!vAvail ? "is-na" : vFlagged ? "is-flagged" : "is-clean"}`;
    renderGauge(els.visionGauge, vision.mean_prob, threshold, vAvail, "#38bdf8");
    els.visionMean.textContent = vAvail ? formatProb(vision.mean_prob) : "N/A (no faces)";
    els.visionMax.textContent = typeof vision.max_prob === "number" ? formatProb(vision.max_prob) : "N/A";
    els.visionCount.textContent = String(vision.faces_detected ?? 0);
    const vFlags = Array.isArray(fusion.flagged_visual_timestamps_sec) ? fusion.flagged_visual_timestamps_sec : [];
    els.visionFlagCount.textContent = vAvail ? String(vFlags.length) : "N/A";
    renderFlagChips(els.visionFlagWrap, els.visionFlagChips, vFlags, false);

    // Full-Frame AI (ConvNeXt-Tiny) card
    const sProb = typeof fusion.scene_fake_prob === "number" ? fusion.scene_fake_prob : scene.scene_fake_prob;
    const sAvail = typeof sProb === "number" && Number.isFinite(sProb);
    const sFlagged = sAvail && sProb >= threshold;
    const sFrames = Number(scene.frames_analyzed ?? (Array.isArray(fusion.scene_timeline) ? fusion.scene_timeline.length : 0));
    els.sceneStatusBadge.textContent = !sAvail ? "Unavailable" : sFlagged ? "Flagged" : "Clean";
    els.sceneStatusBadge.className = `status-badge ${!sAvail ? "is-na" : sFlagged ? "is-flagged" : "is-clean"}`;
    renderGauge(els.sceneGauge, sProb, threshold, sAvail, "#2dd4bf");
    els.sceneScoreLabel.textContent = sFrames === 1 ? "Image AI Prob" : "Top-30% AI Prob";
    els.sceneScore.textContent = sAvail ? formatProb(sProb) : "N/A (no frames)";
    els.sceneMax.textContent = typeof scene.max_prob === "number" ? formatProb(scene.max_prob) : (sAvail ? formatProb(sProb) : "N/A");
    els.sceneCount.textContent = String(sFrames);
    const sFlags = Array.isArray(fusion.flagged_scene_timestamps_sec)
      ? fusion.flagged_scene_timestamps_sec
      : Array.isArray(scene.flagged_scene_timestamps_sec)
        ? scene.flagged_scene_timestamps_sec
        : [];
    els.sceneFlagCount.textContent = sAvail ? String(sFlags.length) : "N/A";
    renderFlagChips(els.sceneFlagWrap, els.sceneFlagChips, sFlags, false);

    // Audio Spoof card
    const aAvail = Boolean(audio.available && typeof audio.mean_prob === "number");
    const aFlagged = aAvail && audio.mean_prob >= threshold;
    els.audioStatusBadge.textContent = !aAvail ? "Unavailable" : aFlagged ? "Flagged" : "Clean";
    els.audioStatusBadge.className = `status-badge ${!aAvail ? "is-na" : aFlagged ? "is-flagged" : "is-clean"}`;
    renderGauge(els.audioGauge, audio.mean_prob, threshold, aAvail, "#a78bfa");
    els.audioMean.textContent = aAvail ? formatProb(audio.mean_prob) : "N/A (no audio)";
    els.audioMax.textContent = typeof audio.max_prob === "number" ? formatProb(audio.max_prob) : "N/A";
    els.audioCount.textContent = String(audio.windows ?? 0);
    const aFlags = Array.isArray(fusion.flagged_audio_spans_sec) ? fusion.flagged_audio_spans_sec : [];
    els.audioFlagCount.textContent = aAvail ? String(aFlags.length) : "N/A";
    renderFlagChips(els.audioFlagWrap, els.audioFlagChips, aFlags, true);

    // Timelines
    renderTimelines(report);

    // Chain of custody card
    const reportId = report.report_id || statusRes.job_id || "—";
    state.lastReportId = reportId !== "—" ? reportId : null;
    els.custodyAlgorithm.textContent = sig?.algorithm || verification?.algorithm || "ML-DSA-65 (NIST FIPS 204)";
    els.custodyReportId.textContent = reportId;
    els.custodyReportId.title = reportId;
    els.custodySigBytes.textContent = formatExactBytes(sig?.signature_bytes ?? verification?.signature_bytes);
    els.custodyPubBytes.textContent = formatExactBytes(sig?.public_key_bytes ?? verification?.public_key_bytes);
    els.custodyDbTag.textContent = isStandalone() ? "SQLite (WAL)" : "PostgreSQL";
    els.custodyCreatedAt.textContent = formatTimestamp(verification?.created_at);
    els.custodySha256.textContent = report.media_sha256 || verification?.media_sha256 || "—";

    if (verification && verification.signature_valid === true) {
      els.custodyVerifyBadge.textContent = "ML-DSA-65 Verified";
      els.custodyVerifyBadge.className = "verify-pill";
    } else if (verification && verification.signature_valid === false) {
      els.custodyVerifyBadge.textContent = "Signature Invalid";
      els.custodyVerifyBadge.className = "verify-pill is-invalid";
    } else {
      els.custodyVerifyBadge.textContent = verifyErrMsg ? "Verify Unavailable" : "Signed";
      els.custodyVerifyBadge.className = "verify-pill is-warn";
    }

    if (sig && (sig.signature_hex || sig.public_key_hex)) {
      els.sigHexDetails.hidden = false;
      els.custodySigHex.textContent = sig.signature_hex || "—";
      els.custodyPubHex.textContent = sig.public_key_hex || "—";
    } else {
      els.sigHexDetails.hidden = true;
    }

    state.lastBundle = {
      report,
      pqc_signature: sig,
      verification,
    };
    els.rawJsonPre.innerHTML = highlightJson(state.lastBundle);

    els.resultsSection.hidden = false;
    els.resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function downloadJsonReport() {
    if (!state.lastBundle) return;
    const idShort = (state.lastReportId || "report").slice(0, 8);
    const blob = new Blob([JSON.stringify(state.lastBundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `aegis-report-${idShort}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* -------------------- Verify Report Tab -------------------- */
  async function runVerification(reportIdInput) {
    const id = (reportIdInput || els.verifyInput.value || "").trim();
    if (!id) {
      els.verifyError.textContent = "Enter a report UUID to verify.";
      els.verifyError.hidden = false;
      els.verifyResult.hidden = true;
      return;
    }
    els.verifyInput.value = id;
    els.verifyError.hidden = true;
    els.verifyResult.hidden = true;
    els.verifySubmitBtn.disabled = true;

    try {
      const res = await fetch(`/v1/verify/${encodeURIComponent(id)}`, { cache: "no-store" });
      let data = null;
      try { data = await res.json(); } catch {}
      if (!res.ok) {
        const msg = (data && data.detail) || `Verification failed (HTTP ${res.status}).`;
        throw new Error(msg);
      }

      const valid = Boolean(data.signature_valid);
      const dbLabel = isStandalone() ? "SQLite" : "PostgreSQL";
      els.verifyStatusBanner.classList.toggle("is-invalid", !valid);
      els.verifyStatusIcon.innerHTML = valid
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5 4.5 5.6v5.8c0 4.9 3.2 9.1 7.5 10.6 4.3-1.5 7.5-5.7 7.5-10.6V5.6L12 2.5Z"/><path d="m9 12 2 2 4-4.2"/></svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5 4.5 5.6v5.8c0 4.9 3.2 9.1 7.5 10.6 4.3-1.5 7.5-5.7 7.5-10.6V5.6L12 2.5Z"/><path d="m9.5 9.5 5 5m0-5-5 5"/></svg>`;
      els.verifyStatusTitle.textContent = valid ? "Signature Valid — Integrity Confirmed" : "Signature Invalid — Tampering Detected";
      els.verifyStatusDesc.textContent = valid
        ? `Canonical ${dbLabel} payload matches its stored NIST FIPS 204 ML-DSA-65 signature.`
        : "The stored payload does not match the recorded ML-DSA-65 signature.";
      els.verifyVerdictBadge.textContent = data.verdict || "UNKNOWN";
      els.verifyVerdictBadge.dataset.verdict = data.verdict || "UNANALYZABLE";

      els.vrReportId.textContent = data.report_id || id;
      els.vrAlgorithm.textContent = data.algorithm || "—";
      els.vrSigBytes.textContent = formatExactBytes(data.signature_bytes);
      els.vrPubBytes.textContent = formatExactBytes(data.public_key_bytes);
      els.vrCreatedAt.textContent = formatTimestamp(data.created_at);
      els.vrSha256.textContent = data.media_sha256 || "—";
      els.verifyRawJson.innerHTML = highlightJson(data);
      els.verifyResult.hidden = false;
    } catch (err) {
      els.verifyError.textContent = err.message || String(err);
      els.verifyError.hidden = false;
    } finally {
      els.verifySubmitBtn.disabled = false;
    }
  }

  /* -------------------- Event Wiring -------------------- */
  function bindEvents() {
    els.tabBtnAnalyze.addEventListener("click", () => switchTab("analyze"));
    els.tabBtnVerify.addEventListener("click", () => switchTab("verify"));

    els.dropZone.addEventListener("click", (ev) => {
      if (ev.target.closest("#clearFileBtn")) return;
      if (!state.isBusy) els.fileInput.click();
    });
    els.dropZone.addEventListener("keydown", (ev) => {
      if ((ev.key === "Enter" || ev.key === " ") && !state.isBusy) {
        ev.preventDefault();
        els.fileInput.click();
      }
    });
    els.fileInput.addEventListener("change", () => {
      const f = els.fileInput.files && els.fileInput.files[0];
      if (f) selectFile(f);
    });

    ["dragenter", "dragover"].forEach((evt) => {
      els.dropZone.addEventListener(evt, (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!state.isBusy) els.dropZone.classList.add("is-dragover");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      els.dropZone.addEventListener(evt, (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        els.dropZone.classList.remove("is-dragover");
      });
    });
    els.dropZone.addEventListener("drop", (ev) => {
      const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
      if (f) selectFile(f);
    });

    els.clearFileBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      resetFileSelection();
    });

    els.analyzeBtn.addEventListener("click", runAnalysis);
    els.newAnalysisBtn.addEventListener("click", () => {
      stopTimers();
      state.isBusy = false;
      els.resultsSection.hidden = true;
      els.progressCard.hidden = true;
      els.clearFileBtn.disabled = false;
      resetFileSelection();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    els.downloadJsonBtn.addEventListener("click", downloadJsonReport);
    els.reverifyBtn.addEventListener("click", () => {
      switchTab("verify");
      if (state.lastReportId) runVerification(state.lastReportId);
    });

    els.copyRawJsonBtn.addEventListener("click", () => {
      if (!state.lastBundle) return;
      copyText(JSON.stringify(state.lastBundle, null, 2), els.copyRawJsonBtn);
    });

    document.querySelectorAll("[data-copy-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = $(btn.dataset.copyTarget);
        if (target) copyText(target.textContent.trim(), btn);
      });
    });

    els.verifyForm.addEventListener("submit", (ev) => {
      ev.preventDefault();
      runVerification();
    });

    window.addEventListener("beforeunload", () => {
      stopTimers();
      stopHealthPoll();
      revokePreviewUrl();
      destroyCharts();
    });
  }

  /* -------------------- Init -------------------- */
  bindEvents();
  checkHealth();
  loadLimits();

  const params = new URLSearchParams(window.location.search);
  const verifyParam = params.get("verify");
  if (verifyParam) {
    switchTab("verify");
    runVerification(verifyParam);
  }
})();
