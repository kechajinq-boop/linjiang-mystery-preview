(() => {
  "use strict";

  const STORAGE_KEY = "dogfood_mystery_linjiang_v6";
  const LEGACY_V5_KEY = "dogfood_mystery_linjiang_v5";
  const ENDINGS_STORAGE_KEY = "dogfood_mystery_linjiang_endings";
  let CONFIG = null;
  let STATE = null;
  let TUNING = {
    clue_highlight_mode: 1,
    hint_cooldown_sec: 10,
    crt_filter_opacity: 0.1,
    sfx_volume: 0.55
  };

  let AUDIO_CTX = null;
  let CURRENT_EVIDENCE_PAGE = null;
  let LAST_EVIDENCE_TRIGGER = null;
  let EVIDENCE_EXPOSED = false;
  let EVIDENCE_MIRROR = false;
  let EVIDENCE_BACKSIDE = false;
  let EVIDENCE_ZOOMED = false;
  let CLOCK_INTERVAL = null;
  let INTRO_TIMER = null;
  let INTRO_INDEX = 0;
  let REFUSE_TIMERS = [];
  let FORWARD_STACK = [];
  let COOLDOWN_TIMER = null;

  const ONE_CLICK_CLUE_PUZZLES = {
    clue_cuiwei_b2: "puz_search_cuiwei",
    clue_duty_sheet: "puz_search_duty",
    clue_signbook: "puz_search_signbook",
    clue_blueprint_1989: "puz_search_blueprint"
  };

  const $ = (id) => document.getElementById(id);

  function normalizeText(raw) {
    return String(raw || "")
      .normalize("NFKC")
      .trim()
      .toLowerCase()
      .replace(/[\s\-_/·、:：《》〈〉「」『』\[\]()（）.,，。!?！？"'“”‘’]+/g, "");
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getLocalDateParts() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return {
      year: y,
      age: Math.max(1, y - 1983),
      today: `${y}-${m}-${d}`,
      todayCompact: `${y}${m}${d}`,
      yearsAgo: Math.max(1, y - 1990)
    };
  }

  function toZhNum(n) {
    const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    if (n < 10) return digits[n] || String(n);
    if (n < 100) {
      const tens = Math.floor(n / 10);
      const ones = n % 10;
      const tStr = tens === 1 ? "十" : `${digits[tens]}十`;
      return ones === 0 ? tStr : `${tStr}${digits[ones]}`;
    }
    return String(n);
  }

  function formatDynamicText(raw) {
    const { year, age, today, todayCompact, yearsAgo } = getLocalDateParts();
    const sig = (STATE && STATE.signature) ? STATE.signature : "陈默";
    return String(raw || "")
      .replace(/\{\{TODAY\}\}/g, today)
      .replace(/\{\{TODAY_COMPACT\}\}/g, todayCompact)
      .replace(/\{\{YEAR\}\}/g, String(year))
      .replace(/\{\{AGE\}\}/g, String(age))
      .replace(/\{\{SIGNATURE\}\}/g, sig)
      .replace(/\{\{YEARS_AGO\}\}/g, toZhNum(yearsAgo));
  }

  function shouldMuteAudio() {
    if (!STATE || STATE.muted || TUNING.sfx_volume <= 0) return true;
    if (STATE.inDesktopRefuse || STATE.finalChoice === "signed" || STATE.finalChoice === "refused") return true;
    if (STATE.solvedPuzzles && STATE.solvedPuzzles.includes("puz_cs_wake") && STATE.currentPage === "page_cs_chat") return true;
    if (STATE.currentPage === "page_archive_001" && EVIDENCE_BACKSIDE) return true;
    return false;
  }

  function playBeep(freq, duration, type = "square", gainScale = 0.08) {
    if (shouldMuteAudio()) return;
    try {
      const vCount = getVerifyCount();
      if (vCount >= 4) return;
      const pitchMult = vCount >= 3 ? 0.85 : 1;
      const gainMult = vCount >= 3 ? 0.65 : 1;
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!AUDIO_CTX) AUDIO_CTX = new Ctx();
      if (AUDIO_CTX.state === "suspended") AUDIO_CTX.resume();
      const osc = AUDIO_CTX.createOscillator();
      const gain = AUDIO_CTX.createGain();
      osc.type = type;
      osc.frequency.value = freq * pitchMult;
      const vol = Math.max(0.001, gainScale * gainMult * Number(TUNING.sfx_volume || 0.5));
      gain.gain.setValueAtTime(vol, AUDIO_CTX.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, AUDIO_CTX.currentTime + duration);
      osc.connect(gain);
      gain.connect(AUDIO_CTX.destination);
      osc.start();
      osc.stop(AUDIO_CTX.currentTime + duration);
    } catch (_) {
      // Audio fallback silently ignored when blocked
    }
  }

  function loadEndingsSeen() {
    try {
      const raw = localStorage.getItem(ENDINGS_STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter((id) => id === "ending_true" || id === "ending_refuse");
    } catch (_) {
      return [];
    }
  }

  function saveEndingsSeen(arr) {
    try {
      const clean = [...new Set((arr || []).filter((id) => id === "ending_true" || id === "ending_refuse"))];
      localStorage.setItem(ENDINGS_STORAGE_KEY, JSON.stringify(clean));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function normalizeHistoryEntry(item, fallbackEra = "2004") {
    if (typeof item === "string") {
      return { pageId: item, era: item === "page_home" ? fallbackEra : "2004", scrollTop: 0 };
    }
    if (item && typeof item === "object" && item.pageId) {
      return {
        pageId: item.pageId,
        era: item.era === "2003" ? "2003" : "2004",
        scrollTop: Number(item.scrollTop || 0)
      };
    }
    return { pageId: CONFIG.meta.entry_page, era: "2003", scrollTop: 0 };
  }

  function defaultState() {
    const endings = loadEndingsSeen();
    return {
      introSeen: false,
      eraDiffConfirmed: false,
      visitedHomeEras: ["2003"],
      clueTipShown: false,
      momNote042Seen: false,
      questionsCollapsed: true,
      hintExpanded: false,
      lastHintTimeMs: 0,
      currentPage: CONFIG.meta.entry_page,
      homeEra: "2003",
      currentEra: "2003",
      history: [{ pageId: CONFIG.meta.entry_page, era: "2003", scrollTop: 0 }],
      unlockedPages: [CONFIG.meta.entry_page],
      visitedPages: [CONFIG.meta.entry_page],
      collectedClues: [],
      collectedMemories: [],
      solvedPuzzles: [],
      inspectedEvidence: {},
      verdictDraft: { answers: {}, evidences: {}, signature: "" },
      signature: "",
      verdictStatus: "none",
      finalChoice: null,
      preChoiceSnapshot: null,
      endingsSeen: endings,
      inDesktopRefuse: false,
      refuseStep: 0,
      tickStartMs: 0,
      sessionHistory: [{ time: "今晚 22:48", title: "临江信息港 · 失物招领频道", url: "http://lost.ljinfo.net.cn/index.htm", page_id: "page_home" }],
      revealedHints: {},
      muted: false
    };
  }

  function migrateFromV5(v5) {
    const base = defaultState();
    const homeEra = v5.homeEra === "2004" ? "2004" : "2003";
    const unlockedPages = Array.isArray(v5.unlockedPages) && v5.unlockedPages.length
      ? [...v5.unlockedPages]
      : [...base.unlockedPages];
    const visitedPages = Array.isArray(v5.visitedPages) && v5.visitedPages.length
      ? [...v5.visitedPages]
      : [...base.visitedPages];
    const inspected = v5.inspectedEvidence && typeof v5.inspectedEvidence === "object"
      ? v5.inspectedEvidence
      : {};
    const v5Endings = Array.isArray(v5.endingsSeen) ? v5.endingsSeen : [];
    const has001 = unlockedPages.includes("page_archive_001");
    const hasTrue = Boolean(v5.verdictSolved && v5Endings.includes("ending_true"));
    const hasRefuse = Boolean(v5.inDesktopRefuse || v5Endings.includes("ending_refuse"));
    const hasNormal = Boolean((v5.verdictSolved && !hasTrue) || v5Endings.includes("ending_normal"));

    let verdictStatus = "none";
    let finalChoice = null;
    let inDesktopRefuse = false;
    let refuseStep = 0;

    if (hasTrue) {
      verdictStatus = "verified";
      finalChoice = "signed";
      if (!unlockedPages.includes("page_ending_042")) unlockedPages.push("page_ending_042");
    } else if (hasRefuse && has001) {
      verdictStatus = "verified";
      finalChoice = "refused";
      inDesktopRefuse = Boolean(v5.inDesktopRefuse);
      refuseStep = Number(v5.refuseStep || 2);
    } else if (hasRefuse && !has001) {
      verdictStatus = hasNormal ? "pending" : "none";
      finalChoice = null;
      inDesktopRefuse = false;
      refuseStep = 0;
    } else if (hasNormal) {
      verdictStatus = has001 ? "verified" : "pending";
    }

    const storedEndings = new Set(loadEndingsSeen());
    if (finalChoice === "signed") storedEndings.add("ending_true");
    else if (finalChoice === "refused") storedEndings.add("ending_refuse");
    const endingsArr = [...storedEndings];
    saveEndingsSeen(endingsArr);

    const hist = Array.isArray(v5.history) && v5.history.length
      ? v5.history.map((h) => normalizeHistoryEntry(h, homeEra))
      : base.history;

    const eraDiffConfirmed = Boolean(v5.eraDiffNoticed || homeEra === "2004");
    const visitedHomeEras = eraDiffConfirmed ? ["2003", "2004"] : [homeEra];
    const momNote042Seen = Boolean(
      visitedPages.includes("page_archive_duty") ||
      (Array.isArray(inspected.page_signbook_2314) && inspected.page_signbook_2314.includes("mirror"))
    );

    const migrated = {
      ...base,
      introSeen: Boolean(v5.introSeen),
      eraDiffConfirmed,
      visitedHomeEras,
      clueTipShown: Boolean(v5.clueTipShown),
      momNote042Seen,
      currentPage: (hasRefuse && !has001 && !unlockedPages.includes(v5.currentPage)) ? "page_home" : (v5.currentPage || CONFIG.meta.entry_page),
      homeEra,
      currentEra: (v5.currentPage === "page_home" ? homeEra : "2004"),
      history: hist,
      unlockedPages,
      visitedPages,
      collectedClues: Array.isArray(v5.collectedClues) ? v5.collectedClues : [],
      collectedMemories: Array.isArray(v5.collectedMemories) ? v5.collectedMemories : [],
      solvedPuzzles: Array.isArray(v5.solvedPuzzles) ? v5.solvedPuzzles : [],
      inspectedEvidence: inspected,
      verdictDraft: v5.verdictDraft && typeof v5.verdictDraft === "object"
        ? {
            answers: v5.verdictDraft.answers || {},
            evidences: v5.verdictDraft.evidences || {},
            signature: v5.verdictDraft.signature || ""
          }
        : base.verdictDraft,
      signature: typeof v5.signature === "string" ? v5.signature : "",
      verdictStatus,
      finalChoice,
      preChoiceSnapshot: null,
      endingsSeen: endingsArr,
      inDesktopRefuse,
      refuseStep,
      tickStartMs: Number(v5.tickStartMs || 0),
      sessionHistory: Array.isArray(v5.sessionHistory) && v5.sessionHistory.length ? v5.sessionHistory : base.sessionHistory,
      revealedHints: v5.revealedHints && typeof v5.revealedHints === "object" ? v5.revealedHints : {},
      muted: Boolean(v5.muted)
    };
    if (verdictStatus === "verified" && finalChoice !== null) {
      migrated.preChoiceSnapshot = {
        ...migrated,
        finalChoice: null,
        inDesktopRefuse: false,
        refuseStep: 0,
        preChoiceSnapshot: null
      };
    }
    return migrated;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const legacyRaw = localStorage.getItem(LEGACY_V5_KEY);
        if (legacyRaw) {
          const parsedV5 = JSON.parse(legacyRaw);
          const migrated = migrateFromV5(parsedV5);
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
          } catch (_) {
            // Ignore write errors
          }
          return migrated;
        }
        return defaultState();
      }
      const parsed = JSON.parse(raw);
      const base = defaultState();
      const homeEra = parsed.homeEra === "2004" ? "2004" : "2003";
      const endings = loadEndingsSeen();
      const mergedEndings = [...new Set([...endings, ...(Array.isArray(parsed.endingsSeen) ? parsed.endingsSeen.filter((id) => id === "ending_true" || id === "ending_refuse") : [])])];
      saveEndingsSeen(mergedEndings);
      return {
        ...base,
        ...parsed,
        homeEra,
        visitedHomeEras: Array.isArray(parsed.visitedHomeEras) && parsed.visitedHomeEras.length ? parsed.visitedHomeEras : [homeEra],
        unlockedPages: Array.isArray(parsed.unlockedPages) && parsed.unlockedPages.length ? parsed.unlockedPages : base.unlockedPages,
        visitedPages: Array.isArray(parsed.visitedPages) && parsed.visitedPages.length ? parsed.visitedPages : base.visitedPages,
        collectedClues: Array.isArray(parsed.collectedClues) ? parsed.collectedClues : [],
        solvedPuzzles: Array.isArray(parsed.solvedPuzzles) ? parsed.solvedPuzzles : [],
        inspectedEvidence: parsed.inspectedEvidence && typeof parsed.inspectedEvidence === "object" ? parsed.inspectedEvidence : {},
        verdictDraft: parsed.verdictDraft && typeof parsed.verdictDraft === "object"
          ? {
              answers: parsed.verdictDraft.answers || {},
              evidences: parsed.verdictDraft.evidences || {},
              signature: parsed.verdictDraft.signature || ""
            }
          : base.verdictDraft,
        history: Array.isArray(parsed.history) && parsed.history.length
          ? parsed.history.map((h) => normalizeHistoryEntry(h, homeEra))
          : base.history,
        revealedHints: parsed.revealedHints && typeof parsed.revealedHints === "object" ? parsed.revealedHints : {},
        signature: typeof parsed.signature === "string" ? parsed.signature : "",
        verdictStatus: ["none", "pending", "verified"].includes(parsed.verdictStatus) ? parsed.verdictStatus : "none",
        finalChoice: ["signed", "refused"].includes(parsed.finalChoice) ? parsed.finalChoice : null,
        preChoiceSnapshot: parsed.preChoiceSnapshot && typeof parsed.preChoiceSnapshot === "object" ? parsed.preChoiceSnapshot : null,
        endingsSeen: mergedEndings,
        collectedMemories: Array.isArray(parsed.collectedMemories) ? parsed.collectedMemories : [],
        inDesktopRefuse: Boolean(parsed.inDesktopRefuse),
        refuseStep: Number(parsed.refuseStep || 0),
        tickStartMs: Number(parsed.tickStartMs || 0),
        sessionHistory: Array.isArray(parsed.sessionHistory) ? parsed.sessionHistory : base.sessionHistory
      };
    } catch (_) {
      return defaultState();
    }
  }

  function saveState() {
    if (!STATE) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(STATE));
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function getPage(id) {
    return CONFIG.pages.find((p) => p.id === id) || CONFIG.pages[0];
  }

  function getClue(id) {
    return CONFIG.clues.find((c) => c.id === id);
  }

  function getPuzzle(id) {
    return CONFIG.puzzles.find((p) => p.id === id);
  }

  function isTrueEndingReady() {
    return Boolean(STATE && STATE.finalChoice === "signed" && STATE.unlockedPages.includes("page_archive_001"));
  }

  function checkMom042Trigger(pageId, mode = null) {
    if (!STATE || STATE.momNote042Seen) return;
    const hitDuty = pageId === "page_archive_duty";
    const hitSignbookMirror = pageId === "page_signbook_2314" && mode === "mirror";
    if (hitDuty || hitSignbookMirror) {
      STATE.momNote042Seen = true;
      saveState();
    }
  }

  function capturePreChoiceSnapshot() {
    if (!STATE || STATE.preChoiceSnapshot) return;
    const copy = JSON.parse(JSON.stringify(STATE));
    copy.preChoiceSnapshot = null;
    copy.finalChoice = null;
    copy.inDesktopRefuse = false;
    copy.refuseStep = 0;
    STATE.preChoiceSnapshot = copy;
    saveState();
  }

  function restorePreChoiceSnapshot() {
    if (!STATE || !STATE.preChoiceSnapshot) return;
    REFUSE_TIMERS.forEach((t) => clearTimeout(t));
    REFUSE_TIMERS = [];
    const snap = JSON.parse(JSON.stringify(STATE.preChoiceSnapshot));
    const currentEndings = loadEndingsSeen();
    STATE = {
      ...defaultState(),
      ...snap,
      verdictStatus: "verified",
      finalChoice: null,
      inDesktopRefuse: false,
      refuseStep: 0,
      endingsSeen: currentEndings,
      preChoiceSnapshot: JSON.parse(JSON.stringify(snap))
    };
    const desk = $("winDesktopLayer");
    if (desk) desk.hidden = true;
    if ($("btnTaskbarNote")) $("btnTaskbarNote").hidden = true;
    if ($("btnDesktopReset")) $("btnDesktopReset").hidden = true;
    if ($("btnTaskbarBrowser")) $("btnTaskbarBrowser").classList.add("active");
    const targetPid = STATE.unlockedPages.includes("page_archive_001") ? "page_archive_001" : "page_final_log";
    saveState();
    navigateTo(targetPid, true);
    const box = $("webVerdictBox");
    if (box) box.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function getVerifyCount() {
    if (!STATE) return 0;
    let c = 0;
    if (STATE.solvedPuzzles.includes("puz_search_duty")) c += 1;
    if (STATE.collectedClues.includes("clue_admin_id")) c += 1;
    if (STATE.solvedPuzzles.includes("puz_admin_login")) c += 1;
    if (STATE.solvedPuzzles.includes("puz_unlock_final")) c += 1;
    return c;
  }

  function recordEnding(endingId) {
    if (!STATE || (endingId !== "ending_true" && endingId !== "ending_refuse")) return;
    const merged = loadEndingsSeen();
    if (!merged.includes(endingId)) merged.push(endingId);
    saveEndingsSeen(merged);
    STATE.endingsSeen = merged;
    saveState();
  }

  function checkMemories() {
    if (!STATE || !CONFIG || !Array.isArray(CONFIG.memories)) return;
    if (!Array.isArray(STATE.collectedMemories)) STATE.collectedMemories = [];
    let added = false;
    for (const mem of CONFIG.memories) {
      if (STATE.collectedMemories.includes(mem.id)) continue;
      const trig = mem.trigger || {};
      let ok = false;
      if (trig.type === "puzzle") ok = STATE.solvedPuzzles.includes(trig.id);
      else if (trig.type === "page") ok = STATE.visitedPages.includes(trig.id);
      else if (trig.type === "inspected") ok = hasInspectedEvidence(trig.page, trig.mode);
      if (ok) {
        STATE.collectedMemories.push(mem.id);
        added = true;
      }
    }
    if (added) saveState();
  }

  function recordSessionVisit(title, url, pageId = null) {
    if (!STATE) return;
    if (!Array.isArray(STATE.sessionHistory)) STATE.sessionHistory = [];
    const clock = getProgressionClock().time;
    const entry = { time: `今晚 ${clock}`, title, url, page_id: pageId };
    const head = STATE.sessionHistory[0];
    if (!head || head.url !== url) {
      STATE.sessionHistory.unshift(entry);
      if (STATE.sessionHistory.length > 20) STATE.sessionHistory.length = 20;
      saveState();
    }
  }

  function recordInspectedEvidence(pageId, mode) {
    if (!STATE || !pageId || !mode) return;
    const list = Array.isArray(STATE.inspectedEvidence[pageId]) ? STATE.inspectedEvidence[pageId] : [];
    let changed = false;
    if (!list.includes(mode)) {
      list.push(mode);
      STATE.inspectedEvidence[pageId] = list;
      changed = true;
    }
    checkMom042Trigger(pageId, mode);
    if (changed) {
      saveState();
      checkMemories();
      renderWorkbench();
    }
  }

  function hasInspectedEvidence(pageId, mode) {
    const list = STATE && STATE.inspectedEvidence && STATE.inspectedEvidence[pageId];
    return Array.isArray(list) && list.includes(mode);
  }

  function getProgressionClock() {
    if (!STATE) return { time: "22:48", locked: false, ticking: false };
    const u = STATE.unlockedPages;
    if (STATE.finalChoice === "signed" || STATE.finalChoice === "refused") {
      return { time: STATE.finalChoice === "refused" && STATE.refuseStep >= 2 ? "23:15" : "23:14", locked: STATE.finalChoice === "signed", ticking: false };
    }
    const vCount = getVerifyCount();
    if (vCount >= 4) {
      if (!STATE.tickStartMs) {
        STATE.tickStartMs = Date.now();
        saveState();
      }
      const elapsedSec = Math.floor((Date.now() - STATE.tickStartMs) / 1000);
      const sec = Math.min(59, Math.max(0, elapsedSec));
      return { time: `23:13:${String(sec).padStart(2, "0")}`, locked: false, ticking: true };
    }
    if (u.includes("page_final_log") || u.includes("page_archive_001")) {
      return { time: "23:11", locked: false, ticking: false };
    }
    if (u.includes("page_admin_console") || u.includes("page_cs_chat")) {
      return { time: "23:09", locked: false, ticking: false };
    }
    if (u.includes("page_blueprint_1989") || u.includes("page_signbook_2314") || u.includes("page_archive_duty")) {
      return { time: "23:02", locked: false, ticking: false };
    }
    if (u.includes("page_bbs_cuiwei") || u.length >= 3) {
      return { time: "22:55", locked: false, ticking: false };
    }
    return { time: "22:48", locked: false, ticking: false };
  }

  function getDynamicMarqueeText() {
    if (STATE.finalChoice === "signed") {
      return "【系统通告】有 1 条返还记录更新，请于招领列表末尾核对。";
    }
    if (STATE.verdictStatus === "pending") {
      return "【系统通告】有 1 条返还记录更新，001 号冷备档案尚待调取。";
    }
    if (STATE.unlockedPages.includes("page_final_log")) {
      return "【维护员041】不要再往 042 的栏里签字。";
    }
    if (STATE.unlockedPages.includes("page_bbs_cuiwei")) {
      return "【维护员041】23:00 后切勿继续翻阅旧图纸与签收簿。立即离开。";
    }
    return "【系统通告】本站仅提供免费信息发布，谨防汇款诈骗。每晚 23:00 后部分历史条目只读。";
  }

  function applyTuningValues() {
    if (!STATE || !CONFIG) return;
    document.body.classList.remove("clue-mode-0", "clue-mode-1", "clue-mode-2");
    const mode = Math.max(0, Math.min(2, Math.round(Number(TUNING.clue_highlight_mode ?? 1))));
    document.body.classList.add(`clue-mode-${mode}`);
    document.documentElement.style.setProperty("--crt-opacity", String(Number(TUNING.crt_filter_opacity ?? 0.1)));
  }

  function clearToast() {
    const el = $("searchToast");
    clearTimeout(showToast._timer);
    if (el) {
      el.hidden = true;
      el.innerHTML = "";
    }
  }

  function showToast(msg, kind = "ok", action = null) {
    const el = $("searchToast");
    if (!el) return;
    let html = `<span>${escapeHtml(msg)}</span>`;
    if (action && action.page_id && STATE && STATE.unlockedPages.includes(action.page_id)) {
      html += `<button type="button" class="win-btn toast-nav-btn" data-nav-page="${escapeHtml(action.page_id)}">${escapeHtml(action.label || "前往查看")}</button>`;
    }
    el.innerHTML = html;
    el.className = `search-toast ${kind}`;
    el.hidden = false;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.hidden = true;
    }, 6200);
  }

  function captureCurrentScroll() {
    if (!STATE || !Array.isArray(STATE.history) || !STATE.history.length) return;
    const vp = $("portalViewport");
    const top = STATE.history[STATE.history.length - 1];
    if (top && typeof top === "object") {
      top.scrollTop = vp ? Number(vp.scrollTop || 0) : 0;
      top.era = STATE.currentPage === "page_home" ? STATE.homeEra : "2004";
    }
  }

  function collectClue(clueId, silent = false) {
    if (!clueId || !getClue(clueId)) return;
    if (!STATE.collectedClues.includes(clueId)) {
      STATE.collectedClues.push(clueId);
      saveState();
      if (!silent) {
        playBeep(660, 0.08, "triangle", 0.1);
        const clue = getClue(clueId);
        const extra = clue.clue_kind === "search"
          ? "，可填入顶部搜索框。"
          : "。";
        showToast(`已记下「${clue.label}」${extra}`, "ok");
      }
      checkMemories();
      renderAll();
    } else if (!silent) {
      const clue = getClue(clueId);
      showToast(`「${clue.label}」已经在随手记里。`, "warn");
    }
  }

  function unlockPage(pageId) {
    if (!pageId || !getPage(pageId)) return;
    if (!STATE.unlockedPages.includes(pageId)) {
      STATE.unlockedPages.push(pageId);
    }
  }

  function navigateTo(pageId, pushHistory = true, restoreEntry = null, navOpts = {}) {
    const page = getPage(pageId);
    if (!page) return;
    if (page.id === "page_ending_042" && !isTrueEndingReady()) {
      showToast("042 号回执尚未签发。", "warn");
      return;
    }
    if (pushHistory) {
      captureCurrentScroll();
    }
    clearToast();
    unlockPage(page.id);
    if (!STATE.visitedPages.includes(page.id)) {
      STATE.visitedPages.push(page.id);
    }
    if (restoreEntry && restoreEntry.era && page.id === "page_home") {
      STATE.homeEra = restoreEntry.era === "2004" ? "2004" : "2003";
    }
    STATE.currentPage = page.id;
    STATE.currentEra = page.id === "page_home" ? STATE.homeEra : "2004";
    if (pushHistory) {
      const last = STATE.history[STATE.history.length - 1];
      if (!last || last.pageId !== page.id) {
        STATE.history.push({ pageId: page.id, era: STATE.currentEra, scrollTop: 0 });
        FORWARD_STACK = [];
      }
    }
    checkMom042Trigger(page.id);
    checkMemories();
    recordSessionVisit(page.nav_label || page.title, page.url, page.id);
    closeSourceModal();
    saveState();
    playBeep(520, 0.05, "square", 0.05);
    renderAll();
    const vp = $("portalViewport");
    if (vp) {
      const targetScroll = restoreEntry ? Number(restoreEntry.scrollTop || 0) : 0;
      vp.scrollTop = targetScroll;
    }
    if (navOpts && navOpts.toast) {
      showToast(navOpts.toast.msg, navOpts.toast.kind || "ok", navOpts.toast.action || null);
    }
  }

  function tryOneClickClueOpen(clueId) {
    const pzId = ONE_CLICK_CLUE_PUZZLES[clueId];
    if (!pzId) return false;
    const pz = getPuzzle(pzId);
    if (!pz || !pz.target_page) return false;
    const prereqs = (pz.required_clues || []).filter((id) => id !== clueId);
    if (!prereqs.every((id) => STATE.collectedClues.includes(id))) {
      return false;
    }
    if (!STATE.collectedClues.includes(clueId)) {
      STATE.collectedClues.push(clueId);
    }
    if (!STATE.solvedPuzzles.includes(pz.id)) {
      STATE.solvedPuzzles.push(pz.id);
    }
    const target = getPage(pz.target_page);
    unlockPage(pz.target_page);
    checkMemories();
    saveState();
    playBeep(440, 0.08, "sine", 0.09);
    setTimeout(() => playBeep(660, 0.14, "sine", 0.09), 90);
    navigateTo(pz.target_page, true, null, {
      toast: { msg: `找到 1 条相关档案：${target.nav_label || target.title}。`, kind: "ok" }
    });
    return true;
  }

  function solvePuzzleAttempt(entryPoint, rawInput) {
    const norm = normalizeText(rawInput);
    if (!norm) {
      showToast("请输入关键词或编号后再提交。", "warn");
      return false;
    }

    const candidates = CONFIG.puzzles.filter((p) => (p.entry_point || "global_search") === entryPoint);
    for (const pz of candidates) {
      const validList = [...(pz.answers || []), ...(pz.aliases || [])].map(normalizeText);
      if (validList.includes(norm)) {
        if (!STATE.solvedPuzzles.includes(pz.id)) {
          STATE.solvedPuzzles.push(pz.id);
        }
        if (pz.id === "puz_admin_login") {
          collectClue("clue_admin_id", true);
          collectClue("clue_date_1011", true);
        }
        checkMemories();
        if (pz.id === "puz_cs_wake") {
          collectClue("clue_cs_mirror", true);
          saveState();
          showToast("收到冷备回复，通道口令 MIRROR_B2 已记下。", "warn");
          renderAll();
          return true;
        }
        const target = getPage(pz.target_page);
        unlockPage(pz.target_page);
        saveState();
        playBeep(440, 0.08, "sine", 0.09);
        setTimeout(() => playBeep(660, 0.14, "sine", 0.09), 90);
        navigateTo(pz.target_page, true, null, {
          toast: { msg: `找到 1 条相关档案：${target.nav_label || target.title}。`, kind: "ok" }
        });
        return true;
      }
    }

    // Check near misses (keep search input untouched)
    for (const pz of candidates) {
      const nm = pz.near_misses || {};
      for (const [k, tip] of Object.entries(nm)) {
        if (normalizeText(k) === norm || norm.includes(normalizeText(k))) {
          playBeep(240, 0.1, "sawtooth", 0.06);
          showToast(tip, "warn", pz.near_miss_nav || null);
          return false;
        }
      }
    }

    playBeep(190, 0.12, "sawtooth", 0.06);
    showToast(`找不到与「${rawInput.trim()}」相关的档案。`, "err");
    return false;
  }

  function renderClueSpan(clueId, displayText) {
    const collected = STATE.collectedClues.includes(clueId);
    const cls = collected ? "clue-word collected" : "clue-word";
    return `<span class="${cls}" data-clue-id="${escapeHtml(clueId)}" title="点击摘抄进线索本">${escapeHtml(displayText)}</span>`;
  }

  function decorateTextWithClues(text) {
    let html = escapeHtml(formatDynamicText(text));
    const rules = [
      { word: "翠微新村二区", id: "clue_cuiwei_b2" },
      { word: "翠微二区值班表", id: "clue_duty_sheet" },
      { word: "传达室签收簿", id: "clue_signbook" },
      { word: "1989城建简图", id: "clue_blueprint_1989" },
      { word: "1011", id: "clue_date_1011" },
      { word: "NIGHT_2314", id: "clue_source_token" },
      { word: "MIRROR_B2", id: "clue_cs_mirror" },
      { word: "周小舟", id: "clue_alumni_gap" }
    ];
    for (const r of rules) {
      if (html.includes(r.word)) {
        html = html.split(r.word).join(renderClueSpan(r.id, r.word));
      }
    }
    return html;
  }

  function linkClassForPage(pageId) {
    const motherVisited = ["page_badge_041", "page_umbrella_red", "page_alumni_1990"];
    const visited = (STATE && STATE.visitedPages && STATE.visitedPages.includes(pageId)) || motherVisited.includes(pageId);
    return visited ? "retro-link is-visited" : "retro-link";
  }

  function renderPortalHeader(page) {
    const theme = (page && page.site_theme) || "portal";
    if (theme === "bbs") {
      return `
        <div class="site-header-bbs">
          <span><b>临江社区论坛</b> · 邻里杂谈版（只读历史锁帖）</span>
          <span class="mono-text">bbs.ljinfo.net.cn</span>
        </div>
      `;
    }
    if (theme === "alumni") {
      return `
        <div class="site-header-alumni">
          <span><b>临江校友录</b> · 临江二小 1989 级三班留言板</span>
          <span class="mono-text">school.ljinfo.net.cn</span>
        </div>
      `;
    }
    if (theme === "internal") {
      return `
        <div class="site-header-internal">
          <span>[INTERNAL AUDIT // 2003 OFFLINE SNAPSHOT]</span>
          <span>lost.ljinfo.net.cn</span>
        </div>
      `;
    }
    if (theme === "bus" || theme === "archive") {
      return `
        <div class="site-header-archive">
          <span><b>临江市政与城建档案快照</b> · 公用服务历史记录</span>
          <span class="mono-text">共用归档（原始年份：2003年）</span>
        </div>
      `;
    }

    const isHome = !page || page.id === "page_home";
    const snapText = isHome
      ? `当前快照：${escapeHtml(STATE.homeEra)}年存档`
      : "共用详情 · 原始登记于 2003年";
    const showMarquee = !(page && page.hide_marquee);
    return `
      <div class="port-top-channels">
        <div class="port-channel-links">
          <span>临江信息港</span> |
          <span>房屋租售</span> |
          <span>求职招聘</span> |
          <span>二手市场</span> |
          <span class="ch-active">失物招领</span> |
          <span>寻人启事</span> |
          <span>社区论坛</span>
        </div>
        <div>设为首页 | 加入收藏 | 联系网管</div>
      </div>
      <div class="port-banner">
        <h1>临江信息港 · 失物招领频道</h1>
        <span class="port-banner-sub">lost.ljinfo.net.cn · 市民免费便民服务</span>
      </div>
      <div class="port-subcats">
        <span><b>全部信息</b></span>
        <span>证件票据</span>
        <span>BP机/小灵通</span>
        <span>钱包箱包</span>
        <span>钥匙杂物</span>
        <span style="margin-left:auto;color:#444;">${snapText}</span>
      </div>
      ${showMarquee ? `
      <div class="port-marquee-box">
        <span class="port-marquee-track">${escapeHtml(getDynamicMarqueeText())}</span>
      </div>` : ""}
    `;
  }

  function renderHomePage(page) {
    const era = STATE.homeEra;
    const rows = (page.listings_by_era && page.listings_by_era[era]) || [];
    const visitorCount = String((CONFIG.meta.visitor_count_base || 4702) + (STATE.verdictSolved ? 1 : 0)).padStart(6, "0");
    const { today } = getLocalDateParts();

    let rowsHtml = rows.map((r) => {
      const trCls = r.is_diff ? "diff-row" : "";
      const typeCls = r.type === "寻物" ? "tag-type lost" : "tag-type";
      let titleCell = escapeHtml(r.title);
      if (r.target_page) {
        titleCell = `<button type="button" class="${linkClassForPage(r.target_page)}" data-nav-page="${escapeHtml(r.target_page)}">${escapeHtml(r.title)}</button>`;
      } else if (r.clue_id) {
        titleCell = renderClueSpan(r.clue_id, r.title);
      }
      if (r.has_photo) titleCell += `<span class="tag-photo">[附图]</span>`;
      if (r.is_new) titleCell += `<span class="tag-new">NEW</span>`;

      const locCell = r.location.includes("翠微新村二区")
        ? decorateTextWithClues(r.location)
        : escapeHtml(r.location);
      const statusText = r.target_page === "page_umbrella_red" ? getUmbrellaDynamicStatus() : r.status;

      return `
        <tr class="${trCls}">
          <td><span class="${typeCls}">[${escapeHtml(r.type)}]</span></td>
          <td>${titleCell}</td>
          <td>${locCell}</td>
          <td>${escapeHtml(r.date)}</td>
          <td>${escapeHtml(statusText)}</td>
        </tr>
      `;
    }).join("");

    if (STATE.finalChoice === "signed") {
      rowsHtml += `
        <tr>
          <td><span class="tag-type">[招领]</span></td>
          <td><button type="button" class="${linkClassForPage("page_ending_042")}" data-nav-page="page_ending_042">编号 042 · 陈默 个人返还回执</button></td>
          <td>翠微新村二区 7号楼地下二层</td>
          <td>${escapeHtml(today)}</td>
          <td>已签收</td>
        </tr>
      `;
    } else if (STATE.verdictStatus === "pending") {
      rowsHtml += `
        <tr>
          <td><span class="tag-type">[招领]</span></td>
          <td>编号 042 · 旧式铁皮铅笔盒，内夹半张户籍迁移存根</td>
          <td>翠微新村二区 7号楼地下二层</td>
          <td>${escapeHtml(today)}</td>
          <td>待核验001</td>
        </tr>
      `;
    }

    const vCount = getVerifyCount();
    const todayRegs = (CONFIG.today_registrations || []).filter((tr) => tr.lock <= vCount);
    const todayRegHtml = todayRegs.length
      ? `<div class="today-reg-panel">
          <div class="today-reg-head">今日系统补充登记</div>
          <table class="today-reg-table">
            <thead>
              <tr><th>编号</th><th>写入时间</th><th>物品特征</th><th>状态</th></tr>
            </thead>
            <tbody>
              ${todayRegs.map((tr) => `
                <tr>
                  <td class="mono-text">${escapeHtml(tr.code)}</td>
                  <td class="mono-text">${escapeHtml(formatDynamicText(tr.time))}</td>
                  <td>${escapeHtml(tr.item)}</td>
                  <td class="${tr.lock >= 4 ? "today-reg-status-alert" : ""}">${escapeHtml(tr.status)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>`
      : "";

    return `
      ${renderPortalHeader(page)}
      ${renderWebVerdictBanner(page)}
      <div class="port-layout-table">
        <div>
          <div class="port-side-box">
            <div class="port-box-head">【维护与系统公告】</div>
            <div class="port-box-body">
              ${decorateTextWithClues(page.body_by_era[era] || "")}
              ${renderVoiceNotes(page)}
            </div>
          </div>
          <div class="port-side-box">
            <div class="port-box-head">【访客统计】</div>
            <div class="port-box-body" style="text-align:center;">
              <div style="margin-bottom:4px;">您是本站第</div>
              <div class="lcd-counter" id="lcdCounter">${visitorCount}</div>
              <div style="margin-top:4px;">位访问市民</div>
            </div>
          </div>
          <div class="port-side-box">
            <div class="port-box-head">【友情链接】</div>
            <div class="port-box-body">
              <ul class="port-links-list">
                <li>临江热线 169</li>
                <li><button type="button" class="${linkClassForPage("page_bus_14")}" data-nav-page="page_bus_14">临江公交时刻查询</button></li>
                <li><button type="button" class="${linkClassForPage("page_alumni_1990")}" data-nav-page="page_alumni_1990">临江1989级校友录</button></li>
                <li>市便民服务黄页</li>
              </ul>
            </div>
          </div>
        </div>
        <div>
          <div class="port-side-box" style="margin-bottom:0;">
            <div class="port-box-head">最新失物招领一览（点击带 [附图] 条目可查看详情）</div>
            <div class="retro-table-wrap">
              <table class="retro-table">
                <thead>
                  <tr>
                    <th style="width:58px;">类型</th>
                    <th>物品信息</th>
                    <th style="width:150px;">拾获/丢失地点</th>
                    <th style="width:82px;">日期</th>
                    <th style="width:76px;">状态</th>
                  </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>
            ${todayRegHtml}
          </div>
        </div>
      </div>
    `;
  }

  function renderRecordSheetPage(page) {
    const isReceipt = page.id === "page_ending_042";
    const rowsHtml = page.detail_fields.map((f) => {
      let rawVal = f.value;
      if (page.id === "page_umbrella_red" && f.label === "当前状态") {
        rawVal = getUmbrellaDynamicStatus();
      }
      const valHtml = page.no_clue_highlight
        ? escapeHtml(formatDynamicText(rawVal))
        : decorateTextWithClues(rawVal);
      const tdCls = f.mono ? "mono-text" : "";
      return `
        <tr>
          <th>${escapeHtml(f.label)}</th>
          <td class="${tdCls}">${valHtml}</td>
        </tr>
      `;
    }).join("");

    let evidenceHtml = "";
    if (page.evidence) {
      evidenceHtml = `
        <div class="record-evidence-strip">
          <div class="evidence-preview-box" id="openEvidenceBtn" tabindex="0" role="button">
            <img src="${escapeHtml(page.evidence.image)}" alt="${escapeHtml(page.title)}" />
            <div class="evidence-preview-cap">[点击打开证物原件]</div>
          </div>
        </div>
      `;
    }

    const printBtnHtml = page.is_printable
      ? `<button type="button" class="win-btn" id="btnPrintReceipt">打印回执</button>`
      : "";

    if (isReceipt) {
      const { todayCompact } = getLocalDateParts();
      return `
        <div class="detail-channel-bar">
          <span class="detail-channel-name">临江信息港 · 失物招领频道</span>
          <span class="detail-channel-host">lost.ljinfo.net.cn</span>
        </div>
        <div class="record-nav-strip">
          <span>查询结果 · 编号 LF-${escapeHtml(todayCompact)}-042</span>
          <button type="button" class="${linkClassForPage("page_home")}" data-nav-page="page_home">返回失物招领首页</button>
        </div>
        <h2 class="record-page-title">${escapeHtml(page.title)}</h2>
        <div class="receipt-query-meta">${escapeHtml(formatDynamicText((page.body_by_era && page.body_by_era["2004"]) || ""))}</div>
        <table class="record-table receipt-query-table">
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="record-actions">
          ${printBtnHtml}
          <button type="button" class="retro-link" data-nav-page="page_home">返回失物招领首页</button>
        </div>
      `;
    }

    return `
      <div class="detail-channel-bar">
        <span class="detail-channel-name">临江信息港 · 失物招领频道</span>
        <span class="detail-channel-host">lost.ljinfo.net.cn · 共用详情，原始登记于 2003 年</span>
      </div>
      ${renderWebVerdictBanner(page)}
      <div class="record-nav-strip">
        <span>当前位置：失物招领 &gt; 详情页</span>
        <button type="button" class="${linkClassForPage("page_home")}" data-nav-page="page_home">返回招领首页</button>
      </div>
      <h2 class="record-page-title">${escapeHtml(page.title)}</h2>
      <table class="record-table">
        <tbody>${rowsHtml}</tbody>
      </table>
      ${renderVoiceNotes(page)}
      ${evidenceHtml}
      <div class="record-actions">
        ${printBtnHtml}
        <button type="button" class="win-btn" data-nav-page="page_home">返回招领首页</button>
      </div>
    `;
  }

  function renderSubPage(page) {
    if (Array.isArray(page.detail_fields) && page.detail_fields.length) {
      return renderRecordSheetPage(page);
    }

    let extraHtml = "";

    if (page.evidence) {
      extraHtml += `
        <div style="margin-top:10px;">
          <div class="evidence-preview-box" id="openEvidenceBtn" tabindex="0" role="button">
            <img src="${escapeHtml(page.evidence.image)}" alt="${escapeHtml(page.title)}" />
            <div class="evidence-preview-cap">[点击打开证物原件]</div>
          </div>
        </div>
      `;
    }

    if (Array.isArray(page.posts)) {
      const bbsGoneActive = page.id === "page_bbs_cuiwei" &&
        (STATE.unlockedPages.includes("page_archive_duty") || STATE.unlockedPages.includes("page_final_log"));
      const lock3Solved = STATE.solvedPuzzles.includes("puz_admin_login");

      extraHtml += page.posts.map((post, idx) => {
        const rawText = (lock3Solved && post.content_after_lock3) ? post.content_after_lock3 : post.content;
        const bodyHtml = decorateTextWithClues(rawText);
        const goneTag = (bbsGoneActive && idx < 3)
          ? ` <span class="bbs-author-gone">[已领]</span>`
          : "";
        if (post.floor === "锁帖线") {
          return `<div class="post-card bbs-post role-lock">—— ${escapeHtml(post.time)} · ${escapeHtml(post.content)} ——</div>`;
        }
        const roleCls = post.role ? ` role-${escapeHtml(post.role)}` : "";
        const authorHtml = (post.clue_id && post.clue_id === "clue_alumni_gap")
          ? renderClueSpan(post.clue_id, post.author)
          : escapeHtml(post.author);
        const photoHtml = post.photo_url
          ? `<div class="alumni-photo-wrap">
               <button type="button" class="alumni-photo-thumb" data-open-photo-url="${escapeHtml(post.photo_url)}" data-open-photo-cap="${escapeHtml(post.photo_caption || "")}" title="点击放大查看照片">
                 <img src="${escapeHtml(post.photo_url)}" alt="${escapeHtml(post.photo_caption || "班级合影")}" />
                 <div class="alumni-photo-cap">[放大看图] ${escapeHtml(post.photo_caption || "")}</div>
               </button>
             </div>`
          : "";
        return `
          <div class="bbs-post post-card${roleCls}">
            <div class="bbs-post-head">
              <span><b>${escapeHtml(post.floor)}</b> · 发帖人：${authorHtml}${goneTag}</span>
              <span>${escapeHtml(post.time)}</span>
            </div>
            <div class="bbs-post-body">${bodyHtml}</div>
            ${photoHtml}
          </div>
        `;
      }).join("");
    }

    if (page.has_cipher_verifier) {
      const solvedId = STATE.collectedClues.includes("clue_admin_id");
      const dutyUnlocked = STATE.unlockedPages.includes("page_archive_duty");
      extraHtml += `
        <div class="cipher-verify-box">
          <div style="font-size:12px;margin-bottom:5px;color:#003366;">
            <b>四位维护工号记录</b>：可记下后去值班表审核终端输入，也可在此先核对。
          </div>
          ${solvedId
            ? `<div style="font-size:12px;color:#0b5a0b;"><b>已记入随手记：0214</b>${dutyUnlocked ? ` · <button type="button" class="${linkClassForPage("page_archive_duty")}" data-nav-page="page_archive_duty">[前往翠微二区值班表]</button>` : ""}</div>`
            : `<form id="cipherVerifyForm" class="cipher-verify-form" autocomplete="off">
                 <input id="cipherVerifyInput" class="retro-input" type="text" maxlength="4" placeholder="输入4位维护工号" style="width:130px;" />
                 <button type="submit" class="win-btn win-btn-primary">校验并记入随手记</button>
               </form>`
          }
        </div>
      `;
    }

    if (Array.isArray(page.duty_rows)) {
      const trs = page.duty_rows.map((r) => `
        <tr>
          <td class="mono-text">${escapeHtml(r.seq || r.no || "")}</td>
          <td class="mono-text">${escapeHtml(r.date || "")}${r.time ? " " + escapeHtml(r.time) : ""}</td>
          <td>${escapeHtml(r.item)}</td>
          <td>${decorateTextWithClues(r.note || r.claimer || "")}</td>
        </tr>
      `).join("");
      extraHtml += `
        <div class="retro-table-wrap" style="margin-top:8px;">
          <table class="retro-table">
            <thead>
              <tr><th>编号</th><th>自动写入时间</th><th>物品</th><th>当前状态</th></tr>
            </thead>
            <tbody>${trs}</tbody>
          </table>
        </div>
      `;
    }

    if (page.has_admin_login_entry) {
      const forumUnlocked = STATE.unlockedPages.includes("page_bbs_cuiwei");
      const forumNavHtml = forumUnlocked
        ? `<button type="button" class="${linkClassForPage("page_bbs_cuiwei")}" data-nav-page="page_bbs_cuiwei">[前往社区论坛]</button>`
        : `<button type="button" class="retro-link" id="btnGuideToForum">[先去寻找社区论坛]</button>`;

      extraHtml += `
        <div class="admin-login-box">
          <h3>信息港旧后台审核终端</h3>
          <form id="adminLoginForm" class="admin-dual-grid" autocomplete="off">
            <div class="admin-field-row">
              <label for="adminIdInput">四位维护工号：</label>
              <input id="adminIdInput" class="retro-input mono-text" type="text" maxlength="4" placeholder="4位数字" style="width:92px;" />
              <span class="admin-field-src">${forumNavHtml}</span>
            </div>
            <div class="admin-field-row">
              <label for="adminDateInput">四位入库月日：</label>
              <input id="adminDateInput" class="retro-input mono-text" type="text" maxlength="4" placeholder="如：1231" style="width:92px;" />
            </div>
            <div style="margin-top:2px;">
              <button type="submit" class="win-btn win-btn-primary">登录旧后台</button>
            </div>
          </form>
        </div>
      `;
    }

    if (page.has_cs_chat_link) {
      extraHtml += `
        <div class="admin-cs-entry">
          历史服务残留入口：<button type="button" class="${linkClassForPage("page_cs_chat")}" data-nav-page="page_cs_chat">[进入 2003 内部值班留言箱]</button>
        </div>
      `;
    }

    if (page.has_cs_chat_ui) {
      const woken = STATE.solvedPuzzles.includes("puz_cs_wake");
      const msgHtml = woken
        ? `
          <div class="cs-msg-sys">[系统] 端口已响应三位工作证编号 041。</div>
          <div class="cs-msg-b2"><b>[招领处]</b>：您好，042 号陈默先生。您的物品已找到。请在搜索框输入 ${renderClueSpan("clue_cs_mirror", "MIRROR_B2")}，查看原始登记。感谢您的耐心等待。</div>
        `
        : `
          <div class="cs-msg-sys">[系统] 端口待机中 · 最后登记：2003-10-11 23:09。</div>
          <div class="cs-msg-sys">[招领处]：请输入维护员的三位工作证编号调取冷备回复。</div>
        `;

      extraHtml += `
        <div class="cs-chat-box">
          <div class="cs-chat-log">${msgHtml}</div>
          ${woken
            ? `<div style="font-size:12px;color:#003399;">冷备校验口令 <b>MIRROR_B2</b> 已记入随手记，可填入顶部搜索框检索。</div>`
            : `<form id="csChatForm" class="cs-chat-form" autocomplete="off">
                 <label for="csChatInput">三位工作证编号：</label>
                 <input id="csChatInput" class="retro-input mono-text" type="text" maxlength="16" placeholder="3位数字" style="width:110px;" />
                 <button type="submit" class="win-btn win-btn-primary">发送编号</button>
               </form>`
          }
        </div>
      `;
    }

    if (page.id === "page_final_log" || page.id === "page_archive_001") {
      extraHtml += renderWebVerdictSection();
    }

    const bodyClass = page.id === "page_admin_console"
      ? "terminal-log"
      : (page.id === "page_final_log" ? "final-letter" : "detail-body");

    return `
      ${renderPortalHeader(page)}
      ${renderWebVerdictBanner(page)}
      <div class="subpage-bar">
        <span>当前位置：失物招领频道 &gt; <b>${escapeHtml(page.title)}</b></span>
        <button type="button" class="win-btn" data-nav-page="page_home">返回招领首页（${escapeHtml(STATE.homeEra)}年）</button>
      </div>
      <div class="detail-card">
        <h2 class="detail-title">${escapeHtml(page.title)}</h2>
        <div class="${bodyClass}">${decorateTextWithClues(page.body_by_era["2004"] || "")}</div>
        ${renderVoiceNotes(page)}
        ${extraHtml}
      </div>
    `;
  }

  function pickContextualHintPuzzle() {
    const solved = (id) => STATE.solvedPuzzles.includes(id);
    const unlocked = (pid) => STATE.unlockedPages.includes(pid);
    const hasClue = (cid) => STATE.collectedClues.includes(cid);
    const cur = STATE.currentPage;

    // 1. Prioritize exact puzzle tied to current page
    if (cur === "page_archive_duty" && !solved("puz_admin_login")) return getPuzzle("puz_admin_login");
    if (cur === "page_cs_chat" && !solved("puz_cs_wake")) return getPuzzle("puz_cs_wake");
    if (cur === "page_admin_console" && !solved("puz_unlock_final")) return getPuzzle("puz_unlock_final");
    if (cur === "page_bbs_cuiwei" && !solved("puz_search_blueprint")) return getPuzzle("puz_search_blueprint");
    if (cur === "page_bus_14" && !solved("puz_search_signbook")) return getPuzzle("puz_search_signbook");
    if (cur === "page_badge_041" && !solved("puz_search_duty")) return getPuzzle("puz_search_duty");
    if (cur === "page_home" && !solved("puz_search_cuiwei")) return getPuzzle("puz_search_cuiwei");

    // 2. Prioritize an unsolved puzzle whose prerequisites are already available
    if (unlocked("page_archive_duty") && !solved("puz_admin_login")) return getPuzzle("puz_admin_login");
    if (unlocked("page_admin_console") && !solved("puz_unlock_final")) return getPuzzle("puz_unlock_final");
    if (unlocked("page_cs_chat") && !solved("puz_cs_wake")) return getPuzzle("puz_cs_wake");

    for (const pz of CONFIG.puzzles) {
      if (solved(pz.id)) continue;
      const reqs = pz.required_clues || [];
      if (reqs.length && reqs.every(hasClue)) return pz;
    }

    // 3. Fall back to any remaining unsolved puzzle
    return CONFIG.puzzles.find((pz) => !solved(pz.id)) || null;
  }

  function renderWebVerdictBanner(page) {
    if (!STATE || !STATE.unlockedPages.includes("page_final_log")) return "";
    if (!page || ["page_final_log", "page_archive_001", "page_ending_042"].includes(page.id)) return "";
    if (STATE.finalChoice === "signed" || STATE.finalChoice === "refused") return "";
    const targetPid = STATE.unlockedPages.includes("page_archive_001") ? "page_archive_001" : "page_final_log";
    return `
      <div class="web-verdict-banner">
        <span>【招领处】第 042 号核验单已入列。</span>
        <button type="button" class="win-btn win-btn-primary" data-open-web-verdict="${escapeHtml(targetPid)}">前往查看</button>
      </div>
    `;
  }

  function renderWebVerdictSection() {
    const has001 = STATE.unlockedPages.includes("page_archive_001");
    const endTrue = (CONFIG.endings || []).find((e) => e.id === "ending_true") || {};
    const endRefuse = (CONFIG.endings || []).find((e) => e.id === "ending_refuse") || {};
    const questions = Array.isArray(CONFIG.verdict_questions) ? CONFIG.verdict_questions : [];

    if (STATE.verdictStatus === "pending" && has001 && !STATE.finalChoice) {
      STATE.verdictStatus = "verified";
      capturePreChoiceSnapshot();
      saveState();
    }

    const endCount = (STATE.endingsSeen || []).length;
    const rebranchHtml = STATE.preChoiceSnapshot
      ? `<button type="button" class="win-btn" id="btnRestorePreChoice">从签收前重来</button>`
      : "";

    if (STATE.finalChoice === "signed") {
      return `
        <div class="web-verdict-box" id="webVerdictBox">
          <div class="web-verdict-head">
            <span>【招领处】第 042 号认领核验</span>
            <span style="font-family:monospace;font-size:11.5px;">STATUS: ${escapeHtml(endTrue.title || "已签收")}</span>
          </div>
          <div class="verdict-report">
            <b>${escapeHtml(endTrue.title || "已签收")}</b>\n\n${escapeHtml(formatDynamicText(endTrue.epilogue || ""))}
          </div>
          <div class="endings-badge-bar">已达成结局：<b>${endCount} / 2</b></div>
          <div class="verdict-rebranch-row">
            <button type="button" class="retro-link" data-nav-page="page_ending_042">查看 042 号返还回执</button>
            <button type="button" class="win-btn win-btn-primary" data-nav-page="page_home">返回招领首页</button>
            ${rebranchHtml}
          </div>
        </div>
      `;
    }

    if (STATE.finalChoice === "refused") {
      return `
        <div class="web-verdict-box" id="webVerdictBox">
          <div class="web-verdict-head">
            <span>【招领处】第 042 号认领核验</span>
            <span style="font-family:monospace;font-size:11.5px;">STATUS: ${escapeHtml(endRefuse.title || "未签收")}</span>
          </div>
          <div class="verdict-report">
            <b>${escapeHtml(endRefuse.title || "未签收")}</b>\n\n${escapeHtml(formatDynamicText(endRefuse.epilogue || ""))}
          </div>
          <div class="endings-badge-bar">已达成结局：<b>${endCount} / 2</b></div>
          <div class="verdict-rebranch-row">
            <button type="button" class="win-btn win-btn-primary" data-nav-page="page_home">返回招领首页</button>
            ${rebranchHtml}
          </div>
        </div>
      `;
    }

    if (STATE.verdictStatus === "verified" && has001) {
      capturePreChoiceSnapshot();
      const sf = endTrue.signature_field || { label: "本人签收", placeholder: "写下你的名字" };
      const draftSig = (STATE.verdictDraft && STATE.verdictDraft.signature) || "";
      return `
        <div class="web-verdict-box" id="webVerdictBox">
          <div class="web-verdict-head">
            <span>【招领处】第 042 号本人签收确认</span>
            <span style="font-family:monospace;font-size:11.5px;">QUEUE: 41/42 -&gt; 042</span>
          </div>
          <form id="verdictSignForm">
            <div class="wb-item-desc" style="margin-bottom:8px;">前 41 条记录与 001 号冷备移交单均已核对完成。请填写本人姓名完成签收，或关闭本次认领窗口。</div>
            <div class="verdict-sig-row">
              <label for="verdictSignatureInput"><b>${escapeHtml(sf.label || "本人签收")}：</b></label>
              <input id="verdictSignatureInput" class="verdict-sig-input" type="text" value="${escapeHtml(draftSig)}" placeholder="${escapeHtml(sf.placeholder || "写下你的名字")}" autocomplete="off" />
            </div>
            ${endCount ? `<div class="endings-badge-bar">已达成结局：<b>${endCount} / 2</b></div>` : ""}
            <div class="verdict-choice-actions">
              <button type="submit" class="win-btn win-btn-primary">签名提交</button>
              <button type="button" class="win-btn win-btn-muted" id="btnRefuseSign">关掉窗口，不签</button>
            </div>
          </form>
        </div>
      `;
    }

    if (STATE.verdictStatus === "pending" && !has001) {
      const pMeta = CONFIG.verdict_meta || {};
      return `
        <div class="web-verdict-box" id="webVerdictBox">
          <div class="web-verdict-head">
            <span>【招领处】第 042 号认领核验状态</span>
            <span style="font-family:monospace;font-size:11.5px;">STATUS: ${escapeHtml(pMeta.pending_title || "待核验")}</span>
          </div>
          <div class="verdict-report">
            <b>${escapeHtml(pMeta.pending_title || "待核验")}</b>\n\n${escapeHtml(formatDynamicText(pMeta.pending_epilogue || "前 41 条已核验，001 号冷备档案尚未调取。"))}
          </div>
          ${endCount ? `<div class="endings-badge-bar">已达成结局：<b>${endCount} / 2</b></div>` : ""}
          <div style="margin-top:8px;">
            <button type="button" class="win-btn win-btn-primary" data-nav-page="page_home">返回招领首页</button>
          </div>
        </div>
      `;
    }

    const draft = STATE.verdictDraft || { answers: {}, evidences: {}, signature: "" };
    const qHtml = questions.map((q, idx) => {
      const savedAns = draft.answers ? draft.answers[String(idx)] : undefined;
      const savedEv = draft.evidences ? (draft.evidences[String(idx)] || "") : "";
      const ev = q.required_evidence;
      const evHtml = ev
        ? `<div class="verdict-evidence-wrap">
             <span>引用支撑档案：</span>
             <select class="verdict-select" name="ve_${idx}" data-vq-ev="${idx}">
               ${ev.choices.map((ch) => `
                 <option value="${escapeHtml(ch.id)}" ${savedEv === ch.id ? "selected" : ""}>${escapeHtml(ch.label)}</option>
               `).join("")}
             </select>
           </div>`
        : "";

      return `
        <div class="verdict-q">
          <div><b>${idx + 1}. ${escapeHtml(q.question)}</b></div>
          ${q.options.map((opt, oi) => `
            <label><input type="radio" name="vq_${idx}" data-vq-ans="${idx}" value="${oi}" ${String(savedAns) === String(oi) ? "checked" : ""} /> ${escapeHtml(opt)}</label>
          `).join("")}
          ${evHtml}
        </div>
      `;
    }).join("");

    return `
      <div class="web-verdict-box" id="webVerdictBox">
        <div class="web-verdict-head">
          <span>【招领处】第 042 号认领核验表</span>
          <span style="font-family:monospace;font-size:11.5px;">QUEUE: 41/42 -&gt; 042</span>
        </div>
        <form id="verdictForm">
          <div class="wb-item-desc" style="margin-bottom:8px;">请核对以下 2 项档案事实并引用支撑证据：</div>
          ${qHtml}
          ${endCount ? `<div class="endings-badge-bar">已达成结局：<b>${endCount} / 2</b></div>` : ""}
          <div style="margin-top:8px;">
            <button type="submit" class="win-btn win-btn-primary">提交核验</button>
          </div>
        </form>
      </div>
    `;
  }

  function formatClueHandHtml(clue) {
    const rawText = clue.hand_note || clue.summary || clue.label;
    const escaped = escapeHtml(rawText);
    const labelEsc = escapeHtml(clue.label);
    const isCode = clue.clue_kind === "admin_id" || clue.clue_kind === "admin_date" || /^[A-Z0-9_]+$/.test(clue.label);
    const btnCls = isCode ? "hw-code-btn" : "hw-clue-btn";
    let btnHtml = "";
    if (clue.clue_kind === "search") {
      btnHtml = `<button type="button" class="${btnCls}" data-fill-search="${escapeHtml(clue.label)}" title="点击填入顶部搜索框">${labelEsc}</button>`;
    } else if (clue.clue_kind === "admin_id" || clue.clue_kind === "admin_date") {
      btnHtml = `<button type="button" class="${btnCls}" data-fill-admin="${escapeHtml(clue.clue_kind)}" data-fill-val="${escapeHtml(clue.label)}" title="点击填入后台审核表">${labelEsc}</button>`;
    } else {
      btnHtml = `<span class="${btnCls}">${labelEsc}</span>`;
    }
    if (escaped.includes(labelEsc)) {
      return escaped.replace(labelEsc, btnHtml);
    }
    return `${escaped} ${btnHtml}`;
  }

  function isScrapItemUnlocked(item) {
    if (!item || !item.trigger || !STATE) return false;
    const t = item.trigger;
    if (t.type === "initial") return true;
    if (t.type === "inspected") return hasInspectedEvidence(t.page, t.mode);
    if (t.type === "ending") {
      if (t.id === "ending_true") return STATE.finalChoice === "signed";
      if (t.id === "ending_refuse") return STATE.finalChoice === "refused";
      return false;
    }
    return false;
  }

  function renderScrapCardHtml(item, tiltRight = false) {
    const tiltCls = tiltRight ? "tilt-r" : "tilt-l";
    const clickAttrs = item.page_id
      ? `data-open-evidence-page="${escapeHtml(item.page_id)}" data-open-evidence-mode="${escapeHtml(item.mode || "front")}"`
      : `data-open-scrap-id="${escapeHtml(item.id)}"`;
    return `
      <button type="button" class="scrap-photo-card ${tiltCls}" ${clickAttrs} title="点击放大查看">
        <div class="tape tape-top"></div>
        <img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.title)}" />
        <div class="scrap-photo-cap">${escapeHtml(item.title)}</div>
      </button>
    `;
  }

  function evaluateCondition(cond) {
    if (!cond || !STATE) return false;
    if (cond.type === "initial") return true;
    if (cond.type === "era_diff") return Boolean(STATE.eraDiffConfirmed);
    if (cond.type === "unlocked") return STATE.unlockedPages.includes(cond.page);
    if (cond.type === "inspected") return hasInspectedEvidence(cond.page, cond.mode);
    if (cond.type === "final_choice") return STATE.finalChoice === cond.value;
    if (cond.type === "never") return false;
    if (cond.type === "any" && Array.isArray(cond.conditions)) {
      return cond.conditions.some(evaluateCondition);
    }
    return false;
  }

  function buildInlineHintHtml() {
    if (!STATE.hintExpanded) return "";
    const nextPz = pickContextualHintPuzzle();
    if (!nextPz) {
      return `
        <div class="hw-hint-inline">
          该查的页面都翻到了，现在可以去核验栏完成核对与选择。
        </div>
      `;
    }
    const level = Number(STATE.revealedHints[nextPz.id] || 0);
    const hints = nextPz.hints || [];
    let stepsHtml = "";
    for (let i = 0; i < Math.min(level, hints.length); i++) {
      stepsHtml += `<div>${i + 1}、${escapeHtml(hints[i])}</div>`;
    }
    const canMore = level < hints.length;
    const cooldownMs = Math.max(0, Number(TUNING.hint_cooldown_sec || 0)) * 1000;
    const waitSec = (level > 0 && STATE.lastHintTimeMs)
      ? Math.max(0, Math.ceil((STATE.lastHintTimeMs + cooldownMs - Date.now()) / 1000))
      : 0;
    let actionHtml = "";
    if (!canMore) {
      actionHtml = `<span style="font-size:12px;color:#5a4d12;">这一步能想到的都写在这儿了。</span>`;
    } else if (waitSec > 0) {
      actionHtml = `<button type="button" class="win-btn" id="btnRevealHint" data-pz-id="${escapeHtml(nextPz.id)}" disabled>请稍候 ${waitSec} 秒</button>`;
    } else {
      actionHtml = `<button type="button" class="win-btn win-btn-primary" id="btnRevealHint" data-pz-id="${escapeHtml(nextPz.id)}">${level === 0 ? "看第 1 条线索" : `看第 ${level + 1} 条线索`}</button>`;
    }
    return `
      <div class="hw-hint-inline">
        <div><b>${level === 0 ? "卡住了？" : "先顺着这一步看："}</b></div>
        ${stepsHtml}
        <div style="margin-top:6px;">${actionHtml}</div>
      </div>
    `;
  }

  function renderWorkbench() {
    const body = $("wbBody");
    if (!body) return;
    document.querySelectorAll(".paper-tab, .wb-tab").forEach((el) => {
      el.classList.toggle("active", el.dataset.tab === "clues");
    });

    const clk = getProgressionClock();
    const rawQuestions = Array.isArray(CONFIG.questions) ? CONFIG.questions : [];
    const seen001Back = hasInspectedEvidence("page_archive_001", "backside");
    const pendingQuestions = [];
    const resolvedQuestions = [];

    for (const q of rawQuestions) {
      if (!evaluateCondition(q.appear_when)) continue;
      const isResolved = evaluateCondition(q.resolve_when);
      const qText = (seen001Back && q.text_after_001) ? q.text_after_001 : q.text;
      const item = { ...q, displayText: qText, isResolved };
      if (isResolved) resolvedQuestions.push(item);
      else pendingQuestions.push(item);
    }

    const pendingHtml = pendingQuestions.length
      ? pendingQuestions.map((q, idx) => `
          <li>
            <div class="hw-q-row">
              <span>${idx + 1}、${escapeHtml(q.displayText)}</span>
              ${q.source_page && STATE.unlockedPages.includes(q.source_page)
                ? `<button type="button" class="hw-q-source" data-nav-page="${escapeHtml(q.source_page)}">[回看]</button>`
                : ""}
            </div>
          </li>
        `).join("")
      : `<li style="color:#5c5345;">眼下的疑问都有了着落。</li>`;

    const resolvedHtml = resolvedQuestions.length
      ? `<div class="hw-resolved-wrap">
           <button type="button" class="hw-resolved-toggle" id="btnToggleResolvedQ">
             ${STATE.questionsCollapsed ? `展开已弄清的问题（${resolvedQuestions.length}）` : `收起已弄清的问题（${resolvedQuestions.length}）`}
           </button>
           ${STATE.questionsCollapsed ? "" : `
             <ul class="hw-list" style="margin-top:4px;">
               ${resolvedQuestions.map((q, idx) => `
                 <li class="hw-done">
                   <div class="hw-q-row">
                     <span class="hw-done-text">${idx + 1}、${escapeHtml(q.displayText)}</span>
                     ${q.source_page && STATE.unlockedPages.includes(q.source_page)
                       ? `<button type="button" class="hw-q-source" data-nav-page="${escapeHtml(q.source_page)}">[回看]</button>`
                       : ""}
                   </div>
                 </li>
               `).join("")}
             </ul>
           `}
         </div>`
      : "";

    const questionsBlockHtml = `
      <div class="hw-top-row"><span>今晚要查清楚的事</span><span class="hw-time">${escapeHtml(clk.time)}</span></div>
      <ul class="hw-list">${pendingHtml}</ul>
      ${resolvedHtml}
      <div class="hw-hint-bar">
        <button type="button" class="hw-think-btn" id="btnThinkHard">${STATE.hintExpanded ? "收起提示" : "想不通"}</button>
      </div>
      ${buildInlineHintHtml()}
    `;

    const momCfg = CONFIG.mom_042_note || {};
    const momNoteHtml = STATE.momNote042Seen
      ? `<div class="hw-mom-note">
           <div class="hw-mom-tag">${escapeHtml(momCfg.author || "妈的字")}</div>
           <div>${escapeHtml(momCfg.text || "如果哪天它叫到 042，别签。")}</div>
         </div>`
      : "";

    const allScraps = Array.isArray(CONFIG.scrapbook_items) ? CONFIG.scrapbook_items : [];
    const unlockedScraps = allScraps.filter(isScrapItemUnlocked);
    const stubItem = unlockedScraps.find((s) => s.id === "scrap_hukou_stub");
    const stubHtml = stubItem
      ? `<div class="scrap-hukou-block">
           <div class="tape tape-tl"></div>
           <div class="tape tape-tr"></div>
           <button type="button" class="scrap-hukou-btn" data-open-scrap-id="${escapeHtml(stubItem.id)}" title="点击放大查看存根">
             <img src="${escapeHtml(stubItem.image)}" alt="${escapeHtml(stubItem.title)}" />
           </button>
           <div class="scrap-hukou-note">${escapeHtml(stubItem.caption)}</div>
         </div>`
      : "";

    const consumedScrapIds = new Set(["scrap_hukou_stub"]);
    let photoFlip = 0;

    const cluesHtml = STATE.collectedClues.map((cid, idx) => {
      const c = getClue(cid);
      if (!c) return "";
      const attached = unlockedScraps.find((s) => s.attach_to_clue === cid);
      if (attached) {
        consumedScrapIds.add(attached.id);
        const cardHtml = renderScrapCardHtml(attached, photoFlip % 2 === 1);
        const noteHtml = `<div class="scrap-note-col">${idx + 1}、${formatClueHandHtml(c)}</div>`;
        const pairHtml = photoFlip % 2 === 0 ? `${cardHtml}${noteHtml}` : `${noteHtml}${cardHtml}`;
        photoFlip += 1;
        return `<div class="scrap-row">${pairHtml}</div>`;
      }
      return `<div class="hw-entry">${idx + 1}、${formatClueHandHtml(c)}</div>`;
    }).join("");

    const standaloneScraps = unlockedScraps
      .filter((s) => !consumedScrapIds.has(s.id))
      .map((s) => {
        const cardHtml = renderScrapCardHtml(s, photoFlip % 2 === 1);
        const noteHtml = `<div class="scrap-note-col">${escapeHtml(s.caption || s.title)}</div>`;
        const pairHtml = photoFlip % 2 === 0 ? `${cardHtml}${noteHtml}` : `${noteHtml}${cardHtml}`;
        photoFlip += 1;
        return `<div class="scrap-row">${pairHtml}</div>`;
      }).join("");

    const memsHtml = (STATE.collectedMemories || []).map((mid) => {
      const m = (CONFIG.memories || []).find((item) => item.id === mid);
      if (!m) return "";
      return `<div class="hw-memory">想起来一点：${escapeHtml(m.text)}</div>`;
    }).join("");

    const hasEvidenceOrNotes = STATE.collectedClues.length || (STATE.collectedMemories || []).length || standaloneScraps;
    const dividerHtml = hasEvidenceOrNotes
      ? `<div class="hw-section-divider">记下来的事</div>`
      : `<div class="hw-entry" style="color:#695e4c;">对照 2003 和 2004 年的列表看看。</div>`;

    body.innerHTML = questionsBlockHtml + momNoteHtml + stubHtml + dividerHtml + cluesHtml + standaloneScraps + memsHtml;
  }

  function openSourceModal() {
    if (!STATE || !CONFIG) return;
    const page = getPage(STATE.currentPage);
    const modal = $("sourceModal");
    const titleEl = $("sourceModalTitle");
    const bodyEl = $("sourceModalBody");
    const taskBtn = $("btnTaskbarSource");
    if (!modal || !bodyEl) return;
    const shortName = (page.url || "source.htm").split("/").pop() || "index.htm";
    if (titleEl) titleEl.textContent = `${shortName} - 记事本（IE 查看源文件）`;
    let srcHtml = escapeHtml(formatDynamicText(page.pseudo_source || "<!-- 当前页面无隐藏注释 -->"));
    if (page.source_clue_id) {
      const clue = getClue(page.source_clue_id);
      if (clue && srcHtml.includes(clue.label)) {
        srcHtml = srcHtml.split(clue.label).join(renderClueSpan(clue.id, clue.label));
      }
    }
    bodyEl.innerHTML = `&lt;!-- URL: ${escapeHtml(page.url)} --&gt;\n${srcHtml}`;
    modal.hidden = false;
    if (taskBtn) taskBtn.hidden = false;
    playBeep(560, 0.04, "triangle", 0.04);
  }

  function closeSourceModal() {
    const modal = $("sourceModal");
    const taskBtn = $("btnTaskbarSource");
    if (modal) modal.hidden = true;
    if (taskBtn) taskBtn.hidden = true;
  }

  function renderQuickClueBar() {
    const bar = $("quickClueBar");
    const wrap = $("quickClueChips");
    const searchClues = STATE.collectedClues
      .map(getClue)
      .filter((c) => c && c.clue_kind === "search");

    if (!searchClues.length) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    wrap.innerHTML = searchClues.map((c) =>
      `<button type="button" class="clue-chip-btn" data-fill-search="${escapeHtml(c.label)}">${escapeHtml(c.label)}</button>`
    ).join("");
  }

  function renderAll() {
    if (!STATE || !CONFIG) return;
    applyTuningValues();
    const page = getPage(STATE.currentPage);
    $("ieWindowTitle").textContent = `${page.title} - Microsoft Internet Explorer`;
    $("addressInput").value = page.url;
    $("btnBack").disabled = STATE.history.length <= 1;
    if ($("btnForward")) $("btnForward").disabled = FORWARD_STACK.length === 0;
    $("btnSoundToggle").textContent = STATE.muted ? "音效:关" : "音效:开";
    $("statusProgressText").textContent = `已翻档案 ${STATE.unlockedPages.length} 页 · 记下 ${STATE.collectedClues.length} 条`;
    if ($("badgeClues")) $("badgeClues").textContent = String(STATE.collectedClues.length);
    if ($("badgePages")) $("badgePages").textContent = String(STATE.unlockedPages.length);
    if ($("mobClueCount")) $("mobClueCount").textContent = String(STATE.collectedClues.length);

    const mobVerdictBtn = $("btnMobVerdict");
    if (mobVerdictBtn) {
      const canShowMobVerdict = STATE.unlockedPages.includes("page_final_log") && !isTrueEndingReady();
      mobVerdictBtn.hidden = !canShowMobVerdict;
    }

    const clk = getProgressionClock();
    const timeEl = $("ieStatusTime");
    if (timeEl) {
      timeEl.textContent = clk.locked ? `${clk.time} · 已锁定` : clk.time;
      timeEl.classList.toggle("status-time-locked", clk.locked);
    }
    if ($("monitorTrayClock")) {
      $("monitorTrayClock").textContent = clk.time.slice(0, 5);
    }

    const vCount = getVerifyCount();
    const meterEl = $("ieVerifyMeter");
    if (meterEl) {
      const blocks = "▮".repeat(vCount) + "▯".repeat(Math.max(0, 4 - vCount));
      const suffix = vCount >= 4
        ? (STATE.finalChoice === "signed" ? " · 已签收" : (STATE.finalChoice === "refused" ? " · 未签收" : " · 等待确认"))
        : "";
      meterEl.textContent = `核验节点 ${blocks} ${vCount}/4${suffix}`;
      meterEl.classList.toggle("is-full", vCount >= 4);
    }
    syncClockTicker(clk);

    const isHome = page.id === "page_home";
    document.querySelectorAll(".era-btn").forEach((btn) => {
      btn.disabled = !isHome;
      btn.title = isHome ? "切换首页年份历史快照" : "仅首页提供 2003 / 2004 双版本对照";
      btn.classList.toggle("active", btn.dataset.era === STATE.homeEra);
    });

    const canvas = $("portalCanvas");
    const isRecordSheet = Array.isArray(page.detail_fields) && page.detail_fields.length > 0;
    canvas.classList.toggle("record-sheet-canvas", isRecordSheet);
    canvas.innerHTML = isHome ? renderHomePage(page) : renderSubPage(page);

    renderQuickClueBar();
    renderWorkbench();

    if (STATE.introSeen && !STATE.clueTipShown && canvas.querySelector(".clue-word")) {
      STATE.clueTipShown = true;
      saveState();
      showToast("网页中带虚线的词语可点击记下。", "ok");
    }
    saveState();
  }

  function syncClockTicker(clock) {
    if (CLOCK_INTERVAL) {
      clearInterval(CLOCK_INTERVAL);
      CLOCK_INTERVAL = null;
    }
    if (!clock || !clock.ticking) return;
    CLOCK_INTERVAL = setInterval(() => {
      if (!STATE || STATE.finalChoice === "signed" || STATE.finalChoice === "refused" || STATE.inDesktopRefuse) {
        clearInterval(CLOCK_INTERVAL);
        CLOCK_INTERVAL = null;
        return;
      }
      const c = getProgressionClock();
      const el = $("ieStatusTime");
      if (el) el.textContent = c.time;
    }, 1000);
  }

  function renderVoiceNotes(page) {
    if (!page || !Array.isArray(page.voice_notes) || !page.voice_notes.length) return "";
    return `<div class="voice-note-list">` + page.voice_notes.map((v) => `
      <div class="voice-note voice-${escapeHtml(v.role || "b2")}">
        <div class="voice-note-tag">[${escapeHtml(v.tag || "记录")}]</div>
        <div>${decorateTextWithClues(formatDynamicText(v.text), page)}</div>
      </div>
    `).join("") + `</div>`;
  }

  function getUmbrellaDynamicStatus() {
    if (!STATE) return "无主";
    if (STATE.finalChoice === "signed" || STATE.finalChoice === "refused") return "不在名册内";
    if (getVerifyCount() >= 2) return "待认领";
    return "无主";
  }

  function openIntroModal() {
    if (STATE.inDesktopRefuse) {
      showRefuseDesktop(true);
      return;
    }
    const overlay = $("introTypewriter");
    const linesEl = $("introTypewriterLines");
    const nextBtn = $("btnNextIntro");
    if (!overlay || !linesEl) {
      STATE.introSeen = true;
      saveState();
      return;
    }
    const cards = Array.isArray(CONFIG.intro_cards) && CONFIG.intro_cards.length
      ? CONFIG.intro_cards
      : ["2003 年 10 月，我刚上大二那年，爸妈突然卖掉临江老房。"];
    INTRO_INDEX = 0;
    linesEl.innerHTML = "";
    overlay.hidden = false;
    if (nextBtn) nextBtn.textContent = "继续";

    const appendNextLine = () => {
      if (INTRO_INDEX >= cards.length) {
        clearInterval(INTRO_TIMER);
        INTRO_TIMER = null;
        if (nextBtn) nextBtn.textContent = "进入桌面";
        return;
      }
      const p = document.createElement("div");
      p.className = "intro-line";
      p.textContent = formatDynamicText(cards[INTRO_INDEX]);
      linesEl.appendChild(p);
      INTRO_INDEX += 1;
      if (INTRO_INDEX >= cards.length && nextBtn) {
        clearInterval(INTRO_TIMER);
        INTRO_TIMER = null;
        nextBtn.textContent = "进入桌面";
      }
    };

    openIntroModal._step = appendNextLine;
    appendNextLine();
    clearInterval(INTRO_TIMER);
    INTRO_TIMER = setInterval(appendNextLine, 2100);
  }

  function closeIntroModal() {
    clearInterval(INTRO_TIMER);
    INTRO_TIMER = null;
    const overlay = $("introTypewriter");
    if (overlay) overlay.hidden = true;
    STATE.introSeen = true;
    saveState();
  }

  function syncDesktopNoteHeader(titleText) {
    const titleSpan = document.querySelector("#desktopNotepad .wb-titlebar span");
    if (titleSpan) titleSpan.textContent = titleText;
    if ($("btnTaskbarNote")) $("btnTaskbarNote").textContent = "妈.txt";
  }

  function openIntroDesktop(keepMinimizedNote = false) {
    closeIntroModal();
    closeOsDialog();
    const desk = $("winDesktopLayer");
    const noteWin = $("desktopNotepad");
    const noteBody = $("desktopNotepadBody");
    const enterBtn = $("btnEnterFromDesktop");
    const clockEl = $("desktopTrayClock");
    const balloon = $("trayBalloon");
    const badge = $("desktopVerifyBadge");
    if (!desk || !noteBody) return;
    syncDesktopNoteHeader("妈.txt - 记事本");
    const brief = CONFIG && CONFIG.intro_brief ? CONFIG.intro_brief : {};
    const lines = Array.isArray(brief.lines) && brief.lines.length
      ? brief.lines
      : [
          "电脑里能删的我都删了。",
          "每年十月十一号夜里，它自己会亮。我就坐在这儿，等过了十一点一刻再关。",
          "你爸当年签过字。"
        ];
    noteBody.textContent = lines.join("\n\n");
    if (noteWin) noteWin.hidden = keepMinimizedNote;
    if (enterBtn) enterBtn.textContent = keepMinimizedNote ? "恢复浏览器窗口" : "打开网页 · 2003年存档";
    if (clockEl) clockEl.textContent = STATE ? getProgressionClock().time.slice(0, 5) : "22:48";
    if ($("monitorTrayClock")) $("monitorTrayClock").textContent = STATE ? getProgressionClock().time.slice(0, 5) : "22:48";
    if ($("btnTaskbarNote")) $("btnTaskbarNote").hidden = keepMinimizedNote;
    if ($("btnDesktopReset")) $("btnDesktopReset").hidden = false;
    if ($("btnTaskbarBrowser")) $("btnTaskbarBrowser").classList.remove("active");
    if (balloon) balloon.hidden = true;
    if (badge) badge.hidden = true;
    desk.hidden = false;
  }

  function closeAllMenus() {
    [["fileDropdown", "btnMenuFile"], ["viewDropdown", "btnMenuView"], ["favoritesDropdown", "btnMenuFavorites"], ["helpDropdown", "btnMenuHelp"]].forEach(([ddId, btnId]) => {
      if ($(ddId)) $(ddId).hidden = true;
      if ($(btnId)) $(btnId).classList.remove("open");
    });
  }

  function openOsDialog(title, htmlBody) {
    const dlg = $("osSimpleDialog");
    const tEl = $("osDialogTitle");
    const bEl = $("osDialogBody");
    if (!dlg || !bEl) return;
    if (tEl) tEl.textContent = title;
    bEl.innerHTML = htmlBody;
    dlg.hidden = false;
    playBeep(560, 0.04, "triangle", 0.04);
  }

  function closeOsDialog() {
    const dlg = $("osSimpleDialog");
    if (dlg) dlg.hidden = true;
  }

  function returnFromDesktopToIE() {
    REFUSE_TIMERS.forEach((t) => clearTimeout(t));
    REFUSE_TIMERS = [];
    closeOsDialog();
    const desk = $("winDesktopLayer");
    if (desk) desk.hidden = true;
    if ($("btnTaskbarNote")) $("btnTaskbarNote").hidden = true;
    if ($("btnDesktopReset")) $("btnDesktopReset").hidden = true;
    if ($("btnTaskbarBrowser")) $("btnTaskbarBrowser").classList.add("active");
    STATE.introSeen = true;
    STATE.inDesktopRefuse = false;
    saveState();
    renderAll();
  }

  function showRefuseDesktop(immediate = false) {
    REFUSE_TIMERS.forEach((t) => clearTimeout(t));
    REFUSE_TIMERS = [];
    const desk = $("winDesktopLayer");
    const noteBody = $("desktopNotepadBody");
    const enterBtn = $("btnEnterFromDesktop");
    const clockEl = $("desktopTrayClock");
    const balloon = $("trayBalloon");
    const balloonTitle = $("trayBalloonTitle");
    const balloonBody = $("trayBalloonBody");
    const badge = $("desktopVerifyBadge");
    if (!desk || !noteBody) return;

    const refCfg = CONFIG.refuse_ending || {};
    const allLines = (refCfg.notepad_lines || []).map((l) => formatDynamicText(l));
    const baseLines = allLines.slice(0, Math.max(3, allLines.length - 3));
    const appendLines = allLines.slice(Math.max(3, allLines.length - 3));

    syncDesktopNoteHeader("妈.txt - 记事本");
    if ($("desktopNotepad")) $("desktopNotepad").hidden = false;
    STATE.inDesktopRefuse = true;
    saveState();
    if (enterBtn) enterBtn.textContent = "重新打开网页";
    desk.hidden = false;

    const applyStep2 = () => {
      STATE.refuseStep = 2;
      recordEnding("ending_refuse");
      if ($("monitorTrayClock")) $("monitorTrayClock").textContent = "23:15";
      noteBody.textContent = [...baseLines, "", ...appendLines].join("\n");
      noteBody.scrollTop = noteBody.scrollHeight;
      if (badge) {
        badge.textContent = `已达成结局 ${(STATE.endingsSeen || []).length} / 2`;
        badge.hidden = false;
      }
      saveState();
    };

    const applyStep1 = () => {
      STATE.refuseStep = 1;
      if ($("monitorTrayClock")) $("monitorTrayClock").textContent = "23:14";
      if (balloon && balloonTitle && balloonBody) {
        balloonTitle.textContent = refCfg.tray_title || "临江信息港";
        balloonBody.textContent = refCfg.tray_body || "编号 042 认领单已挂起，物品保留至明日 23:14。";
        balloon.hidden = false;
      }
      saveState();
    };

    if ($("btnTaskbarNote")) $("btnTaskbarNote").hidden = false;
    if ($("btnDesktopReset")) $("btnDesktopReset").hidden = false;
    if ($("btnTaskbarBrowser")) $("btnTaskbarBrowser").classList.remove("active");

    if (immediate && STATE.refuseStep >= 2) {
      applyStep1();
      applyStep2();
      return;
    }

    noteBody.textContent = baseLines.join("\n\n");
    if ($("monitorTrayClock")) $("monitorTrayClock").textContent = "23:13";
    if (balloon) balloon.hidden = true;
    if (badge) badge.hidden = true;

    REFUSE_TIMERS.push(setTimeout(applyStep1, immediate ? 150 : 2200));
    REFUSE_TIMERS.push(setTimeout(applyStep2, immediate ? 350 : 4800));
  }

  function openHistoryModal() {
    const modal = $("historyModal");
    const list = $("historyList");
    if (!modal || !list) return;
    const past = Array.isArray(CONFIG.browser_history) ? CONFIG.browser_history : [];
    const cur = Array.isArray(STATE.sessionHistory) ? STATE.sessionHistory : [];
    const rows = [
      ...cur.map((r) => ({ ...r, isPast: false })),
      ...past.map((r) => ({ ...r, isPast: true }))
    ];
    list.innerHTML = rows.map((r) => {
      const canClick = r.page_id && STATE.unlockedPages.includes(r.page_id);
      const titleHtml = canClick
        ? `<button type="button" class="ie-link" data-history-nav="${escapeHtml(r.page_id)}">${escapeHtml(r.title)}</button>`
        : `<span>${escapeHtml(r.title)}</span>`;
      return `
        <div class="history-row ${r.isPast ? "is-past" : ""}">
          <span class="history-time">${escapeHtml(r.time)}</span>
          <div>
            <div>${titleHtml}</div>
            <div style="color:#666;font-size:11px;">${escapeHtml(r.url)}</div>
          </div>
        </div>
      `;
    }).join("");
    modal.hidden = false;
  }

  function closeHistoryModal() {
    const modal = $("historyModal");
    if (modal) modal.hidden = true;
  }

  function tryDirectAddressNavigation(rawUrl) {
    const norm = normalizeText(rawUrl);
    if (!norm) return;
    const matchPage = CONFIG.pages.find((p) => {
      const nUrl = normalizeText(p.url);
      if (nUrl === norm) return true;
      const tail = nUrl.replace(/^https?/, "").replace(/^lostljinfonetcn/, "").replace(/^bbsljinfonetcn/, "").replace(/^archljinfonetcn/, "").replace(/^busljinfonetcn/, "").replace(/^schoolljinfonetcn/, "");
      return tail && (norm.endsWith(tail) || norm === tail);
    });
    if (!matchPage) {
      showToast("无法定位该地址，请检查路径或使用上方站内检索。", "warn");
      return;
    }
    if (matchPage.id === "page_ending_042" && !isTrueEndingReady()) {
      showToast("该回执尚未签发。", "warn");
      return;
    }
    const freeTier = matchPage.unlock_rule && (matchPage.unlock_rule.type === "initial" || matchPage.unlock_rule.type === "link") && !matchPage.unlock_rule.requires_verdict;
    if (!freeTier && !STATE.unlockedPages.includes(matchPage.id)) {
      showToast("该档案尚未在本次检索中解封，无法直接调取。", "warn");
      return;
    }
    navigateTo(matchPage.id, true);
  }

  function openScrapLightbox(scrapItem, triggerEl = null) {
    if (!scrapItem) return;
    CURRENT_EVIDENCE_PAGE = {
      id: scrapItem.id,
      title: scrapItem.title,
      evidence: {
        image: scrapItem.image,
        caption: scrapItem.caption || "",
        is_scrap_only: true
      }
    };
    LAST_EVIDENCE_TRIGGER = triggerEl || document.activeElement;
    EVIDENCE_EXPOSED = false;
    EVIDENCE_MIRROR = false;
    EVIDENCE_BACKSIDE = false;
    EVIDENCE_ZOOMED = false;
    $("evidenceModalTitle").textContent = `实物随手留档：${scrapItem.title}`;
    $("evidenceImg").src = scrapItem.image;
    $("evidenceCaption").textContent = scrapItem.caption || "";
    $("evidenceBacksideText").innerHTML = "";
    if ($("btnZoomEvidence")) $("btnZoomEvidence").hidden = false;
    $("btnToggleExposure").hidden = true;
    $("btnToggleMirror").hidden = true;
    $("btnToggleBackside").hidden = true;
    syncEvidenceModalView();
    $("evidenceModal").hidden = false;
    $("btnCloseEvidence").focus();
    playBeep(540, 0.05, "triangle", 0.05);
  }

  function openPhotoZoomLightbox(url, caption, triggerEl = null) {
    if (!url) return;
    CURRENT_EVIDENCE_PAGE = {
      id: "alumni_photo_1989",
      title: caption || "1989 级三班合影",
      evidence: {
        image: url,
        caption: caption || "",
        is_scrap_only: true,
        is_photo_zoom: true
      }
    };
    LAST_EVIDENCE_TRIGGER = triggerEl || document.activeElement;
    EVIDENCE_EXPOSED = false;
    EVIDENCE_MIRROR = false;
    EVIDENCE_BACKSIDE = false;
    EVIDENCE_ZOOMED = false;
    $("evidenceModalTitle").textContent = caption || "班级合影查看";
    $("evidenceImg").src = url;
    $("evidenceCaption").textContent = caption || "";
    $("evidenceBacksideText").innerHTML = "";
    if ($("btnZoomEvidence")) $("btnZoomEvidence").hidden = false;
    $("btnToggleExposure").hidden = true;
    $("btnToggleMirror").hidden = true;
    $("btnToggleBackside").hidden = true;
    syncEvidenceModalView();
    $("evidenceModal").hidden = false;
    $("btnCloseEvidence").focus();
    playBeep(560, 0.05, "triangle", 0.05);
  }

  function openEvidenceLightbox(page, initialMode = "front", triggerEl = null) {
    if (!page || !page.evidence) return;
    CURRENT_EVIDENCE_PAGE = page;
    LAST_EVIDENCE_TRIGGER = triggerEl || document.activeElement;
    EVIDENCE_EXPOSED = initialMode === "exposure";
    EVIDENCE_MIRROR = initialMode === "mirror";
    EVIDENCE_BACKSIDE = initialMode === "backside";
    EVIDENCE_ZOOMED = false;
    $("evidenceModalTitle").textContent = `证物检证：${page.title}`;
    $("evidenceImg").src = page.evidence.image;
    $("evidenceCaption").textContent = page.evidence.caption || "";
    $("evidenceBacksideText").innerHTML = decorateTextWithClues(page.evidence.backside_text || "");
    if ($("btnZoomEvidence")) $("btnZoomEvidence").hidden = false;
    $("btnToggleExposure").hidden = false;
    $("btnToggleMirror").hidden = !page.evidence.mirror_text;
    $("btnToggleBackside").hidden = false;
    syncEvidenceModalView();
    $("evidenceModal").hidden = false;
    $("btnCloseEvidence").focus();
    playBeep(580, 0.06, "triangle", 0.06);
  }

  function closeEvidenceModal() {
    EVIDENCE_ZOOMED = false;
    $("evidenceModal").hidden = true;
    if (LAST_EVIDENCE_TRIGGER && typeof LAST_EVIDENCE_TRIGGER.focus === "function" && document.contains(LAST_EVIDENCE_TRIGGER)) {
      LAST_EVIDENCE_TRIGGER.focus();
    }
    LAST_EVIDENCE_TRIGGER = null;
  }

  function syncEvidenceModalView() {
    const stage = $("evidenceStage");
    stage.classList.toggle("exposed", EVIDENCE_EXPOSED && !EVIDENCE_BACKSIDE);
    stage.classList.toggle("mirrored", EVIDENCE_MIRROR && !EVIDENCE_BACKSIDE);
    stage.classList.toggle("zoomed", EVIDENCE_ZOOMED && !EVIDENCE_BACKSIDE);
    $("evidenceImg").hidden = EVIDENCE_BACKSIDE;
    $("evidenceBacksideCard").hidden = !EVIDENCE_BACKSIDE;
    if ($("btnZoomEvidence")) {
      $("btnZoomEvidence").hidden = EVIDENCE_BACKSIDE;
      $("btnZoomEvidence").textContent = EVIDENCE_ZOOMED ? "还原大小" : "放大细节";
    }
    $("btnToggleExposure").textContent = EVIDENCE_EXPOSED ? "还原正常亮度" : "暗部曝光检证";
    $("btnToggleMirror").textContent = EVIDENCE_MIRROR ? "还原镜像方向" : "镜像翻转透视";
    $("btnToggleBackside").textContent = EVIDENCE_BACKSIDE ? "翻回照片正面" : "翻转查看背面";

    const modeEl = $("evidenceModeLabel");
    const bodyEl = $("evidenceTranscriptBody");
    const ev = CURRENT_EVIDENCE_PAGE && CURRENT_EVIDENCE_PAGE.evidence;
    if (ev && modeEl && bodyEl) {
      if (EVIDENCE_BACKSIDE) {
        modeEl.textContent = "档案转录：证物背面";
        bodyEl.innerHTML = decorateTextWithClues(ev.backside_text || "背面无记录。");
      } else if (EVIDENCE_MIRROR) {
        modeEl.textContent = "档案转录：镜像翻转透视";
        bodyEl.innerHTML = decorateTextWithClues(ev.mirror_text || "无镜像文字。");
      } else if (EVIDENCE_EXPOSED) {
        modeEl.textContent = "档案转录：暗部曝光检证";
        bodyEl.innerHTML = decorateTextWithClues(ev.exposure_text || "暗部未见新增字迹。");
      } else if (ev.is_photo_zoom) {
        modeEl.textContent = "照片查看";
        bodyEl.textContent = `${ev.caption || "老照片扫描件。"}\n\n${EVIDENCE_ZOOMED ? "已放大，可拖动画面看清第二排空位与伞。" : "可放大查看第二排长凳和画面边缘。"}`;
      } else {
        modeEl.textContent = ev.is_scrap_only ? "随身留档实物" : "档案转录：正面原件";
        bodyEl.textContent = ev.is_scrap_only
          ? (ev.caption || "从旧物里带在身边的纸片。")
          : `${ev.caption || "正面扫描原件。"}`;
      }
    }

    if (ev && !ev.is_scrap_only) {
      if (EVIDENCE_BACKSIDE) {
        recordInspectedEvidence(CURRENT_EVIDENCE_PAGE.id, "backside");
        if (ev.backside_clue_id) collectClue(ev.backside_clue_id);
      }
      if (EVIDENCE_EXPOSED) {
        recordInspectedEvidence(CURRENT_EVIDENCE_PAGE.id, "exposure");
        if (ev.exposure_clue_id) collectClue(ev.exposure_clue_id);
      }
      if (EVIDENCE_MIRROR) {
        recordInspectedEvidence(CURRENT_EVIDENCE_PAGE.id, "mirror");
        if (ev.mirror_clue_id) collectClue(ev.mirror_clue_id);
      }
    }
  }

  function bindGlobalEvents() {
    $("btnHome").addEventListener("click", () => navigateTo(CONFIG.meta.entry_page, true));

    $("btnBack").addEventListener("click", () => {
      if (STATE.history.length > 1) {
        captureCurrentScroll();
        const cur = STATE.history.pop();
        if (cur) FORWARD_STACK.push(cur);
        const prev = STATE.history[STATE.history.length - 1];
        if (prev && prev.pageId) {
          navigateTo(prev.pageId, false, prev);
        }
      }
    });

    if ($("btnForward")) {
      $("btnForward").addEventListener("click", () => {
        if (!FORWARD_STACK.length) return;
        captureCurrentScroll();
        const nextEntry = FORWARD_STACK.pop();
        if (nextEntry && nextEntry.pageId) {
          STATE.history.push(nextEntry);
          navigateTo(nextEntry.pageId, false, nextEntry);
        }
      });
    }

    const doRefreshPage = () => {
      const vp = $("portalViewport");
      const prevScroll = vp ? Number(vp.scrollTop || 0) : 0;
      playBeep(500, 0.04, "triangle", 0.04);
      renderAll();
      if (vp) vp.scrollTop = prevScroll;
    };
    if ($("btnRefresh")) $("btnRefresh").addEventListener("click", doRefreshPage);
    if ($("btnMenuRefresh")) {
      $("btnMenuRefresh").addEventListener("click", () => {
        closeAllMenus();
        doRefreshPage();
      });
    }

    $("btnSoundToggle").addEventListener("click", () => {
      STATE.muted = !STATE.muted;
      saveState();
      renderAll();
    });

    const doResetGame = () => {
      closeAllMenus();
      if (!window.confirm("确定要清空当前调查进度并重新开始吗？")) return;
      REFUSE_TIMERS.forEach((t) => clearTimeout(t));
      REFUSE_TIMERS = [];
      FORWARD_STACK = [];
      if (CLOCK_INTERVAL) {
        clearInterval(CLOCK_INTERVAL);
        CLOCK_INTERVAL = null;
      }
      clearInterval(COOLDOWN_TIMER);
      COOLDOWN_TIMER = null;
      localStorage.removeItem(STORAGE_KEY);
      STATE = defaultState();
      saveState();
      if ($("winDesktopLayer")) $("winDesktopLayer").hidden = true;
      if ($("btnTaskbarNote")) $("btnTaskbarNote").hidden = true;
      if ($("btnDesktopReset")) $("btnDesktopReset").hidden = true;
      if ($("btnTaskbarBrowser")) $("btnTaskbarBrowser").classList.add("active");
      showToast("已重置当前调查进度，已达成结局记录保留。", "warn");
      renderAll();
      openIntroModal();
    };
    $("btnResetGame").addEventListener("click", doResetGame);
    if ($("btnMenuReset")) $("btnMenuReset").addEventListener("click", doResetGame);
    if ($("btnDesktopReset")) $("btnDesktopReset").addEventListener("click", doResetGame);

    const triggerCloseIE = () => {
      closeAllMenus();
      openIntroDesktop(false);
    };
    if ($("btnCloseIE")) $("btnCloseIE").addEventListener("click", triggerCloseIE);
    if ($("btnMenuCloseIE")) $("btnMenuCloseIE").addEventListener("click", triggerCloseIE);

    if ($("btnMinimizeIE")) {
      $("btnMinimizeIE").addEventListener("click", () => {
        closeAllMenus();
        openIntroDesktop(true);
      });
    }
    if ($("btnMaximizeIE")) {
      $("btnMaximizeIE").addEventListener("click", () => {
        if ($("game-app")) $("game-app").classList.toggle("ie-maximized");
      });
    }

    if ($("btnNextIntro")) {
      $("btnNextIntro").addEventListener("click", () => {
        const cards = (CONFIG && CONFIG.intro_cards) || [];
        if (INTRO_INDEX >= cards.length) {
          openIntroDesktop(false);
        } else if (openIntroModal._step) {
          openIntroModal._step();
        }
      });
    }

    if ($("btnSkipIntro")) {
      $("btnSkipIntro").addEventListener("click", () => {
        closeIntroModal();
        renderAll();
      });
    }

    ["btnDesktopOpenIE", "btnEnterFromDesktop", "btnTaskbarBrowser"].forEach((id) => {
      if ($(id)) $(id).addEventListener("click", returnFromDesktopToIE);
    });

    if ($("btnDesktopOpenNote")) {
      $("btnDesktopOpenNote").addEventListener("click", () => {
        if ($("desktopNotepad")) $("desktopNotepad").hidden = false;
      });
    }
    if ($("btnTaskbarNote")) {
      $("btnTaskbarNote").addEventListener("click", () => {
        if ($("desktopNotepad")) $("desktopNotepad").hidden = !$("desktopNotepad").hidden;
      });
    }
    if ($("btnMinimizeDesktopNote")) {
      $("btnMinimizeDesktopNote").addEventListener("click", () => {
        if ($("desktopNotepad")) $("desktopNotepad").hidden = true;
      });
    }

    if ($("btnDesktopMyPC")) {
      $("btnDesktopMyPC").addEventListener("click", () => {
        openOsDialog(
          "我的电脑",
          `<div>登录用户：<b>LinXiuying</b>（2003 年建立）</div>
           <div class="os-item-list">
             <div>本地磁盘 (C:) · 系统分区（剩余 4.2 GB）</div>
             <div>本地磁盘 (D:) · 旧档缓存（剩余 11.8 GB）</div>
             <div style="color:#777;">D:\\1990_封存备份 · [只读 · 访问被拒绝]</div>
           </div>`
        );
      });
    }

    if ($("btnDesktopRecycle")) {
      $("btnDesktopRecycle").addEventListener("click", () => {
        openOsDialog(
          "回收站",
          `<div>以下文件已在迁户前清理，无法直接还原：</div>
           <div class="os-item-list">
             <div>翠微二区截图_2003.bmp · 删除于 2003-10-06</div>
             <div>旧户口本扫描_陈建华.jpg · 删除于 2003-10-06</div>
             <div>老宅水电单据备份.txt · 删除于 2003-10-06</div>
           </div>`
        );
      });
    }

    if ($("btnMenuAboutIE")) {
      $("btnMenuAboutIE").addEventListener("click", () => {
        closeAllMenus();
        openOsDialog(
          "关于 Internet Explorer",
          `<div><b>Microsoft Internet Explorer 6.0</b></div>
           <div style="margin-top:4px;">版本：6.0.2800.1106 (SP1) · 密码强度：128-bit</div>
           <div style="margin-top:6px;color:#555;">本地离线缓存快照模式 · 仅保留 2003–2004 门户镜像</div>`
        );
      });
    }
    if ($("btnMenuPrint")) {
      $("btnMenuPrint").addEventListener("click", () => {
        closeAllMenus();
        window.print();
      });
    }
    if ($("btnFavHome")) {
      $("btnFavHome").addEventListener("click", () => {
        closeAllMenus();
        navigateTo(CONFIG.meta.entry_page, true);
      });
    }
    if ($("btnCloseOsDialog")) $("btnCloseOsDialog").addEventListener("click", closeOsDialog);
    if ($("btnCloseOsDialogBottom")) $("btnCloseOsDialogBottom").addEventListener("click", closeOsDialog);

    const bindMenuToggle = (btnId, ddId) => {
      if (!$(btnId) || !$(ddId)) return;
      $(btnId).addEventListener("click", (ev) => {
        ev.stopPropagation();
        const wasHidden = $(ddId).hidden;
        closeAllMenus();
        if (wasHidden) {
          $(ddId).hidden = false;
          $(btnId).classList.add("open");
        }
      });
    };
    bindMenuToggle("btnMenuFile", "fileDropdown");
    bindMenuToggle("btnMenuView", "viewDropdown");
    bindMenuToggle("btnMenuFavorites", "favoritesDropdown");
    bindMenuToggle("btnMenuHelp", "helpDropdown");

    if ($("btnMenuSource")) {
      $("btnMenuSource").addEventListener("click", () => {
        closeAllMenus();
        openSourceModal();
      });
    }
    if ($("btnToolbarSource")) $("btnToolbarSource").addEventListener("click", openSourceModal);
    if ($("btnMobSource")) $("btnMobSource").addEventListener("click", openSourceModal);
    if ($("btnCloseSource")) $("btnCloseSource").addEventListener("click", closeSourceModal);
    if ($("btnTaskbarSource")) $("btnTaskbarSource").addEventListener("click", openSourceModal);
    if ($("btnMobVerdict")) {
      $("btnMobVerdict").addEventListener("click", () => {
        const pid = STATE.unlockedPages.includes("page_archive_001") ? "page_archive_001" : "page_final_log";
        navigateTo(pid, true);
        const box = $("webVerdictBox");
        if (box) box.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }

    if ($("btnOpenHistory")) {
      $("btnOpenHistory").addEventListener("click", () => {
        if ($("favoritesDropdown")) $("favoritesDropdown").hidden = true;
        if ($("btnMenuFavorites")) $("btnMenuFavorites").classList.remove("open");
        openHistoryModal();
      });
    }
    if ($("btnMobileHistory")) {
      $("btnMobileHistory").addEventListener("click", openHistoryModal);
    }
    if ($("btnMobHistory")) {
      $("btnMobHistory").addEventListener("click", openHistoryModal);
    }
    if ($("btnCloseHistory")) $("btnCloseHistory").addEventListener("click", closeHistoryModal);
    if ($("btnCloseHistoryBottom")) $("btnCloseHistoryBottom").addEventListener("click", closeHistoryModal);

    if ($("addressBarForm")) {
      $("addressBarForm").addEventListener("submit", (e) => {
        e.preventDefault();
        tryDirectAddressNavigation($("addressInput").value);
      });
    }

    document.querySelectorAll(".era-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (STATE.currentPage !== "page_home") return;
        const nextEra = btn.dataset.era === "2004" ? "2004" : "2003";
        STATE.homeEra = nextEra;
        STATE.currentEra = nextEra;
        if (!Array.isArray(STATE.visitedHomeEras)) STATE.visitedHomeEras = [];
        if (!STATE.visitedHomeEras.includes(nextEra)) STATE.visitedHomeEras.push(nextEra);
        if (STATE.visitedHomeEras.includes("2003") && STATE.visitedHomeEras.includes("2004")) {
          STATE.eraDiffConfirmed = true;
        }
        playBeep(480, 0.05, "square", 0.05);
        showToast(nextEra === "2003" ? "已切换至 2003 年存档。" : "已切换至 2004 年存档。", "warn");
        saveState();
        renderAll();
      });
    });

    $("globalSearchForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("globalSearchInput");
      solvePuzzleAttempt("global_search", input.value);
    });

    document.querySelectorAll(".dock-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        renderWorkbench();
        $("workbenchPanel").classList.add("mobile-open");
      });
    });

    $("btnCloseDrawer").addEventListener("click", () => {
      $("workbenchPanel").classList.remove("mobile-open");
    });

    if ($("btnZoomEvidence")) {
      $("btnZoomEvidence").addEventListener("click", () => {
        EVIDENCE_ZOOMED = !EVIDENCE_ZOOMED;
        syncEvidenceModalView();
      });
    }

    $("btnToggleExposure").addEventListener("click", () => {
      EVIDENCE_BACKSIDE = false;
      EVIDENCE_MIRROR = false;
      EVIDENCE_ZOOMED = false;
      EVIDENCE_EXPOSED = !EVIDENCE_EXPOSED;
      syncEvidenceModalView();
    });

    $("btnToggleMirror").addEventListener("click", () => {
      EVIDENCE_BACKSIDE = false;
      EVIDENCE_EXPOSED = false;
      EVIDENCE_ZOOMED = false;
      EVIDENCE_MIRROR = !EVIDENCE_MIRROR;
      syncEvidenceModalView();
    });

    $("btnToggleBackside").addEventListener("click", () => {
      EVIDENCE_EXPOSED = false;
      EVIDENCE_MIRROR = false;
      EVIDENCE_ZOOMED = false;
      EVIDENCE_BACKSIDE = !EVIDENCE_BACKSIDE;
      syncEvidenceModalView();
    });

    $("btnCloseEvidence").addEventListener("click", closeEvidenceModal);
    $("btnCloseEvidenceBottom").addEventListener("click", closeEvidenceModal);

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if ($("evidenceModal") && !$("evidenceModal").hidden) {
          closeEvidenceModal();
          return;
        }
        if ($("sourceModal") && !$("sourceModal").hidden) {
          closeSourceModal();
          return;
        }
        if ($("historyModal") && !$("historyModal").hidden) {
          closeHistoryModal();
          return;
        }
        if ($("osSimpleDialog") && !$("osSimpleDialog").hidden) {
          closeOsDialog();
          return;
        }
      }
      if ((e.key === "Enter" || e.key === " ") && e.target && e.target.id === "openEvidenceBtn") {
        e.preventDefault();
        openEvidenceLightbox(getPage(STATE.currentPage), "front", e.target);
      }
    });

    document.addEventListener("change", (e) => {
      if (e.target && e.target.matches("[data-vq-ans]")) {
        const idx = e.target.dataset.vqAns;
        STATE.verdictDraft.answers[idx] = e.target.value;
        saveState();
      }
      if (e.target && e.target.matches("[data-vq-ev]")) {
        const idx = e.target.dataset.vqEv;
        STATE.verdictDraft.evidences[idx] = e.target.value;
        saveState();
      }
    });

    document.addEventListener("input", (e) => {
      if (e.target && e.target.id === "verdictSignatureInput" && STATE) {
        STATE.verdictDraft.signature = e.target.value;
        saveState();
      }
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".ie-menu-dropdown-wrap")) {
        closeAllMenus();
      }

      const openVerdictEl = e.target.closest("[data-open-web-verdict]");
      if (openVerdictEl) {
        const pid = openVerdictEl.dataset.openWebVerdict;
        $("workbenchPanel").classList.remove("mobile-open");
        if (STATE.currentPage !== pid) {
          navigateTo(pid, true);
        }
        const box = $("webVerdictBox");
        if (box) box.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }

      const histNav = e.target.closest("[data-history-nav]");
      if (histNav) {
        closeHistoryModal();
        navigateTo(histNav.dataset.historyNav, true);
        return;
      }

      const clueEl = e.target.closest("[data-clue-id]");
      if (clueEl) {
        const cid = clueEl.dataset.clueId;
        if (tryOneClickClueOpen(cid)) {
          if ($("evidenceModal") && !$("evidenceModal").hidden) {
            closeEvidenceModal();
          }
          return;
        }
        collectClue(cid);
        return;
      }

      const photoZoomEl = e.target.closest("[data-open-photo-url]");
      if (photoZoomEl) {
        openPhotoZoomLightbox(photoZoomEl.dataset.openPhotoUrl, photoZoomEl.dataset.openPhotoCap || "", photoZoomEl);
        return;
      }

      if (e.target.closest("#btnToggleResolvedQ")) {
        STATE.questionsCollapsed = !STATE.questionsCollapsed;
        saveState();
        renderWorkbench();
        return;
      }

      if (e.target.closest("#btnThinkHard")) {
        STATE.hintExpanded = !STATE.hintExpanded;
        if (STATE.hintExpanded) {
          const nextPz = pickContextualHintPuzzle();
          if (nextPz && !Number(STATE.revealedHints[nextPz.id] || 0)) {
            STATE.revealedHints[nextPz.id] = 1;
            STATE.lastHintTimeMs = Date.now();
          }
        }
        saveState();
        renderWorkbench();
        return;
      }

      if (e.target.closest("#btnRestorePreChoice")) {
        restorePreChoiceSnapshot();
        return;
      }

      if (e.target.closest("#btnRefuseSign")) {
        capturePreChoiceSnapshot();
        STATE.verdictStatus = "verified";
        STATE.finalChoice = "refused";
        saveState();
        showRefuseDesktop(false);
        return;
      }

      const navEl = e.target.closest("[data-nav-page]");
      if (navEl) {
        $("workbenchPanel").classList.remove("mobile-open");
        navigateTo(navEl.dataset.navPage, true);
        return;
      }

      const fillEl = e.target.closest("[data-fill-search]");
      if (fillEl) {
        $("globalSearchInput").value = fillEl.dataset.fillSearch;
        $("globalSearchInput").focus();
        playBeep(600, 0.04, "triangle", 0.05);
        return;
      }

      const fillAdminEl = e.target.closest("[data-fill-admin]");
      if (fillAdminEl) {
        const kind = fillAdminEl.dataset.fillAdmin;
        const val = fillAdminEl.dataset.fillVal;
        const targetId = kind === "admin_id" ? "adminIdInput" : "adminDateInput";
        const inp = $(targetId);
        if (inp) {
          inp.value = val;
          inp.focus();
          playBeep(600, 0.04, "triangle", 0.05);
        } else {
          const dutyUnlocked = STATE.unlockedPages.includes("page_archive_duty");
          showToast(
            dutyUnlocked
              ? `数字「${val}」用于翠微二区值班表的旧后台审核表。`
              : `数字「${val}」将在后续值班表的旧后台审核表中使用。`,
            "warn",
            dutyUnlocked ? { page_id: "page_archive_duty", label: "前往值班表" } : null
          );
        }
        return;
      }

      if (e.target.closest("#btnGuideToForum")) {
        showToast("提示：先回首页切换「2003年存档」找出异常记录对应的小区名，在顶部站内搜索即可找到社区论坛。", "warn", {
          page_id: "page_home",
          label: "回首页查旧档"
        });
        return;
      }

      if (e.target.closest("#btnPrintReceipt")) {
        window.print();
        return;
      }

      const openScrapEl = e.target.closest("[data-open-scrap-id]");
      if (openScrapEl) {
        const sid = openScrapEl.dataset.openScrapId;
        const scrapItem = (CONFIG.scrapbook_items || []).find((s) => s.id === sid);
        if (scrapItem) openScrapLightbox(scrapItem, openScrapEl);
        return;
      }

      const openEvEl = e.target.closest("[data-open-evidence-page]");
      if (openEvEl) {
        const pid = openEvEl.dataset.openEvidencePage;
        const mode = openEvEl.dataset.openEvidenceMode || "front";
        $("workbenchPanel").classList.remove("mobile-open");
        if (STATE.currentPage !== pid) {
          navigateTo(pid, true);
        }
        const trigger = $("openEvidenceBtn") || openEvEl;
        openEvidenceLightbox(getPage(pid), mode, trigger);
        return;
      }

      if (e.target.closest("#openEvidenceBtn")) {
        openEvidenceLightbox(getPage(STATE.currentPage), "front", e.target.closest("#openEvidenceBtn"));
        return;
      }

      const hintBtn = e.target.closest("#btnRevealHint");
      if (hintBtn && !hintBtn.disabled) {
        const pzId = hintBtn.dataset.pzId;
        const cooldownMs = Math.max(0, Number(TUNING.hint_cooldown_sec || 0)) * 1000;
        const curLvl = Number(STATE.revealedHints[pzId] || 0);
        if (curLvl > 0 && STATE.lastHintTimeMs && Date.now() < STATE.lastHintTimeMs + cooldownMs) {
          renderWorkbench();
          return;
        }
        STATE.revealedHints[pzId] = curLvl + 1;
        STATE.lastHintTimeMs = Date.now();
        saveState();
        renderWorkbench();
        clearInterval(COOLDOWN_TIMER);
        if (cooldownMs > 0) {
          COOLDOWN_TIMER = setInterval(() => {
            if (!STATE || !STATE.hintExpanded) {
              clearInterval(COOLDOWN_TIMER);
              COOLDOWN_TIMER = null;
              return;
            }
            if (Date.now() >= STATE.lastHintTimeMs + cooldownMs) {
              clearInterval(COOLDOWN_TIMER);
              COOLDOWN_TIMER = null;
            }
            renderWorkbench();
          }, 1000);
        }
        return;
      }

      if (e.target.closest("#btnGoVerdict")) {
        const pid = STATE.unlockedPages.includes("page_archive_001") ? "page_archive_001" : "page_final_log";
        navigateTo(pid, true);
      }
    });

    document.addEventListener("submit", (e) => {
      if (e.target && e.target.id === "cipherVerifyForm") {
        e.preventDefault();
        const raw = $("cipherVerifyInput") ? $("cipherVerifyInput").value : "";
        if (raw.trim() === "0214") {
          collectClue("clue_admin_id", true);
          showToast("工号已记下。", "ok");
          renderAll();
        } else {
          playBeep(210, 0.1, "sawtooth", 0.06);
          showToast("工号不正确。", "warn");
        }
        return;
      }

      if (e.target && e.target.id === "adminLoginForm") {
        e.preventDefault();
        const idVal = ($("adminIdInput") ? $("adminIdInput").value : "").trim();
        const dateVal = ($("adminDateInput") ? $("adminDateInput").value : "").trim();
        if (!idVal || !dateVal) {
          showToast("请分别填入四位维护工号与四位入库月日。", "warn");
          return;
        }
        const idOk = idVal === "0214";
        const dateOk = dateVal === "1011";
        if (idOk && dateOk) {
          solvePuzzleAttempt("admin_login", `${idVal}${dateVal}`);
          return;
        }
        playBeep(220, 0.1, "sawtooth", 0.06);
        if (!idOk && dateOk) {
          const forumOpen = STATE.unlockedPages.includes("page_bbs_cuiwei");
          showToast(
            "左侧四位维护工号不正确。",
            "warn",
            forumOpen ? { page_id: "page_bbs_cuiwei", label: "回查社区论坛" } : { page_id: "page_home", label: "回首页找线索" }
          );
          return;
        }
        if (idOk && !dateOk) {
          showToast("右侧四位入库月日不正确。", "warn");
          return;
        }
        showToast("四位维护工号与四位入库月日均不正确。", "err");
        return;
      }

      if (e.target && e.target.id === "csChatForm") {
        e.preventDefault();
        const val = $("csChatInput") ? $("csChatInput").value : "";
        solvePuzzleAttempt("cs_chat", val);
        return;
      }

      if (e.target && e.target.id === "verdictForm") {
        e.preventDefault();
        const has001 = STATE.unlockedPages.includes("page_archive_001");
        const questions = Array.isArray(CONFIG.verdict_questions) ? CONFIG.verdict_questions : [];

        const wrongQuestions = [];
        let evidenceError = null;
        let evidenceAction = null;

        questions.forEach((q, idx) => {
          const checked = e.target.querySelector(`input[name="vq_${idx}"]:checked`);
          if (!checked || Number(checked.value) !== q.correct_index) {
            wrongQuestions.push(idx + 1);
          }
          if (q.required_evidence && !evidenceError) {
            const req = q.required_evidence;
            const selEl = e.target.querySelector(`select[name="ve_${idx}"]`);
            const selVal = selEl ? selEl.value : "";
            if (selVal !== req.id) {
              evidenceError = (req.specific_rejects && Object.prototype.hasOwnProperty.call(req.specific_rejects, selVal))
                ? `第 ${idx + 1} 题引证不成立：${req.specific_rejects[selVal]}`
                : `第 ${idx + 1} 题缺少实证：${req.missing_hint}`;
              if (STATE.unlockedPages.includes(req.page_id)) {
                evidenceAction = { page_id: req.page_id, label: "前往检证该档案" };
              }
            } else if (!hasInspectedEvidence(req.page_id, req.mode)) {
              evidenceError = `尚未查明该证物图层：${req.missing_hint}`;
              if (STATE.unlockedPages.includes(req.page_id)) {
                evidenceAction = { page_id: req.page_id, label: "前往查看该档案" };
              }
            }
          }
        });

        if (evidenceError) {
          playBeep(200, 0.12, "sawtooth", 0.06);
          showToast(evidenceError, "warn", evidenceAction);
          return;
        }
        if (wrongQuestions.length) {
          playBeep(180, 0.14, "sawtooth", 0.07);
          showToast(`第 ${wrongQuestions.join("、")} 题的结论与现有档案不符，已保留当前所选。`, "err");
          return;
        }

        if (has001) {
          STATE.verdictStatus = "verified";
          capturePreChoiceSnapshot();
          saveState();
          showToast("档案核对通过，请在下方选择签收或关闭。", "ok");
        } else {
          STATE.verdictStatus = "pending";
          saveState();
          showToast("前 41 条已核验，001 号冷备档案尚未调取。", "warn", { page_id: "page_home", label: "返回招领首页" });
        }
        renderAll();
        return;
      }

      if (e.target && e.target.id === "verdictSignForm") {
        e.preventDefault();
        if (!STATE.unlockedPages.includes("page_archive_001")) return;
        const endTrue = (CONFIG.endings || []).find((end) => end.id === "ending_true") || {};
        const sf = endTrue.signature_field || {};
        const sigEl = e.target.querySelector("#verdictSignatureInput");
        const rawSig = sigEl ? sigEl.value.trim() : "";
        STATE.verdictDraft.signature = rawSig;
        saveState();
        if (!rawSig) {
          showToast(sf.default_reject || "请签下你的名字。", "warn");
          return;
        }
        const rejectedMsg = sf.rejected_hints && sf.rejected_hints[rawSig];
        if (rejectedMsg) {
          playBeep(190, 0.12, "sawtooth", 0.06);
          showToast(rejectedMsg, "warn");
          return;
        }
        const acceptedList = (sf.accepted || []).map((s) => normalizeText(s));
        if (!acceptedList.includes(normalizeText(rawSig))) {
          playBeep(190, 0.12, "sawtooth", 0.06);
          showToast(sf.default_reject || "请签下你的名字。", "warn");
          return;
        }
        capturePreChoiceSnapshot();
        STATE.signature = rawSig;
        STATE.verdictStatus = "verified";
        STATE.finalChoice = "signed";
        if (!STATE.unlockedPages.includes("page_ending_042")) {
          STATE.unlockedPages.push("page_ending_042");
        }
        recordEnding("ending_true");
        saveState();
        showToast("已签收，招领首页末尾新增一条返还记录。", "warn", { page_id: "page_home", label: "返回招领首页" });
        renderAll();
      }
    });
  }

  window.__GAME_TUNING__ = {
    set(id, value) {
      TUNING[id] = value;
      applyTuningValues();
    },
    getAll() {
      return { ...TUNING };
    }
  };

  async function boot() {
    const [cfgRes, tunRes] = await Promise.all([
      fetch("data/game_config.json"),
      fetch("data/tuning.json").catch(() => null)
    ]);
    CONFIG = await cfgRes.json();
    if (tunRes && tunRes.ok) {
      const tunDoc = await tunRes.json();
      if (Array.isArray(tunDoc.values)) {
        for (const item of tunDoc.values) {
          TUNING[item.id] = item.value;
        }
      }
    }
    STATE = loadState();
    bindGlobalEvents();
    renderAll();
    if (STATE.inDesktopRefuse && STATE.finalChoice === "refused") {
      showRefuseDesktop(true);
    } else if (!STATE.introSeen) {
      openIntroModal();
    }
  }

  boot().catch((err) => {
    console.error("Failed to boot Linjiang Info-Port:", err);
  });
})();
