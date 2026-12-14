(function () {
  "use strict";

  const DATA = window.PHAIL_MATRIX_DATA;
  if (!DATA) return;

  // Flat lookup of all rollouts by eid
  const rolloutsByEid = new Map();
  Object.values(DATA.cells).forEach((list) => {
    list.forEach((item) => {
      rolloutsByEid.set(item.eid, item);
    });
  });

  // State: start at the earliest wave (1,275 runs) and auto-advance through 3,788 runs until first user interaction
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let currentWave = reducedMotion ? DATA.waves.length - 1 : 0;
  let selectedEid = DATA.defaultEid;
  let activeCol = null;
  let hoverTimer = null;
  let autoAdvanceTimer = null;
  let hasUserInteracted = false;

  function stopAutoAdvance() {
    hasUserInteracted = true;
    if (autoAdvanceTimer) {
      clearTimeout(autoAdvanceTimer);
      autoAdvanceTimer = null;
    }
  }

  function scheduleNextAutoWave(delayMs) {
    if (hasUserInteracted || reducedMotion || currentWave >= DATA.waves.length - 1) {
      return;
    }
    autoAdvanceTimer = setTimeout(() => {
      if (hasUserInteracted || currentWave >= DATA.waves.length - 1) return;
      currentWave += 1;
      renderWave(false);
      if (currentWave < DATA.waves.length - 1) {
        scheduleNextAutoWave(3500);
      }
    }, delayMs);
  }

  // DOM Elements
  const waveTrackEl = document.getElementById("wave-track");
  const waveGliderEl = document.getElementById("wave-glider");
  const waveTabsEl = document.getElementById("wave-tabs");
  const prevWaveBtn = document.getElementById("prev-wave-btn");
  const nextWaveBtn = document.getElementById("next-wave-btn");
  const matrixInnerEl = document.getElementById("matrix-inner");
  const matrixCardEl = matrixInnerEl.closest(".matrix-card");
  const taskPopoverEl = document.getElementById("task-popover");

  const videoModelEl = document.getElementById("video-model-name");
  const videoTaskPromptEl = document.getElementById("video-task-prompt");
  const cellRolloutsBarEl = document.getElementById("cell-rollouts-bar");
  const videoEl = document.getElementById("episode-video");
  const replayLinkEl = document.getElementById("replay-link");

  // Cached DOM references for persistent zero-jump animations
  const waveTabBtns = [];
  const taskHdrEls = [];
  const taskWhiskerEls = [];
  const taskDotEls = [];

  const rowEls = [];
  const modelRateEls = [];
  const modelLastRates = new Array(DATA.models.length).fill(null);
  const modelRateRafs = new Array(DATA.models.length).fill(null);
  const modelWhiskerEls = [];
  const modelDotEls = [];
  const cellEls = []; // [r][c]
  const subBtnByEid = new Map();

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatRoundedRuns(n) {
    return `${(Math.round(n / 100) * 100).toLocaleString()} runs`;
  }

  function trackUI(control, value) {
    if (typeof window.plausible !== "function") return;
    const props = { control: String(control) };
    if (value != null && value !== "") props.value = String(value);
    window.plausible("UI", { props });
  }

  // Forward incoming ?utm_* query parameters to outbound phail.ai links so campaign attribution carries over
  const incomingUtmEntries = (() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      return Array.from(sp.entries()).filter(([k]) => k.toLowerCase().startsWith("utm_"));
    } catch (_) {
      return [];
    }
  })();

  function withForwardedUtm(rawUrl) {
    if (!incomingUtmEntries.length || !rawUrl) return rawUrl;
    try {
      const u = new URL(rawUrl, window.location.origin);
      if (u.hostname === "phail.ai" || u.hostname.endsWith(".phail.ai")) {
        incomingUtmEntries.forEach(([k, v]) => {
          if (!u.searchParams.has(k)) u.searchParams.set(k, v);
        });
        return u.toString();
      }
    } catch (_) {}
    return rawUrl;
  }

  document.querySelectorAll('a[href*="phail.ai"]').forEach((a) => {
    a.href = withForwardedUtm(a.getAttribute("href"));
  });

  document.querySelectorAll("[data-hero-link]").forEach((a) => {
    a.addEventListener("click", (ev) => {
      if (!ev.isTrusted) return;
      trackUI("GitHub: Hero link", a.dataset.heroLink);
    });
  });

  // Build Gliding Capsule Run-Count Tabs
  function buildWaveTabs() {
    waveTabsEl.innerHTML = "";
    DATA.waves.forEach((w) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "wave-tab";
      btn.setAttribute("role", "tab");
      btn.dataset.wave = String(w.id);
      btn.innerHTML = `<span class="wave-dot" aria-hidden="true"></span><span>${formatRoundedRuns(w.totalRuns)}</span>`;
      btn.addEventListener("click", (ev) => {
        stopAutoAdvance();
        setWave(w.id);
        if (ev.isTrusted) {
          trackUI("GitHub: Wave step", formatRoundedRuns(w.totalRuns));
        }
      });
      waveTabBtns.push(btn);
      waveTabsEl.appendChild(btn);
    });
  }

  function updateWaveGlider(immediate) {
    const activeBtn = waveTabBtns[currentWave];
    if (!activeBtn || !waveGliderEl || !waveTrackEl) return;
    const trackRect = waveTrackEl.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    const x = btnRect.left - trackRect.left - waveTrackEl.clientLeft;
    if (immediate) {
      waveGliderEl.style.transition = "none";
    }
    waveGliderEl.style.width = `${btnRect.width}px`;
    waveGliderEl.style.transform = `translateX(${x}px)`;
    if (immediate) {
      void waveGliderEl.offsetWidth;
      waveGliderEl.style.transition = "";
    }
  }

  // Smoothly tween completion rate percentages when switching waves
  function animateRateText(r, targetVal) {
    if (modelRateRafs[r]) {
      cancelAnimationFrame(modelRateRafs[r]);
      modelRateRafs[r] = null;
    }
    const el = modelRateEls[r];
    if (targetVal === null) {
      modelLastRates[r] = null;
      el.textContent = "—";
      return;
    }
    const startVal = modelLastRates[r];
    modelLastRates[r] = targetVal;
    if (startVal === null || Math.abs(targetVal - startVal) < 0.05) {
      el.textContent = `${targetVal.toFixed(1)}%`;
      return;
    }
    const durMs = 340;
    const t0 = performance.now();
    function tick(now) {
      const p = Math.min(1, (now - t0) / durMs);
      const ease = 1 - Math.pow(1 - p, 3);
      const cur = startVal + (targetVal - startVal) * ease;
      el.textContent = `${cur.toFixed(1)}%`;
      if (p < 1) {
        modelRateRafs[r] = requestAnimationFrame(tick);
      } else {
        modelRateRafs[r] = null;
      }
    }
    modelRateRafs[r] = requestAnimationFrame(tick);
  }

  // Build Matrix DOM Skeleton + All Persistent Rollout Sub-Boxes Once
  function buildMatrixSkeleton() {
    matrixInnerEl.innerHTML = "";

    // 1. Header Row
    const hdrRow = document.createElement("div");
    hdrRow.className = "m-header-row";

    const corner = document.createElement("div");
    corner.className = "m-corner";
    corner.innerHTML = `
      <div class="m-corner-task-lbl">Task pass rate</div>
      <div class="m-corner-model-row">
        <span>Model</span>
        <span>Completion</span>
      </div>
    `;
    hdrRow.appendChild(corner);

    const taskHeadersWrap = document.createElement("div");
    taskHeadersWrap.className = "m-task-headers";

    DATA.tasks.forEach((task, c) => {
      const colHdr = document.createElement("div");
      colHdr.className = "task-col-hdr";
      colHdr.dataset.col = String(c);

      const vLabel = document.createElement("span");
      vLabel.className = "task-vlabel";
      vLabel.textContent = task.short;

      const vBar = document.createElement("div");
      vBar.className = "task-vbar";

      const vWhisker = document.createElement("div");
      vWhisker.className = "v-whisker";

      const vDot = document.createElement("div");
      vDot.className = "v-dot";

      const diffTick = document.createElement("div");
      diffTick.className = "task-diff-tick";

      vBar.appendChild(vWhisker);
      vBar.appendChild(vDot);
      colHdr.appendChild(vLabel);
      colHdr.appendChild(vBar);
      colHdr.appendChild(diffTick);

      colHdr.addEventListener("pointerenter", (ev) => {
        stopAutoAdvance();
        const showPop = ev.pointerType !== "touch";
        setActiveColumn(c, showPop, colHdr);
      });
      colHdr.addEventListener("pointerleave", (ev) => {
        if (ev.pointerType !== "touch") {
          hideTaskPopover();
          clearActiveColumn();
        }
      });
      colHdr.addEventListener("click", (ev) => {
        ev.stopPropagation();
        stopAutoAdvance();
        setActiveColumn(c, true, colHdr);
        const cand = findRepresentativeRolloutInCol(c);
        if (cand) selectRollout(cand.eid);
      });

      taskHdrEls.push(colHdr);
      taskWhiskerEls.push(vWhisker);
      taskDotEls.push(vDot);
      taskHeadersWrap.appendChild(colHdr);
    });

    hdrRow.appendChild(taskHeadersWrap);
    matrixInnerEl.appendChild(hdrRow);

    // 2. Body Rows
    const rowsWrap = document.createElement("div");
    rowsWrap.className = "m-rows";

    DATA.models.forEach((model, r) => {
      if (r === 1) {
        const div = document.createElement("div");
        div.className = "m-divider";
        rowsWrap.appendChild(div);
      }

      const row = document.createElement("div");
      row.className =
        "m-row" +
        (model.isHuman || model.isHighlight ? " is-emphasis" : "") +
        (model.isHighlight ? " is-highlight" : "");

      const mCell = document.createElement("div");
      mCell.className = "m-model-cell";

      const mTop = document.createElement("div");
      mTop.className = "m-model-top";

      const mName = document.createElement("span");
      mName.className = "m-model-name";
      mName.textContent = model.label;

      const mRate = document.createElement("span");
      mRate.className = "m-model-rate";

      mTop.appendChild(mName);
      mTop.appendChild(mRate);

      const hBar = document.createElement("div");
      hBar.className = "m-hbar";

      const hWhisker = document.createElement("div");
      hWhisker.className = "h-whisker";

      const hDot = document.createElement("div");
      hDot.className = "h-dot";

      hBar.appendChild(hWhisker);
      hBar.appendChild(hDot);

      mCell.appendChild(mTop);
      mCell.appendChild(hBar);
      row.appendChild(mCell);

      const rCellsWrap = document.createElement("div");
      rCellsWrap.className = "m-row-cells";
      const rowCellArr = [];

      DATA.tasks.forEach((task, c) => {
        const cell = document.createElement("div");
        cell.className = "m-cell";
        cell.dataset.row = String(r);
        cell.dataset.col = String(c);
        cell.style.setProperty("--col-delay", `${c * 11}ms`);

        cell.addEventListener("pointerenter", (ev) => {
          if (ev.pointerType !== "touch") {
            setActiveColumn(c, false);
          }
        });
        cell.addEventListener("pointerleave", (ev) => {
          if (ev.pointerType !== "touch") {
            clearActiveColumn();
          }
        });

        // Mount all rollout buttons for this cell once
        const allCellRuns = DATA.cells[`${r}:${c}`] || [];
        allCellRuns.forEach((item) => {
          const sub = document.createElement("button");
          sub.type = "button";
          sub.className = "m-sub " + (item.pass ? "pass" : "fail");
          sub.dataset.eid = String(item.eid);
          sub.setAttribute(
            "aria-label",
            `${model.label} on "${task.instruction}": ${item.pass ? "Pass" : "Fail"} (${item.dur}s)`
          );

          sub.addEventListener("pointerenter", (ev) => {
            stopAutoAdvance();
            if (ev.pointerType === "touch") return;
            clearTimeout(hoverTimer);
            hoverTimer = setTimeout(() => {
              selectRollout(item.eid);
            }, 55);
          });

          sub.addEventListener("pointerleave", () => {
            clearTimeout(hoverTimer);
          });

          sub.addEventListener("click", (ev) => {
            ev.stopPropagation();
            stopAutoAdvance();
            clearTimeout(hoverTimer);
            hideTaskPopover();
            selectRollout(item.eid);
            if (ev.isTrusted) {
              trackUI("GitHub: Matrix cell", `${model.label} | ${task.short || task.instruction.slice(0, 40)}`);
            }
          });

          subBtnByEid.set(item.eid, sub);
          cell.appendChild(sub);
        });

        rowCellArr.push(cell);
        rCellsWrap.appendChild(cell);
      });

      row.appendChild(rCellsWrap);
      rowsWrap.appendChild(row);

      rowEls.push(row);
      modelRateEls.push(mRate);
      modelWhiskerEls.push(hWhisker);
      modelDotEls.push(hDot);
      cellEls.push(rowCellArr);
    });

    matrixInnerEl.appendChild(rowsWrap);
  }

  function findRepresentativeRolloutInCol(c) {
    for (let r = 1; r < DATA.models.length; r++) {
      const list = (DATA.cells[`${r}:${c}`] || []).filter((it) => it.wave <= currentWave);
      if (list.length > 0) return list[0];
    }
    const hList = (DATA.cells[`0:${c}`] || []).filter((it) => it.wave <= currentWave);
    return hList[0] || null;
  }

  // Map pass rate (0..100%) to a smooth, muted Easy (teal) -> Medium (amber) -> Hard (rose) perceptual scale
  function difficultyColor(pr) {
    const t = Math.max(0, Math.min(1, (pr - 10) / 80)); // 0 = hardest (~10%), 1 = easiest (~90%)
    // Interpolate HSL or 3-stop RGB: Hard (#be123c / muted rose) -> Mid (#d97706 / warm amber) -> Easy (#0d9488 / teal-emerald)
    let r, g, b;
    if (t < 0.5) {
      const u = t / 0.5;
      r = Math.round(212 + (217 - 212) * u);
      g = Math.round(63 + (142 - 63) * u);
      b = Math.round(86 + (28 - 86) * u);
    } else {
      const u = (t - 0.5) / 0.5;
      r = Math.round(217 + (16 - 217) * u);
      g = Math.round(142 + (158 - 142) * u);
      b = Math.round(28 + (116 - 28) * u);
    }
    return `rgb(${r}, ${g}, ${b})`;
  }

  // Render wave state smoothly without destroying DOM nodes
  function renderWave(isInit) {
    // Update tabs, milestone dots, glider, and prev/next buttons
    waveTabBtns.forEach((btn, idx) => {
      const active = idx === currentWave;
      btn.classList.toggle("active", active);
      btn.classList.toggle("reached", idx <= currentWave);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    prevWaveBtn.disabled = currentWave <= 0;
    nextWaveBtn.disabled = currentWave >= DATA.waves.length - 1;
    updateWaveGlider(Boolean(isInit));

    // Update Task Columns
    DATA.tasks.forEach((task, c) => {
      const tw = task.waves[currentWave];
      const hdr = taskHdrEls[c];
      const wEl = taskWhiskerEls[c];
      const dEl = taskDotEls[c];

      const tickEl = hdr.querySelector(".task-diff-tick");
      if (tw && tw.tested) {
        hdr.classList.remove("untested-wave");
        const lo = Math.max(0, Math.min(100, tw.lo));
        const hi = Math.max(lo, Math.min(100, tw.hi));
        const pr = Math.max(0, Math.min(100, tw.pr));
        const mapPct = (v) => 3 + (v / 100) * 94;
        const bLo = mapPct(lo);
        const bHi = mapPct(hi);
        wEl.style.opacity = "1";
        dEl.style.opacity = "1";
        wEl.style.bottom = `${bLo}%`;
        wEl.style.height = `${Math.max(1.5, bHi - bLo)}%`;
        dEl.style.bottom = `${mapPct(pr)}%`;
        if (tickEl) tickEl.style.background = difficultyColor(pr);
      } else {
        hdr.classList.add("untested-wave");
        wEl.style.opacity = "0";
        dEl.style.opacity = "0";
        if (tickEl) tickEl.style.background = "#e2e8f0";
      }
    });

    // Update Model Rows & Persistent Rollout Cells
    DATA.models.forEach((model, r) => {
      const mw = model.waves[currentWave];
      const rowEl = rowEls[r];
      const rateEl = modelRateEls[r];
      const wEl = modelWhiskerEls[r];
      const dEl = modelDotEls[r];

      if (mw && mw.active) {
        rowEl.classList.remove("inactive-wave");
        animateRateText(r, mw.rate);
        rateEl.title = `${model.label}: ${mw.rate.toFixed(1)}% [95% CI: ${mw.lo.toFixed(1)}%, ${mw.hi.toFixed(1)}%] (${mw.runs} runs)`;

        const mapPct = (v) => 2 + (v / 100) * 96;
        const xLo = mapPct(mw.lo);
        const xHi = mapPct(mw.hi);
        wEl.style.opacity = "1";
        dEl.style.opacity = "1";
        wEl.style.left = `${xLo}%`;
        wEl.style.width = `${Math.max(1, xHi - xLo)}%`;
        dEl.style.left = `${mapPct(mw.rate)}%`;
      } else {
        rowEl.classList.add("inactive-wave");
        animateRateText(r, null);
        rateEl.title = `${model.label}: not yet run`;
        wEl.style.opacity = "0";
        dEl.style.opacity = "0";
      }

      // Toggle persistent rollout sub-boxes smoothly
      DATA.tasks.forEach((_, c) => {
        const cell = cellEls[r][c];
        const allRuns = DATA.cells[`${r}:${c}`] || [];
        let visIdx = 0;
        allRuns.forEach((item) => {
          const btn = subBtnByEid.get(item.eid);
          if (!btn) return;
          const visible = item.wave <= currentWave;
          btn.classList.toggle("is-future", !visible);
          btn.classList.toggle("has-left-gap", visible && visIdx > 0);
          if (visible) visIdx += 1;
        });

        cell.classList.toggle("has-runs", visIdx > 0);
        cell.classList.toggle("vis-2", visIdx === 2);
        cell.classList.toggle("vis-3", visIdx === 3);
        cell.classList.toggle("vis-4", visIdx >= 4);
      });
    });

    // Ensure selected rollout exists in currentWave; otherwise pick a visible rollout
    const curItem = rolloutsByEid.get(selectedEid);
    if (!curItem || curItem.wave > currentWave) {
      const fallback = pickFallbackRolloutForWave(currentWave);
      if (fallback) {
        selectRollout(fallback.eid);
      }
    } else {
      updateRolloutHighlightsAndDock();
    }

    if (!taskPopoverEl.hidden && activeCol !== null) {
      showTaskPopover(activeCol, taskHdrEls[activeCol]);
    }
  }

  function pickFallbackRolloutForWave(w) {
    if (w === DATA.waves.length - 1 && rolloutsByEid.has(DATA.defaultEid)) {
      return rolloutsByEid.get(DATA.defaultEid);
    }
    let best = null;
    let bestScore = -1;
    rolloutsByEid.forEach((it) => {
      if (it.wave > w) return;
      const cellVis = (DATA.cells[`${it.row}:${it.col}`] || []).filter((m) => m.wave <= w);
      const sc = (cellVis.length >= 2 ? 4 : 1) + (it.pass ? 2 : 0) + (it.row > 0 ? 2 : 0);
      if (sc > bestScore) {
        bestScore = sc;
        best = it;
      }
    });
    return best;
  }

  function setWave(w) {
    if (w < 0 || w >= DATA.waves.length || w === currentWave) return;
    currentWave = w;
    renderWave(false);
  }

  // Active Column Hover + Floating Horizontal Popover
  function setActiveColumn(c, showPopover, hdrEl) {
    if (activeCol !== null && activeCol !== c) {
      taskHdrEls[activeCol].classList.remove("col-active");
      cellEls.forEach((rArr) => rArr[activeCol].classList.remove("col-active"));
    }
    activeCol = c;
    taskHdrEls[c].classList.add("col-active");
    cellEls.forEach((rArr) => rArr[c].classList.add("col-active"));

    if (showPopover && hdrEl) {
      showTaskPopover(c, hdrEl);
    }
  }

  function clearActiveColumn() {
    if (activeCol !== null) {
      taskHdrEls[activeCol].classList.remove("col-active");
      cellEls.forEach((rArr) => rArr[activeCol].classList.remove("col-active"));
      activeCol = null;
    }
  }

  function showTaskPopover(c, hdrEl) {
    const task = DATA.tasks[c];
    const tw = task.waves[currentWave];
    if (tw && tw.tested) {
      taskPopoverEl.innerHTML = `
        <div class="tp-title">${escapeHtml(task.instruction)}</div>
        <div class="tp-meta">Pass rate: <strong style="color:#fff">${tw.pr.toFixed(1)}%</strong> [${tw.lo.toFixed(1)}%, ${tw.hi.toFixed(1)}%]</div>
      `;
    } else {
      taskPopoverEl.innerHTML = `
        <div class="tp-title">${escapeHtml(task.instruction)}</div>
        <div class="tp-meta">Not yet run at ${formatRoundedRuns(DATA.waves[currentWave].totalRuns)}</div>
      `;
    }
    taskPopoverEl.hidden = false;

    const cardRect = matrixCardEl.getBoundingClientRect();
    const hdrRect = hdrEl.getBoundingClientRect();
    const vLbl = hdrEl.querySelector(".task-vlabel");
    const anchorRect = vLbl ? vLbl.getBoundingClientRect() : hdrRect;
    const popW = taskPopoverEl.offsetWidth || 240;

    let leftPx = hdrRect.left - cardRect.left + hdrRect.width / 2;
    const minLeft = popW / 2 + 4;
    const maxLeft = cardRect.width - popW / 2 - 4;
    leftPx = Math.max(minLeft, Math.min(maxLeft, leftPx));

    const topPx = Math.max(4, anchorRect.top - cardRect.top - 8);
    taskPopoverEl.style.left = `${leftPx}px`;
    taskPopoverEl.style.top = `${topPx}px`;
  }

  function hideTaskPopover() {
    taskPopoverEl.hidden = true;
  }

  // Select & Play Episode
  function selectRollout(eid) {
    const item = rolloutsByEid.get(eid);
    if (!item) return;
    selectedEid = eid;
    updateRolloutHighlightsAndDock();
  }

  function formatVerdictTab(m, totalInCell) {
    if (totalInCell <= 2) {
      if (m.pass) return `Pass · ${m.dur.toFixed(0)}s`;
      return m.dur >= 239.5 ? "Fail · 240s" : `Fail · ${m.dur.toFixed(0)}s`;
    }
    if (m.pass) return `${m.dur.toFixed(0)}s`;
    return "Fail";
  }

  function updateRolloutHighlightsAndDock() {
    const item = rolloutsByEid.get(selectedEid);
    if (!item) return;

    const model = DATA.models[item.row];
    const task = DATA.tasks[item.col];

    // 1. Highlight selected task column header & single selected rollout box
    taskHdrEls.forEach((hdr, c) => {
      hdr.classList.toggle("is-selected-col", c === item.col);
    });

    subBtnByEid.forEach((btn, bEid) => {
      btn.classList.toggle("is-selected", bEid === selectedEid);
    });

    // 2. Update Video Dock Header
    videoModelEl.textContent = model.label;
    videoTaskPromptEl.textContent = `“${task.instruction}”`;

    // 3. Populate Cell Rollouts Bar
    const cellRuns = (DATA.cells[`${item.row}:${item.col}`] || []).filter((m) => m.wave <= currentWave);
    cellRolloutsBarEl.innerHTML = "";

    if (cellRuns.length <= 1) {
      const prefix = document.createElement("span");
      prefix.className = "rollouts-prefix";
      prefix.textContent = "1 rollout:";
      cellRolloutsBarEl.appendChild(prefix);

      const pill = document.createElement("span");
      pill.className = "rollout-pill single-static";
      const verdictTxt = item.pass
        ? `Pass · ${item.dur.toFixed(1)}s`
        : item.dur >= 239.5
        ? "Fail · 240s cap"
        : `Fail · ${item.dur.toFixed(1)}s`;
      pill.innerHTML = `<span class="r-dot ${item.pass ? "pass" : "fail"}"></span><span>${escapeHtml(verdictTxt)}</span>`;
      cellRolloutsBarEl.appendChild(pill);
    } else {
      const prefix = document.createElement("span");
      prefix.className = "rollouts-prefix";
      prefix.textContent = cellRuns.length >= 4 ? `${cellRuns.length} runs:` : `${cellRuns.length} rollouts:`;
      cellRolloutsBarEl.appendChild(prefix);

      cellRuns.forEach((m, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "rollout-pill" + (m.eid === selectedEid ? " active" : "");
        if (cellRuns.length >= 3) {
          btn.style.padding = "0 6.5px";
        }
        btn.title = `${m.pass ? "Pass" : "Fail"} (${m.dur.toFixed(1)}s)`;
        btn.innerHTML = `<span class="r-dot ${m.pass ? "pass" : "fail"}"></span><span>#${idx + 1} ${escapeHtml(formatVerdictTab(m, cellRuns.length))}</span>`;
        btn.addEventListener("click", (ev) => {
          selectRollout(m.eid);
          if (ev.isTrusted) {
            trackUI("GitHub: Rollout tab", `${model.label} #${idx + 1}`);
          }
        });
        cellRolloutsBarEl.appendChild(btn);
      });
    }

    // 4. Swap video stream cleanly
    if (videoEl.dataset.src !== item.video) {
      videoEl.classList.add("is-switching");
      videoEl.dataset.src = item.video;
      videoEl.src = item.video;
      const playPromise = videoEl.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(() => {});
      }
    }

    // 5. Update 3D Replay Link
    replayLinkEl.href = withForwardedUtm(item.replay);
  }

  function onReplayLinkActivate(ev) {
    if (!ev.isTrusted) return;
    if (ev.type === "auxclick" && ev.button !== 1) return;
    const item = rolloutsByEid.get(selectedEid);
    const model = item ? DATA.models[item.row] : null;
    if (typeof window.plausible === "function") {
      window.plausible("Replay opened", {
        props: {
          benchmark: "droid",
          model: model ? model.label : "unknown",
          from: "GitHub principles"
        }
      });
    }
  }
  replayLinkEl.addEventListener("click", onReplayLinkActivate);
  replayLinkEl.addEventListener("auxclick", onReplayLinkActivate);

  videoEl.addEventListener("loadeddata", () => {
    videoEl.classList.remove("is-switching");
  });

  // Navigation & Interaction Listeners
  prevWaveBtn.addEventListener("click", (ev) => {
    stopAutoAdvance();
    setWave(currentWave - 1);
    if (ev.isTrusted) {
      trackUI("GitHub: Wave step", formatRoundedRuns(DATA.waves[currentWave].totalRuns));
    }
  });
  nextWaveBtn.addEventListener("click", (ev) => {
    stopAutoAdvance();
    setWave(currentWave + 1);
    if (ev.isTrusted) {
      trackUI("GitHub: Wave step", formatRoundedRuns(DATA.waves[currentWave].totalRuns));
    }
  });

  const matrixScrollEl = document.getElementById("matrix-scroll");
  const videoDockEl = document.getElementById("video-dock");
  if (matrixScrollEl) {
    matrixScrollEl.addEventListener("touchstart", stopAutoAdvance, { passive: true });
  }
  if (videoDockEl) {
    videoDockEl.addEventListener("pointerdown", stopAutoAdvance, { passive: true });
  }

  window.addEventListener("resize", () => updateWaveGlider(true));
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => updateWaveGlider(true));
  }

  document.addEventListener("click", () => {
    hideTaskPopover();
    clearActiveColumn();
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      hideTaskPopover();
    }
  });

  // Copy BibTeX
  const copyBtn = document.getElementById("copy-bibtex-btn");
  const bibCode = document.getElementById("bibtex-code");
  if (copyBtn && bibCode) {
    copyBtn.addEventListener("click", (ev) => {
      if (ev.isTrusted) {
        trackUI("GitHub: Copy BibTeX", "2612.16633");
      }
      navigator.clipboard.writeText(bibCode.textContent).then(() => {
        const orig = copyBtn.textContent;
        copyBtn.textContent = "Copied ✓";
        setTimeout(() => {
          copyBtn.textContent = orig;
        }, 1600);
      });
    });
  }

  // Initialize at Wave 0 (1,275 runs), then auto-step every ~2.2s to 3,788 runs unless user interacts
  buildWaveTabs();
  buildMatrixSkeleton();
  renderWave(true);
  scheduleNextAutoWave(3500);
})();
