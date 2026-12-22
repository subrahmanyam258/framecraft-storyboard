/* ==========================================================================
   FrameCraft — AI Movie Scene Storyboard Studio (app.js)
   Features:
     - Selectable frames + batch & single AI image generation via gemini-api CLI
     - Character Cast with visual descriptions & reference images (-i)
     - Vague scene input expansion via gemini-api generate
     - Live editable "Prompt Sent to Gemini" review box under every frame
     - Interactive frame sketcher / annotator + Animatic player
     - Frame-by-frame (1/page) & Sheet PDF export
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'framecraft_storyboard_v2';
  const API_KEY_STORAGE = 'framecraft_gemini_api_key';
  const MODEL_STORAGE = 'framecraft_gemini_image_model';
  const TEXT_MODEL_STORAGE = 'framecraft_gemini_text_model';

  const EXPLAIN_LANG_LABELS = {
    english: 'English',
    tinglish: 'Tinglish',
    telugu: 'తెలుగు (Telugu)'
  };

  const SHOT_SIZES = ['EWS', 'WS', 'MLS', 'MS', 'MCU', 'CU', 'ECU', 'OTS', 'POV', 'INSERT'];
  const ANGLES = ['Eye Level', 'Low Angle', 'High Angle', 'Dutch Tilt', "Bird's Eye", "Worm's Eye"];
  const MOVEMENTS = ['Static', 'Pan', 'Tilt', 'Dolly In', 'Dolly Out', 'Tracking', 'Steadicam', 'Crane', 'Handheld', 'Whip Pan'];
  const LENSES = ['18mm', '24mm', '35mm', '50mm', '85mm', '135mm', 'Anamorphic'];

  const SHOT_SIZE_FULL = {
    EWS: 'Extreme Wide Shot',
    WS: 'Wide Shot',
    MLS: 'Medium Long Shot',
    MS: 'Medium Shot',
    MCU: 'Medium Close-Up',
    CU: 'Close-Up',
    ECU: 'Extreme Close-Up',
    OTS: 'Over-the-Shoulder Shot',
    POV: 'Point-of-View Shot',
    INSERT: 'Insert Close-Up Detail Shot'
  };

  const ASPECT_LABELS = {
    '2.39': '2.39:1 Scope',
    '1.85': '1.85:1 Flat',
    '1.7778': '16:9 Widescreen',
    '1.3333': '4:3 Academy',
    '0.5625': '9:16 Vertical'
  };

  // =========================================================================
  // Application State
  // =========================================================================
  let state = {
    projectTitle: 'MIDNIGHT RAIN',
    sceneSlug: 'INT. NEON DINER - NIGHT',
    sceneNumber: '14',
    director: 'A. Kurosawa',
    visualStyle: 'Cinematic 35mm movie film still, dramatic lighting, shallow depth of field, rich film grain',
    environmentBible: '',
    visualContinuity: true,
    explainLanguage: 'english',
    aspectRatio: '1.7778',
    gridCols: 3,
    characters: [],
    selectionOrder: [],
    shots: []
  };

  let cliStatus = { cliAvailable: false, authenticated: false, authSource: 'none' };
  let dragSourceId = null;
  let editingCharId = null;
  let editingCharTempImg = '';
  let isBatchGenerating = false;

  // Sketcher State
  let sketchShotId = null;
  let sketchTool = 'pen';
  let sketchColor = '#14161a';
  let sketchSize = 4;
  let sketchPaper = '#f6f3eb';
  let isDrawing = false;
  let startX = 0;
  let startY = 0;
  let undoStack = [];
  let redoStack = [];
  const MAX_HISTORY = 30;

  // Animatic State
  let animPlaying = false;
  let animIndex = 0;
  let animElapsedInShot = 0;
  let animRafId = null;
  let animLastTs = 0;

  // =========================================================================
  // DOM References
  // =========================================================================
  const el = {
    projectTitle: document.getElementById('projectTitle'),
    sceneSlug: document.getElementById('sceneSlug'),
    sceneNumber: document.getElementById('sceneNumber'),
    directorName: document.getElementById('directorName'),
    visualStyleSelect: document.getElementById('visualStyleSelect'),
    environmentBibleInput: document.getElementById('environmentBibleInput'),
    chkVisualContinuity: document.getElementById('chkVisualContinuity'),
    explainLangSelect: document.getElementById('explainLangSelect'),
    aspectRatioSelect: document.getElementById('aspectRatioSelect'),
    shotCountBadge: document.getElementById('shotCountBadge'),
    totalDurationBadge: document.getElementById('totalDurationBadge'),
    storyboardGrid: document.getElementById('storyboardGrid'),
    pdfExportRoot: document.getElementById('pdfExportRoot'),
    segBtns: document.querySelectorAll('.seg-btn'),

    // Cast & Selection Bar
    castCountBadge: document.getElementById('castCountBadge'),
    characterList: document.getElementById('characterList'),
    btnAddCharacter: document.getElementById('btnAddCharacter'),
    btnSelectAll: document.getElementById('btnSelectAll'),
    btnDeselectAll: document.getElementById('btnDeselectAll'),
    selectionCountText: document.getElementById('selectionCountText'),
    batchProgressText: document.getElementById('batchProgressText'),
    btnCopySelectedPrompts: document.getElementById('btnCopySelectedPrompts'),
    btnExplainSelected: document.getElementById('btnExplainSelected'),
    btnGenerateSelected: document.getElementById('btnGenerateSelected'),
    btnGenerateSelectedLabel: document.getElementById('btnGenerateSelectedLabel'),

    // Topbar Buttons
    btnAddShotTop: document.getElementById('btnAddShotTop'),
    btnAddShotBottom: document.getElementById('btnAddShotBottom'),
    btnExpandScene: document.getElementById('btnExpandScene'),
    btnPlayAnimatic: document.getElementById('btnPlayAnimatic'),
    btnExportPdfModal: document.getElementById('btnExportPdfModal'),
    btnApiSettings: document.getElementById('btnApiSettings'),
    apiStatusDot: document.getElementById('apiStatusDot'),
    btnExportMenu: document.getElementById('btnExportMenu'),
    exportDropdown: document.getElementById('exportDropdown'),
    btnExportJson: document.getElementById('btnExportJson'),
    btnImportJson: document.getElementById('btnImportJson'),
    btnClearBoard: document.getElementById('btnClearBoard'),
    jsonFileInput: document.getElementById('jsonFileInput'),

    // Expand Modal
    expandModal: document.getElementById('expandModal'),
    vagueSceneInput: document.getElementById('vagueSceneInput'),
    expandFrameCount: document.getElementById('expandFrameCount'),
    expandReplaceMode: document.getElementById('expandReplaceMode'),
    expandCastPreview: document.getElementById('expandCastPreview'),
    expandBtnLabel: document.getElementById('expandBtnLabel'),
    btnCloseExpandModal: document.getElementById('btnCloseExpandModal'),
    btnCancelExpand: document.getElementById('btnCancelExpand'),
    btnRunExpandQuick: document.getElementById('btnRunExpandQuick'),
    btnRunExpandGemini: document.getElementById('btnRunExpandGemini'),

    // Character Modal
    characterModal: document.getElementById('characterModal'),
    characterModalTitle: document.getElementById('characterModalTitle'),
    charRefPreview: document.getElementById('charRefPreview'),
    btnUploadCharImg: document.getElementById('btnUploadCharImg'),
    btnGenCharImg: document.getElementById('btnGenCharImg'),
    btnClearCharImg: document.getElementById('btnClearCharImg'),
    charImgInput: document.getElementById('charImgInput'),
    charNameInput: document.getElementById('charNameInput'),
    charDescInput: document.getElementById('charDescInput'),
    btnDeleteChar: document.getElementById('btnDeleteChar'),
    btnCloseCharModal: document.getElementById('btnCloseCharModal'),
    btnCancelChar: document.getElementById('btnCancelChar'),
    btnSaveChar: document.getElementById('btnSaveChar'),

    // API Modal
    apiModal: document.getElementById('apiModal'),
    cliStatusBox: document.getElementById('cliStatusBox'),
    geminiApiKeyInput: document.getElementById('geminiApiKeyInput'),
    geminiImageModelSelect: document.getElementById('geminiImageModelSelect'),
    geminiTextModelSelect: document.getElementById('geminiTextModelSelect'),
    btnCloseApiModal: document.getElementById('btnCloseApiModal'),
    btnCancelApi: document.getElementById('btnCancelApi'),
    btnSaveApi: document.getElementById('btnSaveApi'),

    // PDF Modal
    pdfModal: document.getElementById('pdfModal'),
    pdfScopeSelect: document.getElementById('pdfScopeSelect'),
    pdfLayoutSelect: document.getElementById('pdfLayoutSelect'),
    chkPdfIncludeDetails: document.getElementById('chkPdfIncludeDetails'),
    chkPdfIncludeExplanation: document.getElementById('chkPdfIncludeExplanation'),
    chkPdfIncludeDialogue: document.getElementById('chkPdfIncludeDialogue'),
    chkPdfIncludePrompt: document.getElementById('chkPdfIncludePrompt'),
    btnClosePdfModal: document.getElementById('btnClosePdfModal'),
    btnCancelPdf: document.getElementById('btnCancelPdf'),
    btnConfirmPdfExport: document.getElementById('btnConfirmPdfExport'),

    // Sketch Modal
    sketchModal: document.getElementById('sketchModal'),
    sketchModalTitle: document.getElementById('sketchModalTitle'),
    sketchBaseCanvas: document.getElementById('sketchBaseCanvas'),
    sketchCanvas: document.getElementById('sketchCanvas'),
    sketchPreviewCanvas: document.getElementById('sketchPreviewCanvas'),
    guidesOverlay: document.getElementById('guidesOverlay'),
    brushSize: document.getElementById('brushSize'),
    brushSizeVal: document.getElementById('brushSizeVal'),
    paperToneSelect: document.getElementById('paperToneSelect'),
    sketchImageOpacitySelect: document.getElementById('sketchImageOpacitySelect'),
    btnToggleGuides: document.getElementById('btnToggleGuides'),
    btnUploadFrameImg: document.getElementById('btnUploadFrameImg'),
    frameImgInput: document.getElementById('frameImgInput'),
    btnUndo: document.getElementById('btnUndo'),
    btnRedo: document.getElementById('btnRedo'),
    btnClearCanvas: document.getElementById('btnClearCanvas'),
    btnCancelSketch: document.getElementById('btnCancelSketch'),
    btnSaveSketch: document.getElementById('btnSaveSketch'),

    // Animatic Modal
    animaticModal: document.getElementById('animaticModal'),
    animaticTitle: document.getElementById('animaticTitle'),
    animaticSub: document.getElementById('animaticSub'),
    animaticImage: document.getElementById('animaticImage'),
    animaticShotTag: document.getElementById('animaticShotTag'),
    animaticCameraTag: document.getElementById('animaticCameraTag'),
    animaticTimecode: document.getElementById('animaticTimecode'),
    animaticSubtitleBox: document.getElementById('animaticSubtitleBox'),
    animaticProgressBar: document.getElementById('animaticProgressBar'),
    animaticActionText: document.getElementById('animaticActionText'),
    btnCloseAnimatic: document.getElementById('btnCloseAnimatic'),
    btnAnimPrev: document.getElementById('btnAnimPrev'),
    btnAnimPlayPause: document.getElementById('btnAnimPlayPause'),
    btnAnimNext: document.getElementById('btnAnimNext'),

    // Usage & Cost Counter
    btnUsageStats: document.getElementById('btnUsageStats'),
    usageInputBadge: document.getElementById('usageInputBadge'),
    usageOutputBadge: document.getElementById('usageOutputBadge'),
    usageCostBadge: document.getElementById('usageCostBadge'),
    usageModal: document.getElementById('usageModal'),
    btnCloseUsageModal: document.getElementById('btnCloseUsageModal'),
    btnDoneUsage: document.getElementById('btnDoneUsage'),
    btnResetUsage: document.getElementById('btnResetUsage'),
    usageTotalInput: document.getElementById('usageTotalInput'),
    usageTotalOutput: document.getElementById('usageTotalOutput'),
    usageOutputSub: document.getElementById('usageOutputSub'),
    usageTotalCalls: document.getElementById('usageTotalCalls'),
    usageCallsSub: document.getElementById('usageCallsSub'),
    usageTotalCost: document.getElementById('usageTotalCost'),
    usageTotalTokensSub: document.getElementById('usageTotalTokensSub'),
    usageModelTableBody: document.getElementById('usageModelTableBody'),
    usageHistoryList: document.getElementById('usageHistoryList'),

    toast: document.getElementById('toast')
  };

  const bCtx = el.sketchBaseCanvas.getContext('2d');
  const ctx = el.sketchCanvas.getContext('2d');
  const pCtx = el.sketchPreviewCanvas.getContext('2d');

  // =========================================================================
  // Utilities & Persistence
  // =========================================================================
  function uid(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function formatShotNum(idx) {
    return String(idx + 1).padStart(2, '0');
  }

  function formatDuration(totalSeconds) {
    const secs = Math.max(0, Math.round(totalSeconds));
    return `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
  }

  function formatTimecode(seconds) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    const tenths = Math.floor((seconds % 1) * 10);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function showToast(msg, duration = 2800) {
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add('hidden'), duration);
  }

  function getApiKey() {
    return localStorage.getItem(API_KEY_STORAGE) || '';
  }

  function getImageModel() {
    return localStorage.getItem(MODEL_STORAGE) || 'gemini-nano-banana-3';
  }

  function getTextModel() {
    return localStorage.getItem(TEXT_MODEL_STORAGE) || 'gemini-4-hydrogen';
  }

  function apiHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    const key = getApiKey();
    if (key) headers['X-Gemini-Api-Key'] = key;
    return headers;
  }

  // =========================================================================
  // Cumulative Token & Cost Tracker (persisted across calls & retries)
  // =========================================================================
  const USAGE_STORAGE = 'framecraft_usage_v1';
  const MODEL_PRICING = {
    'gemini-4-hydrogen':           { input: 1.50, output: 7.50,  imageOutput: 7.50 },
    'gemini-4-neon':               { input: 3.00, output: 15.00, imageOutput: 15.00 },
    'gemini-4-carbon':             { input: 4.00, output: 20.00, imageOutput: 20.00 },
    'gemini-3.5-flash-lite':       { input: 0.30, output: 2.50,  imageOutput: 2.50 },
    'gemini-nano-banana-3':        { input: 1.50, output: 7.50,  imageOutput: 30.00 },
    'gemini-nano-banana-2.1':      { input: 1.50, output: 7.50,  imageOutput: 30.00 },
    'gemini-3.1-flash-lite-image': { input: 0.25, output: 1.50,  imageOutput: 30.00 },
    'gemini-3-pro-image':          { input: 2.00, output: 12.00, imageOutput: 120.00 }
  };

  function createEmptyUsageState() {
    return {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalThoughtTokens: 0,
      totalImageOutputTokens: 0,
      totalTokens: 0,
      totalCostUsd: 0,
      totalCalls: 0,
      failedCalls: 0,
      byModel: {},
      history: []
    };
  }

  let usageState = loadUsageState();

  function loadUsageState() {
    try {
      const raw = localStorage.getItem(USAGE_STORAGE);
      if (!raw) return createEmptyUsageState();
      const parsed = JSON.parse(raw);
      return { ...createEmptyUsageState(), ...parsed, byModel: parsed.byModel || {}, history: Array.isArray(parsed.history) ? parsed.history : [] };
    } catch {
      return createEmptyUsageState();
    }
  }

  function saveUsageState() {
    try {
      localStorage.setItem(USAGE_STORAGE, JSON.stringify(usageState));
    } catch {
      // ignore storage quota errors
    }
  }

  function formatCompactTokens(n) {
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
    if (num >= 10_000) return `${(num / 1_000).toFixed(1)}K`;
    if (num >= 1_000) return `${(num / 1_000).toFixed(2)}K`;
    return num.toLocaleString();
  }

  function formatUsd(cost) {
    const val = Math.max(0, Number(cost) || 0);
    if (val >= 1) return `$${val.toFixed(3)}`;
    return `$${val.toFixed(4)}`;
  }

  function computeFallbackCost(model, inputTokens, outputTokens, thoughtTokens, imageOutputTokens) {
    const rates = MODEL_PRICING[model] || { input: 1.50, output: 7.50, imageOutput: 30.00 };
    const textOut = Math.max(0, outputTokens - imageOutputTokens);
    return (
      (inputTokens / 1_000_000) * rates.input +
      (textOut / 1_000_000) * rates.output +
      (imageOutputTokens / 1_000_000) * rates.imageOutput
    );
  }

  function recordUsage(action, fallbackModel, usageObj, ok, errorMsg = '') {
    const model = (usageObj && usageObj.model) || fallbackModel || 'unknown';
    const inputTokens = Math.max(0, Number(usageObj?.inputTokens) || 0);
    const outputTokens = Math.max(0, Number(usageObj?.outputTokens) || 0);
    const thoughtTokens = Math.max(0, Number(usageObj?.thoughtTokens) || 0);
    const imageOutputTokens = Math.max(0, Number(usageObj?.imageOutputTokens) || 0);
    const totalTokens = Math.max(inputTokens + outputTokens, Number(usageObj?.totalTokens) || 0);
    const costUsd = typeof usageObj?.costUsd === 'number'
      ? Math.max(0, usageObj.costUsd)
      : computeFallbackCost(model, inputTokens, outputTokens, thoughtTokens, imageOutputTokens);

    usageState.totalCalls += 1;
    if (!ok) usageState.failedCalls += 1;
    usageState.totalInputTokens += inputTokens;
    usageState.totalOutputTokens += outputTokens;
    usageState.totalThoughtTokens += thoughtTokens;
    usageState.totalImageOutputTokens += imageOutputTokens;
    usageState.totalTokens += totalTokens;
    usageState.totalCostUsd += costUsd;

    if (!usageState.byModel[model]) {
      usageState.byModel[model] = {
        calls: 0,
        failedCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        thoughtTokens: 0,
        imageOutputTokens: 0,
        costUsd: 0
      };
    }
    const m = usageState.byModel[model];
    m.calls += 1;
    if (!ok) m.failedCalls += 1;
    m.inputTokens += inputTokens;
    m.outputTokens += outputTokens;
    m.thoughtTokens += thoughtTokens;
    m.imageOutputTokens += imageOutputTokens;
    m.costUsd += costUsd;

    usageState.history.unshift({
      ts: new Date().toISOString(),
      action,
      model,
      inputTokens,
      outputTokens,
      costUsd,
      ok: Boolean(ok),
      error: ok ? '' : String(errorMsg || '').slice(0, 120)
    });
    if (usageState.history.length > 50) {
      usageState.history = usageState.history.slice(0, 50);
    }

    saveUsageState();
    renderUsageBadge();
    if (el.usageModal && !el.usageModal.classList.contains('hidden')) {
      renderUsageModal();
    }
  }

  function renderUsageBadge() {
    if (!el.usageInputBadge) return;
    el.usageInputBadge.textContent = formatCompactTokens(usageState.totalInputTokens);
    el.usageOutputBadge.textContent = formatCompactTokens(usageState.totalOutputTokens);
    el.usageCostBadge.textContent = formatUsd(usageState.totalCostUsd);
  }

  function renderUsageModal() {
    if (!el.usageModal) return;
    el.usageTotalInput.textContent = usageState.totalInputTokens.toLocaleString();
    el.usageTotalOutput.textContent = usageState.totalOutputTokens.toLocaleString();

    const subParts = [];
    if (usageState.totalThoughtTokens > 0) subParts.push(`${formatCompactTokens(usageState.totalThoughtTokens)} thinking`);
    if (usageState.totalImageOutputTokens > 0) subParts.push(`${formatCompactTokens(usageState.totalImageOutputTokens)} image`);
    el.usageOutputSub.textContent = subParts.length > 0 ? subParts.join(' • ') : 'Text, thinking & image';

    el.usageTotalCalls.textContent = usageState.totalCalls.toLocaleString();
    el.usageCallsSub.textContent = usageState.failedCalls > 0
      ? `${usageState.failedCalls} failed / retried`
      : 'Includes retries';

    el.usageTotalCost.textContent = formatUsd(usageState.totalCostUsd);
    el.usageTotalTokensSub.textContent = `${usageState.totalTokens.toLocaleString()} total tokens`;

    const modelEntries = Object.entries(usageState.byModel).sort((a, b) => b[1].costUsd - a[1].costUsd);
    if (modelEntries.length === 0) {
      el.usageModelTableBody.innerHTML = '<tr><td colspan="5" class="usage-empty">No API calls recorded yet.</td></tr>';
    } else {
      el.usageModelTableBody.innerHTML = modelEntries.map(([model, stats]) => `
        <tr>
          <td>${escapeHtml(model)}</td>
          <td class="num">${stats.calls}${stats.failedCalls ? ` (${stats.failedCalls} err)` : ''}</td>
          <td class="num">${stats.inputTokens.toLocaleString()}</td>
          <td class="num">${stats.outputTokens.toLocaleString()}</td>
          <td class="num cost-cell">${formatUsd(stats.costUsd)}</td>
        </tr>
      `).join('');
    }

    if (usageState.history.length === 0) {
      el.usageHistoryList.innerHTML = '<div class="usage-empty">No API calls recorded yet.</div>';
    } else {
      el.usageHistoryList.innerHTML = usageState.history.map(item => {
        const timeStr = new Date(item.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        return `
          <div class="usage-history-row" title="${escapeHtml(item.error || item.action)}">
            <div class="usage-history-left">
              <span class="usage-status-tag ${item.ok ? 'ok' : 'err'}">${item.ok ? 'OK' : 'ERR'}</span>
              <span>${escapeHtml(timeStr)}</span>
              <strong>${escapeHtml(item.action)}</strong>
              <span style="color: var(--text-muted)">${escapeHtml(item.model)}</span>
            </div>
            <div class="usage-history-right">
              <span>In ${item.inputTokens.toLocaleString()} / Out ${item.outputTokens.toLocaleString()}</span>
              <strong style="color: var(--accent)">${formatUsd(item.costUsd)}</strong>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  function openUsageModal() {
    renderUsageModal();
    el.usageModal.classList.remove('hidden');
  }

  function closeUsageModal() {
    if (el.usageModal) el.usageModal.classList.add('hidden');
  }

  if (el.btnUsageStats) el.btnUsageStats.addEventListener('click', openUsageModal);
  if (el.btnCloseUsageModal) el.btnCloseUsageModal.addEventListener('click', closeUsageModal);
  if (el.btnDoneUsage) el.btnDoneUsage.addEventListener('click', closeUsageModal);
  if (el.btnResetUsage) {
    el.btnResetUsage.addEventListener('click', () => {
      if (!confirm('Reset cumulative token and cost counter to zero?')) return;
      usageState = createEmptyUsageState();
      saveUsageState();
      renderUsageBadge();
      renderUsageModal();
      showToast('Token & cost counter reset');
    });
  }

  function syncSelectionOrder() {
    const validIds = new Set(state.shots.map(s => s.id));
    state.selectionOrder = (state.selectionOrder || []).filter(id => validIds.has(id));
    // Ensure any shot marked selected is in selectionOrder
    state.shots.forEach(s => {
      if (s.selected && !state.selectionOrder.includes(s.id)) {
        state.selectionOrder.push(s.id);
      } else if (!s.selected && state.selectionOrder.includes(s.id)) {
        state.selectionOrder = state.selectionOrder.filter(id => id !== s.id);
      }
    });
  }

  function getSelectionRank(shotId) {
    const idx = (state.selectionOrder || []).indexOf(shotId);
    return idx === -1 ? null : idx + 1;
  }

  function getSelectedShotsInOrder() {
    syncSelectionOrder();
    const byId = new Map(state.shots.map(s => [s.id, s]));
    return state.selectionOrder.map(id => byId.get(id)).filter(Boolean);
  }

  // IndexedDB persistence so large storyboards with full-res images survive page reloads
  const IDB_NAME = 'FrameCraftStudioDB';
  const IDB_STORE = 'state';
  let idbInstancePromise = null;

  function openStateDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (idbInstancePromise) return idbInstancePromise;
    idbInstancePromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return idbInstancePromise;
  }

  function idbWriteState(payload) {
    openStateDb().then(db => {
      if (!db) return;
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(payload, STORAGE_KEY);
      } catch (e) {
        console.warn('IndexedDB save warning:', e);
      }
    });
  }

  function idbReadState() {
    return openStateDb().then(db => {
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(STORAGE_KEY);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    });
  }

  function hydrateParsedState(parsed) {
    if (!parsed || !Array.isArray(parsed.shots)) return false;
    state = {
      ...state,
      ...parsed,
      environmentBible: typeof parsed.environmentBible === 'string' ? parsed.environmentBible : '',
      visualContinuity: parsed.visualContinuity !== undefined ? Boolean(parsed.visualContinuity) : true,
      explainLanguage: parsed.explainLanguage || 'english',
      characters: Array.isArray(parsed.characters) ? parsed.characters : [],
      selectionOrder: Array.isArray(parsed.selectionOrder) ? parsed.selectionOrder : [],
      shots: parsed.shots.map(s => ({
        selected: true,
        characterIds: [],
        promptOverride: null,
        aiImagePrompt: '',
        revisionNote: '',
        explanation: '',
        explainPromptOverride: null,
        ...s,
        isGenerating: false,
        isExplaining: false
      }))
    };
    syncSelectionOrder();
    return true;
  }

  function saveState() {
    syncSelectionOrder();
    const cleanShots = state.shots.map(({ isGenerating, isExplaining, ...rest }) => rest);
    const toSave = { ...state, shots: cleanShots };
    // Always persist full state (including base64 images) to IndexedDB
    idbWriteState(toSave);
    // Also mirror to localStorage for instant synchronous startup when within quota
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
    } catch (e) {
      console.warn('localStorage quota warning, saving compact state (full images saved in IndexedDB):', e);
      try {
        const compact = {
          ...toSave,
          characters: (toSave.characters || []).map(c => ({
            ...c,
            imageData: (c.imageData && c.imageData.startsWith('data:image/') && c.imageData.length > 60000) ? '' : c.imageData
          })),
          shots: cleanShots.map(s => ({
            ...s,
            imageData: (s.imageData && s.imageData.startsWith('data:image/')) ? '' : s.imageData
          }))
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
      } catch (e2) {
        console.warn('localStorage compact save also failed (saved in IndexedDB):', e2);
      }
    }
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (hydrateParsedState(parsed)) return true;
      }
    } catch (e) {
      console.warn('Could not load saved state:', e);
    }
    return false;
  }

  // Resize uploaded images so localStorage & API payloads stay snappy
  function resizeImageDataUrl(file, maxDim = 768) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = reject;
        img.onload = () => {
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.86));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // =========================================================================
  // Prompt Composer (Builds exact prompt sent to gemini-api image)
  // =========================================================================
  function getFrameCharacters(shot) {
    const ids = shot.characterIds || [];
    return state.characters.filter(c => ids.includes(c.id));
  }

  function getAspectRatioShort(ratioStr) {
    switch (String(ratioStr)) {
      case '2.39': return '21:9 (2.39:1 anamorphic widescreen)';
      case '1.85': return '1.85:1 theatrical widescreen';
      case '1.7778': return '16:9 widescreen';
      case '1.3333': return '4:3 classic academy';
      case '0.5625': return '9:16 vertical';
      default: return '16:9 widescreen';
    }
  }

  function composeAutoPrompt(shot, shotIdx = -1) {
    const idx = shotIdx >= 0 ? shotIdx : state.shots.findIndex(s => s.id === shot.id);
    const parts = [];
    const sizeLabel = SHOT_SIZE_FULL[shot.size] || shot.size;

    if (shot.revisionNote && shot.revisionNote.trim()) {
      parts.push(`MANDATORY EDIT / REVISION INSTRUCTIONS (MUST STRICTLY OBEY, OVERRIDE ANY PRIOR DEFAULTS): ${shot.revisionNote.trim()}`);
    }

    parts.push(`Generate a ${getAspectRatioShort(state.aspectRatio)} movie storyboard frame.`);
    parts.push(`Camera: ${sizeLabel} (${shot.size}), ${shot.angle}, ${shot.lens} lens${shot.movement !== 'Static' ? `, ${shot.movement} movement feel` : ''}.`);

    if (state.sceneSlug) {
      parts.push(`Scene setting: ${state.sceneSlug}.`);
    }
    if (state.environmentBible && state.environmentBible.trim()) {
      parts.push(`Locked environment & continuity (keep identical across all frames): ${state.environmentBible.trim()}`);
    }

    if (shot.aiImagePrompt && shot.aiImagePrompt.trim()) {
      parts.push(`Scene composition: ${shot.aiImagePrompt.trim()}`);
    } else if (shot.action && shot.action.trim()) {
      parts.push(`Action & composition: ${shot.action.trim()}`);
    }

    if (idx > 0) {
      const prevShot = state.shots[idx - 1];
      if (prevShot && prevShot.action && prevShot.action.trim()) {
        parts.push(`Continuity from previous frame (Frame ${formatShotNum(idx - 1)}): Keep the same location, surroundings, lighting, and wardrobe; this shot follows immediately after: "${prevShot.action.trim().slice(0, 180)}".`);
      }
    }

    const chars = getFrameCharacters(shot);
    if (chars.length > 0) {
      const charDescriptions = chars.map(c => {
        const desc = c.description ? ` — ${c.description}` : '';
        const refHint = c.imageData ? ' [match attached reference image]' : '';
        return `${c.name}${desc}${refHint}`;
      }).join('; ');
      parts.push(`Characters in frame (keep appearance consistent): ${charDescriptions}.`);
    }

    if (state.visualStyle) {
      parts.push(`Visual style: ${state.visualStyle}.`);
    }
    parts.push('No text overlays, no speech bubbles, no watermarks, cohesive cinematic framing.');
    return parts.join('\n');
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
  }

  function getEffectivePrompt(shot, shotIdx = -1) {
    if (shot.promptOverride !== null && shot.promptOverride !== undefined) {
      const base = shot.promptOverride;
      if (shot.revisionNote && shot.revisionNote.trim() && !base.includes(shot.revisionNote.trim())) {
        return `MANDATORY EDIT / REVISION INSTRUCTIONS (MUST STRICTLY OBEY): ${shot.revisionNote.trim()}\n\n${base}`;
      }
      return base;
    }
    return composeAutoPrompt(shot, shotIdx);
  }

  function composeExplainPrompt(shot, shotIdx) {
    const lang = state.explainLanguage || 'english';
    const langInstruction = lang === 'telugu'
      ? 'Write the explanation in natural, expressive cinematic Telugu using Telugu script (తెలుగు లిపి). Keep camera/film terms easy to understand.'
      : lang === 'tinglish'
        ? 'Write the explanation in natural Tinglish (spoken Telugu written in English/Roman script, like a Telugu film director narrating a storyboard shot to their team).'
        : 'Write the explanation in clear, vivid cinematic English suitable for a director pitching this storyboard frame.';

    const sizeLabel = SHOT_SIZE_FULL[shot.size] || shot.size;
    const chars = getFrameCharacters(shot);
    const charLine = chars.length > 0
      ? `Characters in frame: ${chars.map(c => `${c.name}${c.description ? ` (${c.description})` : ''}`).join('; ')}.`
      : 'Characters in frame: None specified.';

    const parts = [
      `Explain Frame ${formatShotNum(shotIdx)} of the movie scene "${state.projectTitle || 'Untitled'}" (${state.sceneSlug || 'Scene'}).`,
      `Camera & framing: ${sizeLabel} (${shot.size}), ${shot.angle}, ${shot.movement}, ${shot.lens} lens, duration ${shot.duration}s.`,
      `Visual action: ${shot.action || 'Not specified'}.`,
      shot.dialogue ? `Dialogue / Audio: ${shot.dialogue}` : '',
      charLine,
      langInstruction,
      'Give a concise 2-4 sentence explanation covering what the audience sees, the camera feel, and the emotional beat of this frame. Return only the explanation text.'
    ].filter(Boolean);

    return parts.join('\n');
  }

  function getEffectiveExplainPrompt(shot, shotIdx) {
    if (shot.explainPromptOverride !== null && shot.explainPromptOverride !== undefined) {
      return shot.explainPromptOverride;
    }
    return composeExplainPrompt(shot, shotIdx);
  }

  // =========================================================================
  // Default Demo Scene
  // =========================================================================
  function loadDefaultScene() {
    const mayaId = uid('char');
    const strangerId = uid('char');

    state.projectTitle = 'MIDNIGHT RAIN';
    state.sceneSlug = 'INT. NEON DINER - NIGHT';
    state.sceneNumber = '14';
    state.director = 'A. Kurosawa';
    state.characters = [
      {
        id: mayaId,
        name: 'Maya',
        description: 'Late-20s woman, sharp chin-length black bob haircut, rain-dampened olive trench coat, dark turtleneck, tired hazel eyes, silver ring on left hand',
        imageData: ''
      },
      {
        id: strangerId,
        name: 'The Stranger',
        description: 'Tall 40s man, sharp jawline with light stubble, charcoal wool overcoat with upturned collar, wet slicked-back hair, carrying a weathered leather satchel',
        imageData: ''
      }
    ];

    state.shots = [
      {
        id: uid('shot'),
        selected: true,
        size: 'WS',
        angle: 'Eye Level',
        movement: 'Static',
        lens: '24mm',
        duration: 5,
        action: 'Rain-soaked neon diner at midnight seen through streaking glass; red and cyan reflections shimmer across wet asphalt.',
        dialogue: '(SFX: Steady rain, low neon buzz)',
        characterIds: [],
        promptOverride: null,
        imageData: ''
      },
      {
        id: uid('shot'),
        selected: true,
        size: 'MS',
        angle: 'Eye Level',
        movement: 'Dolly In',
        lens: '35mm',
        duration: 4,
        action: 'Maya sits alone in a red vinyl corner booth beside a rain-streaked window, nervously clicking a silver lighter.',
        dialogue: '(SFX: Metallic click... click...)',
        characterIds: [mayaId],
        promptOverride: null,
        imageData: ''
      },
      {
        id: uid('shot'),
        selected: true,
        size: 'INSERT',
        angle: 'High Angle',
        movement: 'Static',
        lens: '85mm',
        duration: 2.5,
        action: 'Tight insert on the silver lighter flame illuminating a folded vintage photograph and a black USB drive on the diner table.',
        dialogue: '',
        characterIds: [mayaId],
        promptOverride: null,
        imageData: ''
      },
      {
        id: uid('shot'),
        selected: true,
        size: 'WS',
        angle: 'Low Angle',
        movement: 'Static',
        lens: '24mm',
        duration: 3.5,
        action: 'The diner door swings open. The Stranger steps in from the storm, backlit by cold streetlights and blowing rain.',
        dialogue: '(SFX: Door bell chimes sharply)',
        characterIds: [strangerId],
        promptOverride: null,
        imageData: ''
      },
      {
        id: uid('shot'),
        selected: true,
        size: 'CU',
        angle: 'Eye Level',
        movement: 'Dolly In',
        lens: '85mm',
        duration: 3,
        action: "Close-up on Maya's eyes widening in tense recognition as warm neon red washes across her face.",
        dialogue: '',
        characterIds: [mayaId],
        promptOverride: null,
        imageData: ''
      },
      {
        id: uid('shot'),
        selected: true,
        size: 'OTS',
        angle: 'Eye Level',
        movement: 'Static',
        lens: '50mm',
        duration: 4.5,
        action: 'Over the shoulder of The Stranger sliding into the booth across from Maya, rain dripping from his coat onto the formica table.',
        dialogue: 'MAYA: "You shouldn\'t have come back here."',
        characterIds: [mayaId, strangerId],
        promptOverride: null,
        imageData: ''
      }
    ];

    saveState();
  }

  // =========================================================================
  // Server / Gemini CLI Health Check
  // =========================================================================
  async function checkCliStatus() {
    try {
      const resp = await fetch('/api/status', { headers: apiHeaders() });
      if (!resp.ok) throw new Error('Server unreachable');
      cliStatus = await resp.json();
    } catch (err) {
      cliStatus = { cliAvailable: false, authenticated: false, authSource: 'offline' };
    }

    const serverOk = Boolean(cliStatus.apiReady || cliStatus.cliAvailable);
    el.apiStatusDot.className = 'status-dot ' + (
      serverOk && cliStatus.authenticated
        ? 'ok'
        : (serverOk ? 'warn' : 'err')
    );

    if (serverOk && cliStatus.authenticated) {
      el.cliStatusBox.className = 'cli-status-box ok';
      el.cliStatusBox.textContent = `✓ Gemini REST API ready • Auth: ${cliStatus.authSource}`;
    } else if (serverOk) {
      el.cliStatusBox.className = 'cli-status-box warn';
      el.cliStatusBox.textContent = `⚠ Server ready, but no Gemini API key is configured yet. Paste your Gemini API key below.`;
    } else {
      el.cliStatusBox.className = 'cli-status-box';
      el.cliStatusBox.textContent = `✕ FrameCraft server not reachable. Start it with: ruby server.rb`;
    }
  }

  // =========================================================================
  // Rendering: Header, Cast Bar, Selection Bar & Storyboard Grid
  // =========================================================================
  function syncHeaderInputs() {
    el.projectTitle.value = state.projectTitle;
    el.sceneSlug.value = state.sceneSlug;
    el.sceneNumber.value = state.sceneNumber;
    el.directorName.value = state.director;
    el.aspectRatioSelect.value = state.aspectRatio;
    el.visualStyleSelect.value = state.visualStyle;
    if (el.environmentBibleInput) el.environmentBibleInput.value = state.environmentBible || '';
    if (el.chkVisualContinuity) el.chkVisualContinuity.checked = state.visualContinuity !== false;
    el.explainLangSelect.value = state.explainLanguage || 'english';
    document.documentElement.style.setProperty('--aspect-ratio', state.aspectRatio);

    el.storyboardGrid.className = `storyboard-grid cols-${state.gridCols}`;
    el.segBtns.forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.cols) === state.gridCols);
    });
  }

  function updateSummaryBadges() {
    syncSelectionOrder();
    const count = state.shots.length;
    const selectedCount = state.selectionOrder.length;
    const totalSec = state.shots.reduce((sum, s) => sum + (parseFloat(s.duration) || 0), 0);

    el.shotCountBadge.textContent = `${count} ${count === 1 ? 'frame' : 'frames'}`;
    el.totalDurationBadge.textContent = formatDuration(totalSec);
    el.selectionCountText.textContent = `${selectedCount} of ${count} selected (order tracked)`;
    el.btnGenerateSelectedLabel.textContent = `Generate Images (${selectedCount})`;
    el.btnGenerateSelected.disabled = selectedCount === 0 || isBatchGenerating;
    el.btnExplainSelected.disabled = selectedCount === 0 || isBatchGenerating;
  }

  function renderCharacterBar() {
    el.castCountBadge.textContent = state.characters.length;
    el.characterList.innerHTML = '';

    if (state.characters.length === 0) {
      el.characterList.innerHTML = `<div class="cast-hint" style="padding:4px 0">No characters yet — click "+ Add Character" to define how your characters look and attach reference photos.</div>`;
      return;
    }

    state.characters.forEach(char => {
      const card = document.createElement('div');
      card.className = 'char-card';
      card.title = 'Click to edit character appearance or reference photo';
      const initials = (char.name || '?').slice(0, 2).toUpperCase();
      card.innerHTML = `
        <div class="char-thumb">
          ${char.imageData ? `<img src="${char.imageData}" alt="${escapeHtml(char.name)}" />` : escapeHtml(initials)}
        </div>
        <div class="char-info">
          <div class="char-name-row">
            <span class="char-name">${escapeHtml(char.name)}</span>
            ${char.imageData ? '<span class="char-ref-tag">IMG REF</span>' : ''}
          </div>
          <div class="char-desc-preview">${escapeHtml(char.description || 'No visual description yet')}</div>
        </div>
      `;
      card.addEventListener('click', () => openCharacterModal(char.id));
      el.characterList.appendChild(card);
    });
  }

  function makeSelectHtml(options, selectedValue, field) {
    return `<select class="spec-select" data-field="${field}">
      ${options.map(opt => `<option value="${opt}" ${opt === selectedValue ? 'selected' : ''}>${opt}</option>`).join('')}
    </select>`;
  }

  function renderGrid() {
    el.storyboardGrid.innerHTML = '';

    state.shots.forEach((shot, index) => {
      const card = document.createElement('article');
      card.className = `shot-card ${shot.selected ? 'selected' : ''}`;
      card.dataset.id = shot.id;
      card.draggable = false;

      const shotNum = formatShotNum(index);
      const selRank = getSelectionRank(shot.id);
      const effectivePrompt = getEffectivePrompt(shot, index);
      const isCustomPrompt = shot.promptOverride !== null && shot.promptOverride !== undefined;
      const effectiveExplainPrompt = getEffectiveExplainPrompt(shot, index);
      const isCustomExplainPrompt = shot.explainPromptOverride !== null && shot.explainPromptOverride !== undefined;
      const langLabel = EXPLAIN_LANG_LABELS[state.explainLanguage || 'english'] || 'English';
      const attachedChars = getFrameCharacters(shot);
      const attachedRefChars = attachedChars.filter(c => !!c.imageData);

      const charPillsHtml = state.characters.length > 0
        ? state.characters.map(c => {
            const active = (shot.characterIds || []).includes(c.id);
            return `<button type="button" class="char-pill-toggle ${active ? 'active' : ''}" data-action="toggle-char" data-char-id="${c.id}" title="${escapeHtml(c.description || c.name)}">
              <span>${active ? '✓' : '+'} ${escapeHtml(c.name)}</span>
              ${c.imageData ? '<span title="Has reference image">🖼</span>' : ''}
            </button>`;
          }).join('')
        : `<span class="cast-hint" style="font-size:11px">Add characters above to tag frames</span>`;

      const refChipsHtml = attachedRefChars.length > 0
        ? `<div class="prompt-refs-strip">
            ${attachedRefChars.map(c => `<span class="prompt-ref-chip">📎 -i ${escapeHtml(c.name)} ref</span>`).join('')}
          </div>`
        : '';

      card.innerHTML = `
        <div class="shot-card-header">
          <div class="shot-header-left">
            <input type="checkbox" class="shot-select-checkbox" data-action="toggle-select" ${shot.selected ? 'checked' : ''} title="Select frame (order of selection is preserved in PDF export)" />
            ${selRank ? `<span class="selection-order-pill" title="Export order #${selRank}">#${selRank}</span>` : ''}
            <span class="drag-handle" title="Drag to reorder">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/>
                <circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/>
                <circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/>
              </svg>
            </span>
            <span class="shot-number-badge">FRAME ${shotNum}</span>
            <label class="shot-duration-wrap" title="Duration in seconds">
              <input class="shot-duration-input" type="number" min="0.5" max="120" step="0.5" value="${shot.duration}" data-field="duration" />
              <span>s</span>
            </label>
          </div>
          <div class="shot-header-actions">
            <button class="card-action-btn" data-action="duplicate" title="Duplicate frame">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            </button>
            <button class="card-action-btn" data-action="insert-after" title="Insert new frame after">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            </button>
            <button class="card-action-btn delete" data-action="delete" title="Delete frame">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
            </button>
          </div>
        </div>

        <div class="shot-frame-wrap">
          ${shot.imageData
            ? `<img class="shot-frame-img" src="${shot.imageData}" alt="Frame ${shotNum}" />`
            : `<div class="shot-frame-empty">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                <span>No Image Yet — Click Generate or Sketch</span>
              </div>`
          }
          ${shot.isGenerating
            ? `<div class="shot-generating-overlay">
                <div class="spinner"></div>
                <span>Generating via Gemini API...</span>
              </div>`
            : `<div class="shot-frame-overlay">
                <button class="frame-pill-btn primary" data-action="generate-frame">✨ Generate</button>
                <button class="frame-pill-btn" data-action="upload-frame-img" title="Upload an image generated in Gemini or ChatGPT">⬆ Upload</button>
                <button class="frame-pill-btn" data-action="open-sketch">✎ Sketch</button>
              </div>`
          }
          <input type="file" accept="image/*" class="hidden card-upload-input" />
        </div>

        <div class="shot-specs-grid">
          <label class="spec-field"><span>Size</span>${makeSelectHtml(SHOT_SIZES, shot.size, 'size')}</label>
          <label class="spec-field"><span>Angle</span>${makeSelectHtml(ANGLES, shot.angle, 'angle')}</label>
          <label class="spec-field"><span>Move</span>${makeSelectHtml(MOVEMENTS, shot.movement, 'movement')}</label>
          <label class="spec-field"><span>Lens</span>${makeSelectHtml(LENSES, shot.lens, 'lens')}</label>
        </div>

        <div class="shot-characters-row">
          <span class="shot-chars-label">Cast:</span>
          ${charPillsHtml}
        </div>

        <div class="shot-notes">
          <div class="note-field">
            <label>Action / Visual Description</label>
            <textarea class="note-textarea" data-field="action" placeholder="Describe staging, lighting, and action...">${escapeHtml(shot.action)}</textarea>
          </div>
          <div class="note-field">
            <label>Dialogue / Audio / SFX</label>
            <textarea class="note-textarea dialogue" data-field="dialogue" placeholder="Dialogue or sound cues...">${escapeHtml(shot.dialogue)}</textarea>
          </div>

          <div class="prompt-review-box">
            <div class="prompt-review-header">
              <div class="prompt-review-title">
                <span>Image Prompt (Gemini / ChatGPT)</span>
                <span class="prompt-mode-badge ${isCustomPrompt ? 'custom' : ''}">${isCustomPrompt ? 'Edited' : 'Auto'}</span>
              </div>
              <div class="prompt-review-actions">
                ${isCustomPrompt ? `<button type="button" class="prompt-mini-btn" data-action="reset-prompt" title="Re-sync prompt from frame specs and characters">Reset</button>` : ''}
                <button type="button" class="prompt-mini-btn" data-action="copy-prompt" title="Copy prompt to paste into Gemini or ChatGPT">📋 Copy</button>
                <button type="button" class="prompt-mini-btn gen" data-action="generate-frame" ${shot.isGenerating ? 'disabled' : ''}>✨ ${shot.imageData ? 'Regenerate' : 'Generate'}</button>
              </div>
            </div>
            ${refChipsHtml}
            <div class="revision-note-row">
              <input type="text" class="revision-note-input" data-field="revisionNote" value="${escapeHtml(shot.revisionNote || '')}" placeholder="✏️ Fix / Change instruction (e.g. empty house, no people in window; flip character direction)..." title="High-priority edit instruction prepended to the prompt on regeneration" />
            </div>
            <textarea class="prompt-textarea" data-field="prompt" placeholder="Ready-to-paste image generation prompt for Gemini CLI, Gemini web, or ChatGPT...">${escapeHtml(effectivePrompt)}</textarea>
          </div>

          <div class="explain-box">
            <div class="prompt-review-header">
              <div class="explain-title">
                <span>Frame Explanation</span>
                <span class="lang-pill">${escapeHtml(langLabel)}</span>
              </div>
              <div class="prompt-review-actions">
                <button type="button" class="prompt-mini-btn" data-action="copy-explain-prompt" title="Copy explanation prompt to paste into Gemini or ChatGPT">📋 Copy Prompt</button>
                <button type="button" class="prompt-mini-btn explain" data-action="explain-frame" ${shot.isExplaining ? 'disabled' : ''}>${shot.isExplaining ? 'Explaining...' : '✨ Explain'}</button>
              </div>
            </div>
            <textarea class="explain-output-textarea" data-field="explanation" placeholder="Click '✨ Explain' to generate in ${escapeHtml(langLabel)}, or copy the prompt below into Gemini/ChatGPT and paste the explanation here...">${escapeHtml(shot.explanation || '')}</textarea>
            <details class="explain-prompt-details">
              <summary class="explain-prompt-summary">
                <span>▸ Review / Edit Explanation Prompt (${isCustomExplainPrompt ? 'Edited' : 'Auto'})</span>
                ${isCustomExplainPrompt ? `<button type="button" class="prompt-mini-btn" data-action="reset-explain-prompt">Reset</button>` : ''}
              </summary>
              <textarea class="prompt-textarea" data-field="explainPrompt" placeholder="Exact prompt sent to text model for frame explanation...">${escapeHtml(effectiveExplainPrompt)}</textarea>
            </details>
          </div>
        </div>
      `;

      attachCardEvents(card, shot.id);
      el.storyboardGrid.appendChild(card);
    });

    updateSummaryBadges();
  }

  function refreshPromptTextareaInCard(card, shot) {
    const idx = state.shots.findIndex(s => s.id === shot.id);
    const promptArea = card.querySelector('.prompt-textarea[data-field="prompt"]');
    if (promptArea) {
      if (shot.promptOverride === null || shot.promptOverride === undefined) {
        promptArea.value = composeAutoPrompt(shot, idx);
        const badge = card.querySelector('.prompt-mode-badge');
        if (badge) {
          badge.textContent = 'Auto';
          badge.classList.remove('custom');
        }
      } else {
        promptArea.value = getEffectivePrompt(shot, idx);
      }
    }
    if (shot.explainPromptOverride === null || shot.explainPromptOverride === undefined) {
      const explainArea = card.querySelector('.prompt-textarea[data-field="explainPrompt"]');
      if (explainArea && idx !== -1) explainArea.value = composeExplainPrompt(shot, idx);
    }
  }

  function attachCardEvents(card, shotId) {
    // Inputs & textareas
    card.querySelectorAll('[data-field]').forEach(input => {
      const handler = (e) => {
        const shot = state.shots.find(s => s.id === shotId);
        if (!shot) return;
        const field = e.target.dataset.field;

        if (field === 'duration') {
          shot.duration = Math.max(0.5, parseFloat(e.target.value) || 1);
          updateSummaryBadges();
        } else if (field === 'prompt') {
          shot.promptOverride = e.target.value;
          const badge = card.querySelector('.prompt-mode-badge');
          if (badge) {
            badge.textContent = 'Edited';
            badge.classList.add('custom');
          }
        } else if (field === 'revisionNote') {
          shot.revisionNote = e.target.value;
          refreshPromptTextareaInCard(card, shot);
        } else if (field === 'explanation') {
          shot.explanation = e.target.value;
        } else if (field === 'explainPrompt') {
          shot.explainPromptOverride = e.target.value;
        } else {
          shot[field] = e.target.value;
          // Any edit to frame visual fields clears stale expanded/overridden prompts so regeneration reflects the change
          if (['action', 'size', 'angle', 'movement', 'lens'].includes(field)) {
            shot.aiImagePrompt = '';
            if (shot.promptOverride !== null && shot.promptOverride !== undefined) {
              shot.promptOverride = null;
            }
          }
          refreshPromptTextareaInCard(card, shot);
        }
        saveState();
      };

      input.addEventListener('change', handler);
      if (input.tagName === 'TEXTAREA' || input.dataset.field === 'revisionNote') {
        input.addEventListener('input', handler);
      }
    });

    // Selection checkbox (tracks exact selection order!)
    const checkbox = card.querySelector('[data-action="toggle-select"]');
    if (checkbox) {
      checkbox.addEventListener('change', (e) => {
        const shot = state.shots.find(s => s.id === shotId);
        if (!shot) return;
        shot.selected = e.target.checked;
        if (shot.selected) {
          state.selectionOrder = (state.selectionOrder || []).filter(id => id !== shotId);
          state.selectionOrder.push(shotId);
        } else {
          state.selectionOrder = (state.selectionOrder || []).filter(id => id !== shotId);
        }
        saveState();
        renderGrid();
      });
    }

    // Card button actions
    card.addEventListener('click', (e) => {
      const target = e.target.closest('[data-action]');
      if (!target) return;
      const action = target.dataset.action;

      if (action === 'toggle-select') return;

      if (action === 'toggle-char') {
        const shot = state.shots.find(s => s.id === shotId);
        const charId = target.dataset.charId;
        if (!shot || !charId) return;
        shot.characterIds = shot.characterIds || [];
        if (shot.characterIds.includes(charId)) {
          shot.characterIds = shot.characterIds.filter(id => id !== charId);
        } else {
          shot.characterIds.push(charId);
        }
        // Re-sync auto prompt so newly tagged/untagged characters are reflected in generation
        if (shot.promptOverride !== null && shot.promptOverride !== undefined) {
          shot.promptOverride = null;
        }
        saveState();
        renderGrid();
      } else if (action === 'reset-prompt') {
        const shot = state.shots.find(s => s.id === shotId);
        if (!shot) return;
        shot.promptOverride = null;
        saveState();
        renderGrid();
      } else if (action === 'copy-prompt') {
        const shot = state.shots.find(s => s.id === shotId);
        if (!shot) return;
        const promptText = getEffectivePrompt(shot);
        copyTextToClipboard(promptText).then(() => {
          const orig = target.textContent;
          target.textContent = '✓ Copied';
          target.classList.add('copied');
          showToast('Prompt copied — paste directly into Gemini or ChatGPT');
          setTimeout(() => {
            target.textContent = orig;
            target.classList.remove('copied');
          }, 1600);
        }).catch(() => showToast('Could not copy to clipboard'));
      } else if (action === 'reset-explain-prompt') {
        e.preventDefault();
        e.stopPropagation();
        const shot = state.shots.find(s => s.id === shotId);
        if (!shot) return;
        shot.explainPromptOverride = null;
        saveState();
        renderGrid();
      } else if (action === 'copy-explain-prompt') {
        const idx = state.shots.findIndex(s => s.id === shotId);
        const shot = state.shots[idx];
        if (!shot) return;
        const text = getEffectiveExplainPrompt(shot, idx);
        copyTextToClipboard(text).then(() => {
          const orig = target.textContent;
          target.textContent = '✓ Copied';
          target.classList.add('copied');
          showToast('Explanation prompt copied — paste into Gemini or ChatGPT');
          setTimeout(() => {
            target.textContent = orig;
            target.classList.remove('copied');
          }, 1600);
        }).catch(() => showToast('Could not copy to clipboard'));
      } else if (action === 'explain-frame') {
        explainFrame(shotId);
      } else if (action === 'upload-frame-img') {
        const fileInput = card.querySelector('.card-upload-input');
        if (fileInput) fileInput.click();
      } else if (action === 'generate-frame') {
        generateFrameImage(shotId);
      } else if (action === 'open-sketch') {
        openSketchModal(shotId);
      } else if (action === 'duplicate') {
        const idx = state.shots.findIndex(s => s.id === shotId);
        if (idx !== -1) {
          const copy = { ...state.shots[idx], id: uid('shot'), characterIds: [...(state.shots[idx].characterIds || [])] };
          state.shots.splice(idx + 1, 0, copy);
          saveState();
          renderGrid();
          showToast('Frame duplicated');
        }
      } else if (action === 'insert-after') {
        const idx = state.shots.findIndex(s => s.id === shotId);
        if (idx !== -1) {
          state.shots.splice(idx + 1, 0, createBlankShot());
          saveState();
          renderGrid();
        }
      } else if (action === 'delete') {
        if (state.shots.length <= 1) {
          showToast('A scene must have at least one frame');
          return;
        }
        state.shots = state.shots.filter(s => s.id !== shotId);
        saveState();
        renderGrid();
        showToast('Frame removed');
      }
    });

    // Quick per-card image upload (for pasting/importing images from Gemini/ChatGPT web)
    const cardUploadInput = card.querySelector('.card-upload-input');
    if (cardUploadInput) {
      cardUploadInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const shot = state.shots.find(s => s.id === shotId);
        if (!shot) return;
        try {
          shot.imageData = await resizeImageDataUrl(file, 1280);
          saveState();
          renderGrid();
          showToast('Image uploaded to frame');
        } catch {
          showToast('Could not load image file');
        }
        e.target.value = '';
      });
    }

    // Drag & Drop Reorder (strictly via .drag-handle so selecting text never drags the card)
    const dragHandle = card.querySelector('.drag-handle');
    let allowCardDrag = false;
    if (dragHandle) {
      const enableDrag = () => {
        allowCardDrag = true;
        card.draggable = true;
      };
      const disableDrag = () => {
        allowCardDrag = false;
        card.draggable = false;
      };
      dragHandle.addEventListener('pointerdown', enableDrag);
      dragHandle.addEventListener('mousedown', enableDrag);
      card.addEventListener('pointerup', disableDrag);
      card.addEventListener('mouseup', disableDrag);
    }

    card.addEventListener('dragstart', (e) => {
      if (!allowCardDrag || e.target.closest('textarea, input, select, button, label, summary, details')) {
        e.preventDefault();
        card.draggable = false;
        return;
      }
      dragSourceId = shotId;
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    card.addEventListener('dragend', () => {
      allowCardDrag = false;
      card.draggable = false;
      card.classList.remove('dragging');
      document.querySelectorAll('.shot-card.drag-over').forEach(c => c.classList.remove('drag-over'));
      dragSourceId = null;
    });
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (dragSourceId && dragSourceId !== shotId) card.classList.add('drag-over');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');
      if (!dragSourceId || dragSourceId === shotId) return;
      const fromIdx = state.shots.findIndex(s => s.id === dragSourceId);
      const toIdx = state.shots.findIndex(s => s.id === shotId);
      if (fromIdx === -1 || toIdx === -1) return;
      const [moved] = state.shots.splice(fromIdx, 1);
      state.shots.splice(toIdx, 0, moved);
      saveState();
      renderGrid();
    });
  }

  function createBlankShot() {
    return {
      id: uid('shot'),
      selected: true,
      size: 'MS',
      angle: 'Eye Level',
      movement: 'Static',
      lens: '35mm',
      duration: 3,
      action: '',
      dialogue: '',
      characterIds: [],
      promptOverride: null,
      aiImagePrompt: '',
      revisionNote: '',
      explanation: '',
      explainPromptOverride: null,
      imageData: '',
      isGenerating: false,
      isExplaining: false
    };
  }

  // =========================================================================
  // Gemini CLI Text Model Frame Explanation (English / Tinglish / Telugu)
  // =========================================================================
  async function explainFrame(shotId) {
    const idx = state.shots.findIndex(s => s.id === shotId);
    const shot = state.shots[idx];
    if (!shot || shot.isExplaining) return false;

    const prompt = getEffectiveExplainPrompt(shot, idx).trim();
    if (!prompt) {
      showToast('Add frame details or an explanation prompt first');
      return false;
    }

    shot.isExplaining = true;
    renderGrid();

    const modelUsed = getTextModel();
    let recorded = false;
    try {
      const resp = await fetch('/api/explain-frame', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({
          prompt,
          textModel: modelUsed,
          frameImageDataUrl: shot.imageData || ''
        })
      });

      const data = await resp.json();
      recordUsage(`Explain Frame #${formatShotNum(idx)}`, data.model || modelUsed, data.usage, resp.ok, data.error);
      recorded = true;
      if (!resp.ok) throw new Error(data.error || 'Explanation generation failed');

      shot.explanation = data.explanation || '';
      shot.isExplaining = false;
      saveState();
      renderGrid();
      showToast(`Generated ${EXPLAIN_LANG_LABELS[state.explainLanguage || 'english']} explanation`);
      return true;
    } catch (err) {
      if (!recorded) recordUsage(`Explain Frame #${formatShotNum(idx)}`, modelUsed, null, false, err.message);
      shot.isExplaining = false;
      renderGrid();
      const msg = err.message || 'Explanation generation failed';
      showToast(msg, 4500);
      if (/api.?key|auth|credential|unauthenticated|401|403/i.test(msg)) {
        openApiModal();
      }
      return false;
    }
  }

  // =========================================================================
  // Gemini API Image Generation (Single Frame & Batch Selected Frames)
  // =========================================================================
  async function generateFrameImage(shotId) {
    const idx = state.shots.findIndex(s => s.id === shotId);
    const shot = state.shots[idx];
    if (!shot || shot.isGenerating) return false;

    const basePrompt = getEffectivePrompt(shot, idx).trim();
    if (!basePrompt) {
      showToast('Add a description or prompt before generating');
      return false;
    }

    const isRetryIteration = Boolean(shot.imageData) && shot.lastGeneratedPrompt === basePrompt;
    const nextIter = isRetryIteration ? (Number(shot.genIteration) || 1) + 1 : 1;
    const prompt = isRetryIteration
      ? `${basePrompt}\nVariation take #${nextIter}: produce a distinctly fresh visual composition, camera framing, and subject staging different from prior takes.`
      : basePrompt;

    const refChars = getFrameCharacters(shot).filter(c => !!c.imageData);
    const referenceImages = refChars.map(c => ({ name: c.name, dataUrl: c.imageData, role: 'character' }));

    // Attach nearest previous generated frame as location/lighting continuity reference when enabled
    if (state.visualContinuity !== false && idx > 0) {
      let prevIdx = -1;
      for (let j = idx - 1; j >= 0; j--) {
        if (state.shots[j] && state.shots[j].imageData) {
          prevIdx = j;
          break;
        }
      }
      if (prevIdx !== -1) {
        referenceImages.push({
          name: `Frame ${formatShotNum(prevIdx)}`,
          dataUrl: state.shots[prevIdx].imageData,
          role: 'continuity'
        });
      }
    }

    shot.isGenerating = true;
    renderGrid();

    const modelUsed = getImageModel();
    let recorded = false;
    try {
      const resp = await fetch('/api/generate-image', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({
          prompt,
          aspectRatio: state.aspectRatio,
          model: modelUsed,
          referenceImages
        })
      });

      const data = await resp.json();
      recordUsage(`Generate Frame #${formatShotNum(idx)}`, data.model || modelUsed, data.usage, resp.ok, data.error);
      recorded = true;
      if (!resp.ok) {
        throw new Error(data.error || 'Image generation failed');
      }

      // Prefer dataUrl so IndexedDB persists images across server restarts; keep cache-busted URL fallback
      const freshUrl = data.dataUrl || (data.imageUrl ? `${data.imageUrl}?v=${Date.now()}` : '');
      shot.imageData = freshUrl;
      shot.lastGeneratedPrompt = basePrompt;
      shot.genIteration = nextIter;
      shot.isGenerating = false;
      saveState();
      renderGrid();
      showToast(`Generated frame image (${data.model || modelUsed})`);
      return true;
    } catch (err) {
      if (!recorded) recordUsage(`Generate Frame #${formatShotNum(idx)}`, modelUsed, null, false, err.message);
      shot.isGenerating = false;
      renderGrid();
      const msg = err.message || 'Image generation failed';
      showToast(msg, 4500);
      if (/api.?key|auth|credential|unauthenticated|401|403/i.test(msg)) {
        openApiModal();
      }
      return false;
    }
  }

  el.btnGenerateSelected.addEventListener('click', async () => {
    if (isBatchGenerating) return;
    const selectedShots = getSelectedShotsInOrder();
    if (selectedShots.length === 0) {
      showToast('Select at least one frame first');
      return;
    }

    isBatchGenerating = true;
    el.batchProgressText.classList.remove('hidden');
    updateSummaryBadges();

    let okCount = 0;
    for (let i = 0; i < selectedShots.length; i++) {
      el.batchProgressText.textContent = `Generating image ${i + 1} of ${selectedShots.length}...`;
      const ok = await generateFrameImage(selectedShots[i].id);
      if (ok) okCount++;
      else break;
    }

    isBatchGenerating = false;
    el.batchProgressText.classList.add('hidden');
    updateSummaryBadges();
    if (okCount > 0) {
      showToast(`Finished generating ${okCount} frame image${okCount === 1 ? '' : 's'}`);
    }
  });

  el.btnExplainSelected.addEventListener('click', async () => {
    if (isBatchGenerating) return;
    const selectedShots = getSelectedShotsInOrder();
    if (selectedShots.length === 0) {
      showToast('Select at least one frame first');
      return;
    }

    isBatchGenerating = true;
    el.batchProgressText.classList.remove('hidden');
    updateSummaryBadges();

    let okCount = 0;
    for (let i = 0; i < selectedShots.length; i++) {
      el.batchProgressText.textContent = `Explaining ${i + 1} of ${selectedShots.length} (${EXPLAIN_LANG_LABELS[state.explainLanguage]})...`;
      const ok = await explainFrame(selectedShots[i].id);
      if (ok) okCount++;
      else break;
    }

    isBatchGenerating = false;
    el.batchProgressText.classList.add('hidden');
    updateSummaryBadges();
    if (okCount > 0) {
      showToast(`Generated ${okCount} frame explanation${okCount === 1 ? '' : 's'}`);
    }
  });

  el.btnCopySelectedPrompts.addEventListener('click', async () => {
    const selected = getSelectedShotsInOrder();
    if (selected.length === 0) {
      showToast('Select at least one frame first');
      return;
    }
    const combined = selected.map((shot, orderIdx) => {
      const gridIdx = state.shots.findIndex(s => s.id === shot.id);
      const num = formatShotNum(gridIdx);
      return [
        `=== #${orderIdx + 1} — FRAME ${num} (${shot.size} • ${shot.angle} • ${shot.lens}) ===`,
        `[IMAGE PROMPT]`,
        getEffectivePrompt(shot),
        ``,
        `[EXPLANATION PROMPT — ${EXPLAIN_LANG_LABELS[state.explainLanguage || 'english']}]`,
        getEffectiveExplainPrompt(shot, gridIdx)
      ].join('\n');
    }).join('\n\n' + '-'.repeat(50) + '\n\n');
    try {
      await copyTextToClipboard(combined);
      showToast(`Copied prompts for ${selected.length} frames (in selection order)`);
    } catch {
      showToast('Could not copy prompts to clipboard');
    }
  });

  el.btnSelectAll.addEventListener('click', () => {
    state.shots.forEach(s => { s.selected = true; });
    state.selectionOrder = state.shots.map(s => s.id);
    saveState();
    renderGrid();
  });

  el.btnDeselectAll.addEventListener('click', () => {
    state.shots.forEach(s => { s.selected = false; });
    state.selectionOrder = [];
    saveState();
    renderGrid();
  });

  // =========================================================================
  // Character Reference Modal
  // =========================================================================
  function renderCharRefPreview() {
    if (editingCharTempImg) {
      el.charRefPreview.innerHTML = `<img src="${editingCharTempImg}" alt="Character Reference" />`;
    } else {
      el.charRefPreview.innerHTML = `<span>No Reference Image</span>`;
    }
  }

  function openCharacterModal(charId = null) {
    editingCharId = charId;
    if (charId) {
      const char = state.characters.find(c => c.id === charId);
      if (!char) return;
      el.characterModalTitle.textContent = `Edit Character — ${char.name}`;
      el.charNameInput.value = char.name;
      el.charDescInput.value = char.description || '';
      editingCharTempImg = char.imageData || '';
      el.btnDeleteChar.classList.remove('hidden');
    } else {
      el.characterModalTitle.textContent = 'Add Character Reference';
      el.charNameInput.value = '';
      el.charDescInput.value = '';
      editingCharTempImg = '';
      el.btnDeleteChar.classList.add('hidden');
    }
    renderCharRefPreview();
    el.characterModal.classList.remove('hidden');
  }

  function closeCharacterModal() {
    el.characterModal.classList.add('hidden');
    editingCharId = null;
  }

  el.btnAddCharacter.addEventListener('click', () => openCharacterModal(null));
  el.btnCloseCharModal.addEventListener('click', closeCharacterModal);
  el.btnCancelChar.addEventListener('click', closeCharacterModal);

  el.btnUploadCharImg.addEventListener('click', () => el.charImgInput.click());
  el.charImgInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      editingCharTempImg = await resizeImageDataUrl(file, 768);
      renderCharRefPreview();
    } catch {
      showToast('Could not read image file');
    }
    e.target.value = '';
  });

  el.btnClearCharImg.addEventListener('click', () => {
    editingCharTempImg = '';
    renderCharRefPreview();
  });

  el.btnGenCharImg.addEventListener('click', async () => {
    const name = el.charNameInput.value.trim();
    const description = el.charDescInput.value.trim();
    if (!description) {
      showToast('Enter a visual appearance description first');
      return;
    }

    el.btnGenCharImg.disabled = true;
    el.btnGenCharImg.textContent = 'Generating...';
    const charModel = getImageModel();
    let charRecorded = false;
    try {
      const resp = await fetch('/api/generate-character', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({ name, description, visualStyle: state.visualStyle, model: charModel })
      });
      const data = await resp.json();
      recordUsage(`Character Portrait${name ? ` (${name})` : ''}`, data.model || charModel, data.usage, resp.ok, data.error);
      charRecorded = true;
      if (!resp.ok) throw new Error(data.error || 'Failed to generate portrait');
      editingCharTempImg = data.dataUrl || data.imageUrl;
      renderCharRefPreview();
      showToast('Character reference portrait generated');
    } catch (err) {
      if (!charRecorded) recordUsage(`Character Portrait${name ? ` (${name})` : ''}`, charModel, null, false, err.message);
      showToast(err.message || 'Portrait generation failed', 4000);
      if (/api.?key|auth|credential/i.test(err.message || '')) openApiModal();
    } finally {
      el.btnGenCharImg.disabled = false;
      el.btnGenCharImg.textContent = '✨ Generate Portrait';
    }
  });

  el.btnSaveChar.addEventListener('click', () => {
    const name = el.charNameInput.value.trim();
    const description = el.charDescInput.value.trim();
    if (!name) {
      showToast('Character name is required');
      return;
    }
    if (editingCharId) {
      const char = state.characters.find(c => c.id === editingCharId);
      if (char) {
        char.name = name;
        char.description = description;
        char.imageData = editingCharTempImg;
      }
    } else {
      state.characters.push({
        id: uid('char'),
        name,
        description,
        imageData: editingCharTempImg
      });
    }
    saveState();
    renderCharacterBar();
    renderGrid();
    closeCharacterModal();
    showToast(`Saved character "${name}"`);
  });

  el.btnDeleteChar.addEventListener('click', () => {
    if (!editingCharId) return;
    state.characters = state.characters.filter(c => c.id !== editingCharId);
    state.shots.forEach(s => {
      s.characterIds = (s.characterIds || []).filter(id => id !== editingCharId);
    });
    saveState();
    renderCharacterBar();
    renderGrid();
    closeCharacterModal();
    showToast('Character removed');
  });

  // =========================================================================
  // Vague Scene Idea Expansion Modal (Gemini API)
  // =========================================================================
  function openExpandModal() {
    if (state.characters.length > 0) {
      el.expandCastPreview.innerHTML = `<strong>Characters passed to Gemini:</strong> ${state.characters.map(c => escapeHtml(c.name)).join(', ')}`;
    } else {
      el.expandCastPreview.innerHTML = `<strong>Tip:</strong> Define characters in the Character References bar first so Gemini automatically assigns them to frames.`;
    }
    el.expandModal.classList.remove('hidden');
  }

  function closeExpandModal() {
    el.expandModal.classList.add('hidden');
  }

  el.btnExpandScene.addEventListener('click', openExpandModal);
  el.btnCloseExpandModal.addEventListener('click', closeExpandModal);
  el.btnCancelExpand.addEventListener('click', closeExpandModal);

  document.querySelectorAll('.preset-chip[data-vague]').forEach(btn => {
    btn.addEventListener('click', () => {
      el.vagueSceneInput.value = btn.dataset.vague;
    });
  });

  // Expand using Gemini API (/api/expand)
  el.btnRunExpandGemini.addEventListener('click', async () => {
    const vagueInput = el.vagueSceneInput.value.trim();
    if (!vagueInput) {
      showToast('Enter a scene idea to expand');
      return;
    }

    const frameCount = Number(el.expandFrameCount.value) || 6;
    const replaceMode = el.expandReplaceMode.value === 'replace';

    el.btnRunExpandGemini.disabled = true;
    el.expandBtnLabel.textContent = 'Expanding with Gemini...';

    const expandModel = getTextModel();
    let expandRecorded = false;
    try {
      const resp = await fetch('/api/expand', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({
          vagueInput,
          frameCount,
          textModel: expandModel,
          visualStyle: state.visualStyle,
          aspectRatio: state.aspectRatio,
          characters: state.characters.map(c => ({ name: c.name, description: c.description }))
        })
      });

      const data = await resp.json();
      recordUsage(`Expand Scene (${frameCount}f)`, data.model || expandModel, data.usage, resp.ok, data.error);
      expandRecorded = true;
      if (!resp.ok) throw new Error(data.error || 'Expansion failed');

      if (!Array.isArray(data.frames) || data.frames.length === 0) {
        throw new Error('Gemini returned no frames');
      }

      if (replaceMode) {
        if (data.projectTitle) state.projectTitle = data.projectTitle;
        if (data.sceneSlug) state.sceneSlug = data.sceneSlug;
        if (data.environmentBible) state.environmentBible = data.environmentBible;
      } else if (data.environmentBible && !state.environmentBible) {
        state.environmentBible = data.environmentBible;
      }

      const newShots = data.frames.map(f => {
        const matchedCharIds = [];
        if (Array.isArray(f.characterNames)) {
          f.characterNames.forEach(cname => {
            const found = state.characters.find(c => c.name.toLowerCase() === String(cname).toLowerCase());
            if (found) matchedCharIds.push(found.id);
          });
        }
        return {
          id: uid('shot'),
          selected: true,
          size: SHOT_SIZES.includes(f.size) ? f.size : 'MS',
          angle: ANGLES.includes(f.angle) ? f.angle : 'Eye Level',
          movement: MOVEMENTS.includes(f.movement) ? f.movement : 'Static',
          lens: LENSES.includes(f.lens) ? f.lens : '35mm',
          duration: Number(f.duration) > 0 ? Number(f.duration) : 4,
          action: f.action || '',
          dialogue: f.dialogue || '',
          characterIds: matchedCharIds,
          promptOverride: null,
          aiImagePrompt: f.imagePrompt || '',
          revisionNote: '',
          explanation: '',
          explainPromptOverride: null,
          imageData: '',
          isGenerating: false,
          isExplaining: false
        };
      });

      if (replaceMode) state.shots = newShots;
      else state.shots.push(...newShots);

      saveState();
      syncHeaderInputs();
      renderGrid();
      closeExpandModal();
      showToast(`Expanded into ${newShots.length} frames! Review prompts & click Generate.`);
    } catch (err) {
      if (!expandRecorded) recordUsage(`Expand Scene (${frameCount}f)`, expandModel, null, false, err.message);
      showToast(err.message || 'Scene expansion failed', 4500);
      if (/api.?key|auth|credential/i.test(err.message || '')) openApiModal();
    } finally {
      el.btnRunExpandGemini.disabled = false;
      el.expandBtnLabel.textContent = '✨ Expand with Gemini';
    }
  });

  // Quick Local Split fallback (no API call)
  el.btnRunExpandQuick.addEventListener('click', () => {
    const raw = el.vagueSceneInput.value.trim();
    if (!raw) {
      showToast('Enter a scene idea or beat lines first');
      return;
    }
    const parts = raw.split(/\n+|(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
    const replaceMode = el.expandReplaceMode.value === 'replace';
    const sizes = ['WS', 'MS', 'MCU', 'CU', 'OTS', 'WS'];
    const newShots = parts.map((line, i) => ({
      id: uid('shot'),
      selected: true,
      size: sizes[i % sizes.length],
      angle: 'Eye Level',
      movement: i === 0 ? 'Static' : 'Dolly In',
      lens: sizes[i % sizes.length] === 'WS' ? '24mm' : '50mm',
      duration: 4,
      action: line,
      dialogue: '',
      characterIds: state.characters.filter(c => line.toLowerCase().includes(c.name.toLowerCase())).map(c => c.id),
      promptOverride: null,
      imageData: '',
      isGenerating: false
    }));

    if (replaceMode) state.shots = newShots;
    else state.shots.push(...newShots);

    saveState();
    renderGrid();
    closeExpandModal();
    showToast(`Split into ${newShots.length} frames locally`);
  });

  // =========================================================================
  // Gemini CLI Settings Modal
  // =========================================================================
  function openApiModal() {
    el.geminiApiKeyInput.value = getApiKey();
    el.geminiImageModelSelect.value = getImageModel();
    el.geminiTextModelSelect.value = getTextModel();
    el.apiModal.classList.remove('hidden');
    checkCliStatus();
  }

  function closeApiModal() {
    el.apiModal.classList.add('hidden');
  }

  el.btnApiSettings.addEventListener('click', openApiModal);
  el.btnCloseApiModal.addEventListener('click', closeApiModal);
  el.btnCancelApi.addEventListener('click', closeApiModal);
  el.btnSaveApi.addEventListener('click', async () => {
    const key = el.geminiApiKeyInput.value.trim();
    if (key) localStorage.setItem(API_KEY_STORAGE, key);
    else localStorage.removeItem(API_KEY_STORAGE);
    localStorage.setItem(MODEL_STORAGE, el.geminiImageModelSelect.value);
    localStorage.setItem(TEXT_MODEL_STORAGE, el.geminiTextModelSelect.value);
    await checkCliStatus();
    closeApiModal();
    showToast('Gemini API settings saved');
  });

  // =========================================================================
  // Selection-Order Frame-by-Frame PDF Export Modal
  // =========================================================================
  function openPdfModal() {
    syncSelectionOrder();
    const selectedCount = state.selectionOrder.length;
    el.pdfScopeSelect.options[0].text = `Selected Frames in Selection Order (${selectedCount})`;
    el.pdfScopeSelect.options[1].text = `All Frames in Scene (${state.shots.length})`;
    el.pdfScopeSelect.value = selectedCount > 0 ? 'selected' : 'all';
    el.pdfModal.classList.remove('hidden');
  }

  function closePdfModal() {
    el.pdfModal.classList.add('hidden');
  }

  el.btnExportPdfModal.addEventListener('click', openPdfModal);
  el.btnClosePdfModal.addEventListener('click', closePdfModal);
  el.btnCancelPdf.addEventListener('click', closePdfModal);

  function buildPdfExportDom(orderedShots, layout, opts) {
    const { includeDetails, includeExplanation, includeDialogue, includePrompt } = opts;
    const totalSec = orderedShots.reduce((sum, s) => sum + (parseFloat(s.duration) || 0), 0);
    const langLabel = EXPLAIN_LANG_LABELS[state.explainLanguage || 'english'] || 'English';

    const headerHtml = `
      <div class="pdf-page-header">
        <div>
          <h1>${escapeHtml(state.projectTitle || 'UNTITLED PROJECT')}</h1>
          <div class="pdf-slug">SCENE ${escapeHtml(state.sceneNumber || '1')} — ${escapeHtml(state.sceneSlug || 'UNTITLED SCENE')}</div>
        </div>
        <div class="pdf-meta">
          <div><strong>Director:</strong> ${escapeHtml(state.director || '—')} • <strong>Aspect:</strong> ${escapeHtml(ASPECT_LABELS[state.aspectRatio] || state.aspectRatio)}</div>
          <div><strong>Frames:</strong> ${orderedShots.length} • <strong>Runtime:</strong> ${formatDuration(totalSec)}${includeExplanation ? ` • <strong>Language:</strong> ${escapeHtml(langLabel)}` : ''}</div>
        </div>
      </div>
    `;

    const framesHtml = orderedShots.map((shot, orderIdx) => {
      const gridIdx = state.shots.findIndex(s => s.id === shot.id);
      const frameNum = formatShotNum(gridIdx);
      const chars = getFrameCharacters(shot);
      const charText = chars.length > 0 ? ` • Cast: ${chars.map(c => c.name).join(', ')}` : '';
      const hasGeneratedExplain = !!(shot.explanation && shot.explanation.trim());
      const explanationText = hasGeneratedExplain
        ? shot.explanation.trim()
        : (shot.action && shot.action.trim() ? shot.action.trim() : '');
      const explainLabel = hasGeneratedExplain
        ? `Frame Explanation (${langLabel})`
        : 'Scene Action';

      const hasDialogue = includeDialogue && shot.dialogue && shot.dialogue.trim();
      const hasExplanation = includeExplanation && !!explanationText;
      const showCard = hasExplanation || hasDialogue || includePrompt;

      return `
        <article class="pdf-frame-item">
          ${layout === 'frame-by-frame' ? headerHtml : ''}
          <div class="pdf-frame-topbar">
            <span class="pdf-order-badge">#${orderIdx + 1} • FRAME ${frameNum}</span>
            ${includeDetails
              ? `<span class="pdf-specs-line">${escapeHtml(shot.size)} • ${escapeHtml(shot.angle)} • ${escapeHtml(shot.movement)} • ${escapeHtml(shot.lens)} • ${shot.duration}s${escapeHtml(charText)}</span>`
              : ''
            }
          </div>
          <div class="pdf-image-box">
            ${shot.imageData
              ? `<img src="${shot.imageData}" alt="Frame ${frameNum}" />`
              : `<div class="pdf-image-placeholder">No image generated for Frame ${frameNum}</div>`
            }
          </div>
          ${showCard ? `
            <div class="pdf-explanation-card">
              ${hasExplanation ? `
                <div class="pdf-section-label">${escapeHtml(explainLabel)}</div>
                <div class="pdf-explanation-text">${escapeHtml(explanationText)}</div>
              ` : ''}
              ${hasDialogue ? `<div class="pdf-dialogue-text">${escapeHtml(shot.dialogue.trim())}</div>` : ''}
              ${includePrompt ? `<div class="pdf-prompt-text"><strong>Prompt:</strong> ${escapeHtml(getEffectivePrompt(shot))}</div>` : ''}
            </div>
          ` : ''}
        </article>
      `;
    }).join('');

    el.pdfExportRoot.className = `pdf-export-root print-only layout-${layout}`;
    if (layout === 'sheet') {
      el.pdfExportRoot.innerHTML = `${headerHtml}<div class="pdf-sheet-grid">${framesHtml}</div>`;
    } else {
      el.pdfExportRoot.innerHTML = framesHtml;
    }
  }

  el.btnConfirmPdfExport.addEventListener('click', () => {
    const scope = el.pdfScopeSelect.value;
    const layout = el.pdfLayoutSelect.value;
    const opts = {
      includeDetails: el.chkPdfIncludeDetails.checked,
      includeExplanation: el.chkPdfIncludeExplanation.checked,
      includeDialogue: el.chkPdfIncludeDialogue.checked,
      includePrompt: el.chkPdfIncludePrompt.checked
    };

    const orderedShots = scope === 'selected' ? getSelectedShotsInOrder() : [...state.shots];
    if (orderedShots.length === 0) {
      showToast('No frames selected — select frames or choose All Frames');
      return;
    }

    buildPdfExportDom(orderedShots, layout, opts);
    closePdfModal();

    setTimeout(() => {
      window.print();
    }, 100);
  });

  // =========================================================================
  // Interactive Frame Sketcher / Annotator
  // =========================================================================
  function drawStampOnContext(targetCtx, w, h, stampType, strokeColor = '#1d222b') {
    targetCtx.save();
    targetCtx.strokeStyle = strokeColor;
    targetCtx.fillStyle = strokeColor;
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';

    const drawArrow = (x1, y1, x2, y2, color = '#e5484d', width = 4) => {
      targetCtx.save();
      targetCtx.strokeStyle = color;
      targetCtx.fillStyle = color;
      targetCtx.lineWidth = width;
      targetCtx.beginPath();
      targetCtx.moveTo(x1, y1);
      targetCtx.lineTo(x2, y2);
      targetCtx.stroke();
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const head = 14 + width;
      targetCtx.beginPath();
      targetCtx.moveTo(x2, y2);
      targetCtx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
      targetCtx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.restore();
    };

    const drawPerson = (cx, groundY, scale) => {
      targetCtx.save();
      targetCtx.lineWidth = 3.2;
      targetCtx.fillStyle = 'rgba(29, 34, 43, 0.12)';
      targetCtx.beginPath();
      targetCtx.arc(cx, groundY - 125 * scale, 18 * scale, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.stroke();
      targetCtx.beginPath();
      targetCtx.moveTo(cx - 28 * scale, groundY - 96 * scale);
      targetCtx.quadraticCurveTo(cx, groundY - 106 * scale, cx + 28 * scale, groundY - 96 * scale);
      targetCtx.lineTo(cx + 22 * scale, groundY - 38 * scale);
      targetCtx.lineTo(cx - 22 * scale, groundY - 38 * scale);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.stroke();
      targetCtx.beginPath();
      targetCtx.moveTo(cx - 12 * scale, groundY - 38 * scale);
      targetCtx.lineTo(cx - 16 * scale, groundY);
      targetCtx.moveTo(cx + 12 * scale, groundY - 38 * scale);
      targetCtx.lineTo(cx + 16 * scale, groundY);
      targetCtx.stroke();
      targetCtx.restore();
    };

    if (stampType === 'horizon') {
      const hy = h * 0.54;
      const drawGridPass = (color, lineW) => {
        targetCtx.strokeStyle = color;
        targetCtx.lineWidth = lineW;
        // Horizon line
        targetCtx.beginPath();
        targetCtx.moveTo(0, hy);
        targetCtx.lineTo(w, hy);
        targetCtx.stroke();
        // Perspective rays from vanishing point
        [-1.0, -0.6, -0.25, 0, 0.25, 0.6, 1.0].forEach(off => {
          targetCtx.beginPath();
          targetCtx.moveTo(w * 0.5, hy);
          targetCtx.lineTo(w * (0.5 + off * 1.4), h);
          targetCtx.stroke();
        });
        // Horizontal ground-plane perspective depth lines
        [0.12, 0.28, 0.48, 0.72].forEach(frac => {
          const y = hy + (h - hy) * frac;
          targetCtx.beginPath();
          targetCtx.moveTo(0, y);
          targetCtx.lineTo(w, y);
          targetCtx.stroke();
        });
      };
      // Dual-stroke (dark halo + bright amber) ensures clear visibility on both dark film stills and light sketch paper
      drawGridPass('rgba(10, 12, 16, 0.55)', 3.6);
      drawGridPass('rgba(245, 185, 66, 0.92)', 1.8);
    } else if (stampType === 'person-center') {
      drawPerson(w * 0.5, h * 0.88, Math.min(w, h) / 280);
    } else if (stampType === 'two-shot') {
      const sc = Math.min(w, h) / 290;
      drawPerson(w * 0.34, h * 0.9, sc);
      drawPerson(w * 0.66, h * 0.9, sc);
    } else if (stampType === 'closeup') {
      targetCtx.lineWidth = 3.5;
      targetCtx.fillStyle = 'rgba(29, 34, 43, 0.1)';
      targetCtx.beginPath();
      targetCtx.ellipse(w * 0.5, h * 0.42, w * 0.11, h * 0.22, 0, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.stroke();
      targetCtx.beginPath();
      targetCtx.moveTo(w * 0.18, h);
      targetCtx.quadraticCurveTo(w * 0.28, h * 0.72, w * 0.44, h * 0.68);
      targetCtx.lineTo(w * 0.56, h * 0.68);
      targetCtx.quadraticCurveTo(w * 0.72, h * 0.72, w * 0.82, h);
      targetCtx.stroke();
    } else if (stampType === 'ots') {
      targetCtx.fillStyle = 'rgba(20, 22, 26, 0.82)';
      targetCtx.beginPath();
      targetCtx.moveTo(0, h);
      targetCtx.lineTo(0, h * 0.32);
      targetCtx.quadraticCurveTo(w * 0.18, h * 0.28, w * 0.26, h * 0.52);
      targetCtx.quadraticCurveTo(w * 0.32, h * 0.75, w * 0.36, h);
      targetCtx.closePath();
      targetCtx.fill();
      targetCtx.lineWidth = 3;
      targetCtx.beginPath();
      targetCtx.ellipse(w * 0.67, h * 0.38, w * 0.075, h * 0.15, 0, 0, Math.PI * 2);
      targetCtx.stroke();
    } else if (stampType === 'pan-right') {
      drawArrow(w * 0.25, h * 0.5, w * 0.78, h * 0.5, '#e5484d', 5);
    } else if (stampType === 'zoom-in') {
      targetCtx.strokeStyle = '#e5484d';
      targetCtx.lineWidth = 2.5;
      targetCtx.setLineDash([8, 6]);
      targetCtx.strokeRect(w * 0.26, h * 0.24, w * 0.48, h * 0.52);
      targetCtx.setLineDash([]);
      drawArrow(w * 0.12, h * 0.14, w * 0.24, h * 0.23, '#e5484d', 3.5);
      drawArrow(w * 0.88, h * 0.14, w * 0.76, h * 0.23, '#e5484d', 3.5);
    }
    targetCtx.restore();
  }

  let sketchBaseImg = null;
  let sketchImageOpacity = 1;

  function resizeSketchCanvasForAspect() {
    const ratio = parseFloat(state.aspectRatio) || 1.7778;
    const baseW = 960;
    const baseH = Math.round(baseW / ratio);
    el.sketchBaseCanvas.width = baseW;
    el.sketchBaseCanvas.height = baseH;
    el.sketchCanvas.width = baseW;
    el.sketchCanvas.height = baseH;
    el.sketchPreviewCanvas.width = baseW;
    el.sketchPreviewCanvas.height = baseH;
  }

  function renderSketchBaseLayer() {
    const cw = el.sketchBaseCanvas.width;
    const ch = el.sketchBaseCanvas.height;
    bCtx.save();
    bCtx.globalAlpha = 1;
    bCtx.fillStyle = sketchPaper;
    bCtx.fillRect(0, 0, cw, ch);

    if (sketchBaseImg && sketchImageOpacity > 0) {
      bCtx.globalAlpha = sketchImageOpacity;
      const scale = Math.max(cw / sketchBaseImg.width, ch / sketchBaseImg.height);
      const dw = sketchBaseImg.width * scale;
      const dh = sketchBaseImg.height * scale;
      bCtx.drawImage(sketchBaseImg, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    }
    bCtx.restore();
  }

  function pushHistory() {
    undoStack.push(el.sketchCanvas.toDataURL('image/png'));
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack = [];
  }

  function restoreCanvasFromDataUrl(dataUrl) {
    const img = new Image();
    img.onload = () => {
      ctx.clearRect(0, 0, el.sketchCanvas.width, el.sketchCanvas.height);
      ctx.drawImage(img, 0, 0, el.sketchCanvas.width, el.sketchCanvas.height);
    };
    img.src = dataUrl;
  }

  function clearOverlayCanvas() {
    ctx.clearRect(0, 0, el.sketchCanvas.width, el.sketchCanvas.height);
  }

  function openSketchModal(shotId) {
    const idx = state.shots.findIndex(s => s.id === shotId);
    if (idx === -1) return;
    const shot = state.shots[idx];
    sketchShotId = shotId;
    el.sketchModalTitle.textContent = `Frame Sketcher — FRAME ${formatShotNum(idx)}`;

    resizeSketchCanvasForAspect();
    sketchBaseImg = null;
    sketchImageOpacity = 1;
    if (el.sketchImageOpacitySelect) {
      el.sketchImageOpacitySelect.value = '1';
      el.sketchImageOpacitySelect.disabled = !shot.imageData;
    }
    clearOverlayCanvas();
    renderSketchBaseLayer();
    undoStack = [];
    redoStack = [];
    pushHistory();

    if (shot.imageData) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        sketchBaseImg = img;
        if (el.sketchImageOpacitySelect) el.sketchImageOpacitySelect.disabled = false;
        renderSketchBaseLayer();
      };
      img.onerror = () => {
        sketchBaseImg = null;
        renderSketchBaseLayer();
      };
      img.src = shot.imageData;
    }
    el.sketchModal.classList.remove('hidden');
  }

  function closeSketchModal() {
    el.sketchModal.classList.add('hidden');
    sketchShotId = null;
    sketchBaseImg = null;
  }

  function getCanvasCoords(e) {
    const rect = el.sketchCanvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: ((clientX - rect.left) / rect.width) * el.sketchCanvas.width,
      y: ((clientY - rect.top) / rect.height) * el.sketchCanvas.height
    };
  }

  function drawShape(targetCtx, tool, x1, y1, x2, y2, color, size) {
    targetCtx.save();
    targetCtx.strokeStyle = color;
    targetCtx.fillStyle = color;
    targetCtx.lineWidth = size;
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';

    if (tool === 'line') {
      targetCtx.beginPath();
      targetCtx.moveTo(x1, y1);
      targetCtx.lineTo(x2, y2);
      targetCtx.stroke();
    } else if (tool === 'arrow') {
      targetCtx.beginPath();
      targetCtx.moveTo(x1, y1);
      targetCtx.lineTo(x2, y2);
      targetCtx.stroke();
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(14, size * 3.5);
      targetCtx.beginPath();
      targetCtx.moveTo(x2, y2);
      targetCtx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
      targetCtx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
      targetCtx.closePath();
      targetCtx.fill();
    } else if (tool === 'rect') {
      targetCtx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    } else if (tool === 'ellipse') {
      targetCtx.beginPath();
      targetCtx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
      targetCtx.stroke();
    }
    targetCtx.restore();
  }

  function handlePointerDown(e) {
    e.preventDefault();
    isDrawing = true;
    const { x, y } = getCanvasCoords(e);
    startX = x;
    startY = y;

    if (sketchTool === 'pen' || sketchTool === 'marker' || sketchTool === 'eraser') {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (sketchTool === 'eraser') {
        // Erase only the transparent annotation/blocking layer — never the underlying frame image
        ctx.globalCompositeOperation = 'destination-out';
        ctx.strokeStyle = 'rgba(0,0,0,1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = sketchColor;
      }
      ctx.lineWidth = sketchTool === 'pen' ? sketchSize : sketchSize * 3.2;
      ctx.globalAlpha = sketchTool === 'marker' ? 0.28 : 1;
      ctx.lineTo(x + 0.1, y + 0.1);
      ctx.stroke();
    }
  }

  function handlePointerMove(e) {
    if (!isDrawing) return;
    e.preventDefault();
    const { x, y } = getCanvasCoords(e);
    if (sketchTool === 'pen' || sketchTool === 'marker' || sketchTool === 'eraser') {
      ctx.lineTo(x, y);
      ctx.stroke();
    } else {
      pCtx.clearRect(0, 0, el.sketchPreviewCanvas.width, el.sketchPreviewCanvas.height);
      drawShape(pCtx, sketchTool, startX, startY, x, y, sketchColor, sketchSize);
    }
  }

  function handlePointerUp(e) {
    if (!isDrawing) return;
    isDrawing = false;
    if (sketchTool === 'pen' || sketchTool === 'marker' || sketchTool === 'eraser') {
      ctx.restore();
    } else {
      const rect = el.sketchCanvas.getBoundingClientRect();
      const clientX = e.changedTouches ? e.changedTouches[0].clientX : e.clientX;
      const clientY = e.changedTouches ? e.changedTouches[0].clientY : e.clientY;
      const endX = ((clientX - rect.left) / rect.width) * el.sketchCanvas.width;
      const endY = ((clientY - rect.top) / rect.height) * el.sketchCanvas.height;
      pCtx.clearRect(0, 0, el.sketchPreviewCanvas.width, el.sketchPreviewCanvas.height);
      drawShape(ctx, sketchTool, startX, startY, endX, endY, sketchColor, sketchSize);
    }
    pushHistory();
  }

  el.sketchCanvas.addEventListener('mousedown', handlePointerDown);
  window.addEventListener('mousemove', handlePointerMove);
  window.addEventListener('mouseup', handlePointerUp);
  el.sketchCanvas.addEventListener('touchstart', handlePointerDown, { passive: false });
  window.addEventListener('touchmove', handlePointerMove, { passive: false });
  window.addEventListener('touchend', handlePointerUp);

  document.querySelectorAll('.tool-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      sketchTool = btn.dataset.tool;
    });
  });

  document.querySelectorAll('.color-swatch').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.color-swatch').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      sketchColor = btn.dataset.color;
    });
  });

  el.brushSize.addEventListener('input', () => {
    sketchSize = Number(el.brushSize.value);
    el.brushSizeVal.textContent = `${sketchSize}px`;
  });

  el.paperToneSelect.addEventListener('change', () => {
    sketchPaper = el.paperToneSelect.value;
    renderSketchBaseLayer();
  });

  if (el.sketchImageOpacitySelect) {
    el.sketchImageOpacitySelect.addEventListener('change', () => {
      sketchImageOpacity = parseFloat(el.sketchImageOpacitySelect.value);
      if (Number.isNaN(sketchImageOpacity)) sketchImageOpacity = 1;
      renderSketchBaseLayer();
    });
  }

  el.btnToggleGuides.addEventListener('click', () => {
    el.btnToggleGuides.classList.toggle('active');
    el.guidesOverlay.classList.toggle('hidden');
  });

  el.btnUndo.addEventListener('click', () => {
    if (undoStack.length <= 1) return;
    redoStack.push(undoStack.pop());
    restoreCanvasFromDataUrl(undoStack[undoStack.length - 1]);
  });

  el.btnRedo.addEventListener('click', () => {
    if (!redoStack.length) return;
    const next = redoStack.pop();
    undoStack.push(next);
    restoreCanvasFromDataUrl(next);
  });

  el.btnClearCanvas.addEventListener('click', () => {
    clearOverlayCanvas();
    pushHistory();
    showToast(sketchBaseImg ? 'Cleared blocking overlay (frame image kept)' : 'Canvas cleared');
  });

  document.querySelectorAll('.stamp-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const hasVisibleImg = Boolean(sketchBaseImg && sketchImageOpacity > 0);
      const stroke = hasVisibleImg
        ? '#f5b942'
        : (sketchPaper === '#1c2028' ? '#eef2f6' : '#1d222b');

      ctx.save();
      if (hasVisibleImg) {
        // High-contrast drop shadow so blocking stamps pop clearly on top of any bright or dark frame image
        ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
        ctx.shadowBlur = 6;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 1;
      }
      drawStampOnContext(ctx, el.sketchCanvas.width, el.sketchCanvas.height, btn.dataset.stamp, stroke);
      ctx.restore();
      pushHistory();
    });
  });

  el.btnUploadFrameImg.addEventListener('click', () => el.frameImgInput.click());
  el.frameImgInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await resizeImageDataUrl(file, 1024);
    const img = new Image();
    img.onload = () => {
      sketchBaseImg = img;
      sketchImageOpacity = 1;
      if (el.sketchImageOpacitySelect) {
        el.sketchImageOpacitySelect.value = '1';
        el.sketchImageOpacitySelect.disabled = false;
      }
      renderSketchBaseLayer();
      showToast('Image placed on base layer — add blocking stamps on top!');
    };
    img.src = dataUrl;
    e.target.value = '';
  });

  el.btnCancelSketch.addEventListener('click', closeSketchModal);
  el.btnSaveSketch.addEventListener('click', () => {
    const shot = state.shots.find(s => s.id === sketchShotId);
    if (shot) {
      const out = document.createElement('canvas');
      out.width = el.sketchCanvas.width;
      out.height = el.sketchCanvas.height;
      const oCtx = out.getContext('2d');
      oCtx.drawImage(el.sketchBaseCanvas, 0, 0);
      oCtx.drawImage(el.sketchCanvas, 0, 0);
      shot.imageData = out.toDataURL('image/jpeg', 0.84);
      saveState();
      renderGrid();
      showToast('Frame saved');
    }
    closeSketchModal();
  });

  // =========================================================================
  // Animatic Theater Player
  // =========================================================================
  function getTotalAnimDuration() {
    return state.shots.reduce((sum, s) => sum + (parseFloat(s.duration) || 3), 0);
  }

  function getElapsedBeforeShot(idx) {
    let total = 0;
    for (let i = 0; i < idx; i++) total += parseFloat(state.shots[i].duration) || 3;
    return total;
  }

  function renderAnimaticFrame() {
    if (!state.shots.length) return;
    const shot = state.shots[animIndex];
    const totalDur = getTotalAnimDuration();
    const currentTotal = getElapsedBeforeShot(animIndex) + animElapsedInShot;

    el.animaticShotTag.textContent = `FRAME ${formatShotNum(animIndex)} / ${formatShotNum(state.shots.length - 1)}`;
    el.animaticCameraTag.textContent = `${shot.size} • ${shot.angle} • ${shot.movement} • ${shot.lens}`;
    el.animaticTimecode.textContent = `${formatTimecode(currentTotal)} / ${formatTimecode(totalDur)}`;
    el.animaticActionText.textContent = shot.action || 'No action notes';
    el.animaticImage.src = shot.imageData || '';

    if (shot.dialogue && shot.dialogue.trim()) {
      el.animaticSubtitleBox.textContent = shot.dialogue.trim();
      el.animaticSubtitleBox.classList.remove('hidden');
    } else {
      el.animaticSubtitleBox.classList.add('hidden');
    }

    el.animaticProgressBar.style.width = `${totalDur > 0 ? Math.min(100, (currentTotal / totalDur) * 100) : 0}%`;
    el.btnAnimPlayPause.textContent = animPlaying ? '⏸ Pause' : '▶ Play';
  }

  function animaticTick(ts) {
    if (!animPlaying) return;
    if (!animLastTs) animLastTs = ts;
    animElapsedInShot += (ts - animLastTs) / 1000;
    animLastTs = ts;

    if (animElapsedInShot >= (parseFloat(state.shots[animIndex]?.duration) || 3)) {
      animElapsedInShot = 0;
      if (animIndex < state.shots.length - 1) animIndex++;
      else {
        animPlaying = false;
        animIndex = 0;
        renderAnimaticFrame();
        return;
      }
    }
    renderAnimaticFrame();
    animRafId = requestAnimationFrame(animaticTick);
  }

  function toggleAnimaticPlay() {
    animPlaying = !animPlaying;
    if (animPlaying) {
      animLastTs = 0;
      animRafId = requestAnimationFrame(animaticTick);
    } else {
      cancelAnimationFrame(animRafId);
    }
    renderAnimaticFrame();
  }

  el.btnPlayAnimatic.addEventListener('click', () => {
    if (!state.shots.length) return;
    el.animaticTitle.textContent = `Animatic — ${state.projectTitle || 'Untitled'}`;
    el.animaticSub.textContent = `Scene ${state.sceneNumber || '1'} • ${state.sceneSlug}`;
    animIndex = 0;
    animElapsedInShot = 0;
    animPlaying = false;
    el.animaticModal.classList.remove('hidden');
    renderAnimaticFrame();
    toggleAnimaticPlay();
  });

  function closeAnimaticModal() {
    animPlaying = false;
    cancelAnimationFrame(animRafId);
    el.animaticModal.classList.add('hidden');
  }

  el.btnCloseAnimatic.addEventListener('click', closeAnimaticModal);
  el.btnAnimPlayPause.addEventListener('click', toggleAnimaticPlay);
  el.btnAnimPrev.addEventListener('click', () => {
    animIndex = Math.max(0, animIndex - 1);
    animElapsedInShot = 0;
    renderAnimaticFrame();
  });
  el.btnAnimNext.addEventListener('click', () => {
    animIndex = Math.min(state.shots.length - 1, animIndex + 1);
    animElapsedInShot = 0;
    renderAnimaticFrame();
  });

  // =========================================================================
  // Topbar, JSON Import/Export & Shortcuts
  // =========================================================================
  [
    [el.projectTitle, 'projectTitle'],
    [el.sceneSlug, 'sceneSlug'],
    [el.sceneNumber, 'sceneNumber'],
    [el.directorName, 'director']
  ].forEach(([input, key]) => {
    input.addEventListener('input', () => {
      state[key] = input.value;
      updateSummaryBadges();
      if (key === 'sceneSlug') renderGrid();
      saveState();
    });
  });

  el.visualStyleSelect.addEventListener('change', () => {
    state.visualStyle = el.visualStyleSelect.value;
    saveState();
    renderGrid();
  });

  el.explainLangSelect.addEventListener('change', () => {
    state.explainLanguage = el.explainLangSelect.value;
    saveState();
    renderGrid();
    showToast(`Explanation language set to ${EXPLAIN_LANG_LABELS[state.explainLanguage]}`);
  });

  el.aspectRatioSelect.addEventListener('change', () => {
    state.aspectRatio = el.aspectRatioSelect.value;
    document.documentElement.style.setProperty('--aspect-ratio', state.aspectRatio);
    updateSummaryBadges();
    renderGrid();
    saveState();
  });

  el.segBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      state.gridCols = Number(btn.dataset.cols);
      syncHeaderInputs();
      saveState();
    });
  });

  function addNewShot() {
    state.shots.push(createBlankShot());
    saveState();
    renderGrid();
    showToast('Added new frame');
  }

  el.btnAddShotTop.addEventListener('click', addNewShot);
  el.btnAddShotBottom.addEventListener('click', addNewShot);

  el.btnExportMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = !el.exportDropdown.classList.contains('hidden');
    el.exportDropdown.classList.toggle('hidden', isOpen);
    el.btnExportMenu.setAttribute('aria-expanded', String(!isOpen));
  });
  document.addEventListener('click', () => {
    el.exportDropdown.classList.add('hidden');
    el.btnExportMenu.setAttribute('aria-expanded', 'false');
  });

  el.btnExportJson.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(state.projectTitle || 'storyboard').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-scene-${state.sceneNumber || '1'}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Project JSON downloaded');
  });

  el.btnImportJson.addEventListener('click', () => el.jsonFileInput.click());
  el.jsonFileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!parsed || !Array.isArray(parsed.shots)) throw new Error('Invalid JSON');
        state = { ...state, ...parsed };
        saveState();
        syncHeaderInputs();
        renderCharacterBar();
        renderGrid();
        showToast(`Imported ${state.shots.length} frames`);
      } catch {
        showToast('Invalid storyboard JSON file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  el.btnClearBoard.addEventListener('click', () => {
    if (!confirm('Reset the storyboard to a single blank frame?')) return;
    state.shots = [createBlankShot()];
    saveState();
    renderGrid();
    showToast('Storyboard reset');
  });

  // =========================================================================
  // Interactive Feature Preview / Guided Tour Mode
  // =========================================================================
  const TOUR_STEPS = [
    {
      label: 'Scene Setup',
      selector: '.project-inputs',
      title: '1. Project, Scene & Aspect Ratio',
      desc: 'Name your film project, set the scene slugline, choose cinema aspect ratios (2.39:1 Scope, 16:9 Widescreen, 9:16 Vertical, etc.), and adjust the storyboard grid columns and visual style.',
      tip: 'Tip: Changing the Visual Style in the sub-bar automatically updates the AI image prompt template for all frames.'
    },
    {
      label: 'Expand Scene',
      selector: '#btnExpandScene',
      title: '2. Expand Vague Scene Idea with AI',
      desc: 'Start with a rough 1–2 line idea and let Gemini expand it into 2–12 structured storyboard frames complete with shot sizes (EWS–ECU), camera angles, movements, lenses, dialogue, and image prompts.',
      tip: 'Tip: Define your characters first so Gemini automatically assigns them to the right shots.'
    },
    {
      label: 'Characters',
      selector: '.cast-bar',
      title: '3. Character References for Visual Consistency',
      desc: 'Add cast members with appearance descriptions and upload or AI-generate reference portraits. Tagged characters are attached as reference images whenever you generate a frame.',
      tip: 'Tip: Click any character pill to edit their description or regenerate their reference portrait.'
    },
    {
      label: 'Frames & Batch AI',
      selector: '#storyboardGrid',
      title: '4. Storyboard Cards, Sketching & Batch Generation',
      desc: 'Each frame card lets you generate AI art, sketch directly on canvas with rule-of-thirds guides, upload custom art, reorder shots, and select frames in sequence for batch AI image generation.',
      tip: 'Tip: Use the selection bar above the grid to select specific frames and generate images in order.'
    },
    {
      label: 'Explanations',
      selector: '#explainLangSelect',
      title: '5. Director Frame Explanations (English / Tinglish / Telugu)',
      desc: 'Generate director-style explanations for individual frames or all selected frames in English, Tinglish, or Telugu — Gemini even looks at your generated frame image when explaining it.',
      tip: 'Tip: Switch the explanation language in the sub-bar before clicking Explain.'
    },
    {
      label: 'Animatic & PDF',
      selector: '#btnExportPdfModal',
      title: '6. Animatic Theater & Frame-by-Frame PDF Export',
      desc: 'Play your storyboard as a timed Animatic preview with camera HUD and dialogue subtitles, or export a customizable frame-by-frame PDF (or save/load Project JSON via the ⋮ menu).',
      tip: 'Tip: You can export all frames or only your selected frames in 1-up, 2-up, or 4-up PDF layouts.'
    },
    {
      label: 'Tokens & Cost',
      selector: '#btnUsageStats',
      title: '7. Gemini API Settings & Live Token/Cost Counter',
      desc: 'Configure your Gemini API key and text/image models under Gemini API. This live counter tracks cumulative Input tokens, Output tokens (including thinking & image tokens), and estimated USD cost across every call and retry.',
      tip: 'Tip: Click the token/cost pill anytime to see per-model totals, recent call history, or reset the counter.'
    }
  ];

  const tourBackdrop = document.getElementById('tourBackdrop');
  const tourDock = document.getElementById('tourDock');
  const tourStepBadge = document.getElementById('tourStepBadge');
  const tourChips = document.getElementById('tourChips');
  const tourTitle = document.getElementById('tourTitle');
  const tourDesc = document.getElementById('tourDesc');
  const tourTip = document.getElementById('tourTip');
  const btnFeatureTour = document.getElementById('btnFeatureTour');
  const btnCloseTour = document.getElementById('btnCloseTour');
  const btnTourPrev = document.getElementById('btnTourPrev');
  const btnTourNext = document.getElementById('btnTourNext');
  const btnTourSkip = document.getElementById('btnTourSkip');

  let tourActive = false;
  let tourIndex = 0;
  let currentTourTarget = null;

  function clearTourHighlight() {
    if (currentTourTarget) {
      currentTourTarget.classList.remove('tour-highlight');
      currentTourTarget = null;
    }
  }

  function renderTourStep(index) {
    tourIndex = Math.max(0, Math.min(index, TOUR_STEPS.length - 1));
    const step = TOUR_STEPS[tourIndex];

    clearTourHighlight();
    const target = document.querySelector(step.selector);
    if (target) {
      currentTourTarget = target;
      target.classList.add('tour-highlight');
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }

    tourStepBadge.textContent = `Feature Preview • ${tourIndex + 1} of ${TOUR_STEPS.length}`;
    tourTitle.textContent = step.title;
    tourDesc.textContent = step.desc;
    tourTip.textContent = step.tip;

    tourChips.innerHTML = TOUR_STEPS.map((s, i) => `
      <button type="button" class="tour-chip ${i === tourIndex ? 'active' : ''}" data-tour-idx="${i}">
        ${escapeHtml(s.label)}
      </button>
    `).join('');

    btnTourPrev.disabled = tourIndex === 0;
    btnTourNext.textContent = tourIndex === TOUR_STEPS.length - 1 ? 'Finish ✓' : 'Next →';
  }

  function startFeatureTour(startIdx = 0) {
    if (!tourDock || !tourBackdrop) return;
    tourActive = true;
    tourBackdrop.classList.remove('hidden');
    tourDock.classList.remove('hidden');
    renderTourStep(startIdx);
  }

  function closeFeatureTour() {
    tourActive = false;
    clearTourHighlight();
    if (tourBackdrop) tourBackdrop.classList.add('hidden');
    if (tourDock) tourDock.classList.add('hidden');
  }

  if (btnFeatureTour) btnFeatureTour.addEventListener('click', () => startFeatureTour(0));
  if (btnCloseTour) btnCloseTour.addEventListener('click', closeFeatureTour);
  if (btnTourSkip) btnTourSkip.addEventListener('click', closeFeatureTour);
  if (tourBackdrop) tourBackdrop.addEventListener('click', closeFeatureTour);
  if (btnTourPrev) btnTourPrev.addEventListener('click', () => renderTourStep(tourIndex - 1));
  if (btnTourNext) {
    btnTourNext.addEventListener('click', () => {
      if (tourIndex >= TOUR_STEPS.length - 1) closeFeatureTour();
      else renderTourStep(tourIndex + 1);
    });
  }
  if (tourChips) {
    tourChips.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tour-idx]');
      if (!btn) return;
      renderTourStep(Number(btn.dataset.tourIdx));
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeSketchModal();
      closeExpandModal();
      closeCharacterModal();
      closeApiModal();
      closePdfModal();
      closeAnimaticModal();
      closeUsageModal();
      closeFeatureTour();
    } else if (tourActive && e.key === 'ArrowRight') {
      if (tourIndex < TOUR_STEPS.length - 1) renderTourStep(tourIndex + 1);
    } else if (tourActive && e.key === 'ArrowLeft') {
      if (tourIndex > 0) renderTourStep(tourIndex - 1);
    }
  });

  if (el.environmentBibleInput) {
    el.environmentBibleInput.addEventListener('input', () => {
      state.environmentBible = el.environmentBibleInput.value;
      saveState();
      renderGrid();
    });
  }

  if (el.chkVisualContinuity) {
    el.chkVisualContinuity.addEventListener('change', () => {
      state.visualContinuity = el.chkVisualContinuity.checked;
      saveState();
      showToast(state.visualContinuity ? 'Visual continuity ref enabled' : 'Visual continuity ref disabled');
    });
  }

  // =========================================================================
  // Initialization
  // =========================================================================
  if (!loadState() || state.shots.length === 0) {
    loadDefaultScene();
  }
  syncHeaderInputs();
  renderCharacterBar();
  renderGrid();
  renderUsageBadge();
  checkCliStatus();

  // Hydrate full image-rich state from IndexedDB if available (recovers images beyond localStorage quota)
  idbReadState().then((idbParsed) => {
    if (idbParsed && hydrateParsedState(idbParsed) && state.shots.length > 0) {
      syncHeaderInputs();
      renderCharacterBar();
      renderGrid();
    }
  });
})();
