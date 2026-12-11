(function () {
  // Default Cloud Run backend (override per-session with ?api=http://localhost:8000).
  var DEFAULT_API_URL = "https://othello-backend-btgqre6swa-el.a.run.app";
  var params = new URLSearchParams(window.location.search);
  var API_BASE_URL = (params.get("api") || DEFAULT_API_URL).replace(/\/+$/, "");

  var SIZE = 8;
  var DIRECTIONS = [
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [-1, 1], [1, -1], [1, 1]
  ];
  var DECAY_K = 0.001;
  var MAX_VISITS = 2000;
  var CPUCT_POINTS = 60;
  var CHART_HEIGHT = 220;

  // Game & UI state
  var humanPlayer = -1; // -1 = Black (moves first), 1 = White
  var settings = { numMctsSims: 500, cpuctType: "static", cPuct: 1.5 };
  var showMoveHints = true;
  var showAiHints = false;
  var state = createInitialState();
  var errorMessage = null;
  var hintProbs = null;
  var latencyHistory = [];
  var gameGeneration = 0;
  var hintGeneration = 0;

  // DOM elements
  var boardEl = document.getElementById("board");
  var badgeBlackEl = document.getElementById("badge-black");
  var badgeWhiteEl = document.getElementById("badge-white");
  var blackScoreEl = document.getElementById("score-black");
  var whiteScoreEl = document.getElementById("score-white");
  var statusEl = document.getElementById("status-text");
  var newGameBtn = document.getElementById("new-game-btn");
  var simsEl = document.getElementById("mcts-sims");
  var cpuctValEl = document.getElementById("cpuct-val");
  var moveHintsEl = document.getElementById("move-hints");
  var aiHintsEl = document.getElementById("ai-hints");
  var modelCardEl = document.getElementById("model-card");
  var modelArchEl = document.getElementById("model-arch");
  var modelVersionEl = document.getElementById("model-version");
  var modelParamsEl = document.getElementById("model-params");
  var diagnosticsGridEl = document.getElementById("diagnostics-grid");
  var timingChartEl = document.getElementById("timing-chart");
  var cpuctBlockEl = document.getElementById("cpuct-chart-block");
  var cpuctSubtitleEl = document.getElementById("cpuct-chart-subtitle");
  var cpuctChartEl = document.getElementById("cpuct-chart");

  // --- Othello rules (mirrors backend/board/othello_bit_board.py) ---
  function toIndex(r, c) {
    return r * SIZE + c;
  }

  function inBounds(r, c) {
    return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
  }

  function createInitialBoard() {
    var board = new Array(SIZE * SIZE).fill(0);
    board[toIndex(3, 3)] = 1;
    board[toIndex(4, 4)] = 1;
    board[toIndex(3, 4)] = -1;
    board[toIndex(4, 3)] = -1;
    return board;
  }

  function createInitialState() {
    return {
      board: createInitialBoard(),
      currentPlayer: -1,
      gameOver: false,
      lastMove: null
    };
  }

  function flipsForMove(board, row, col, player) {
    if (board[toIndex(row, col)] !== 0) return [];
    var flips = [];
    for (var i = 0; i < DIRECTIONS.length; i++) {
      var dr = DIRECTIONS[i][0];
      var dc = DIRECTIONS[i][1];
      var line = [];
      var r = row + dr;
      var c = col + dc;
      while (inBounds(r, c) && board[toIndex(r, c)] === -player) {
        line.push(toIndex(r, c));
        r += dr;
        c += dc;
      }
      if (line.length > 0 && inBounds(r, c) && board[toIndex(r, c)] === player) {
        for (var j = 0; j < line.length; j++) flips.push(line[j]);
      }
    }
    return flips;
  }

  function getValidMoves(board, player) {
    var moves = [];
    for (var r = 0; r < SIZE; r++) {
      for (var c = 0; c < SIZE; c++) {
        if (flipsForMove(board, r, c, player).length > 0) {
          moves.push({ row: r, col: c });
        }
      }
    }
    return moves;
  }

  function hasValidMoves(board, player) {
    return getValidMoves(board, player).length > 0;
  }

  function applyMove(board, move, player) {
    var flips = flipsForMove(board, move.row, move.col, player);
    var next = board.slice();
    next[toIndex(move.row, move.col)] = player;
    for (var i = 0; i < flips.length; i++) next[flips[i]] = player;
    return next;
  }

  function advanceTurn(cur, move) {
    if (cur.gameOver) return cur;
    var board = applyMove(cur.board, move, cur.currentPlayer);
    var nextPlayer = -cur.currentPlayer;
    var gameOver = false;
    if (!hasValidMoves(board, nextPlayer)) {
      nextPlayer = -nextPlayer;
      if (!hasValidMoves(board, nextPlayer)) {
        gameOver = true;
      }
    }
    return { board: board, currentPlayer: nextPlayer, gameOver: gameOver, lastMove: move };
  }

  // --- API client ---
  function OthelloApiError(message) {
    this.name = "OthelloApiError";
    this.message = message;
  }
  OthelloApiError.prototype = Object.create(Error.prototype);

  function friendlyErrorMessage(err) {
    if (err instanceof OthelloApiError) return err.message;
    return "Couldn't reach the model.";
  }

  function engineParams() {
    return {
      num_mcts_sims: settings.numMctsSims,
      cpuct_type: settings.cpuctType,
      c_puct: settings.cPuct
    };
  }

  function requestAiMove(board, player) {
    var body = Object.assign({ board: board, player: player }, engineParams());
    return fetch(API_BASE_URL + "/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) throw new OthelloApiError("Othello backend returned " + res.status);
      return res.json();
    });
  }

  function requestHints(board, player) {
    var body = Object.assign({ board: board, player: player }, engineParams());
    return fetch(API_BASE_URL + "/hints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.ok) throw new OthelloApiError("Othello backend returned " + res.status);
      return res.json();
    });
  }

  function formatParams(n) {
    if (typeof n !== "number" || isNaN(n)) return "";
    if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
    if (n >= 1000) return (n / 1000).toFixed(1) + "K";
    return String(n);
  }

  function checkHealth() {
    fetch(API_BASE_URL + "/health")
      .then(function (res) {
        if (!res.ok) throw new OthelloApiError("Othello backend returned " + res.status);
        return res.json();
      })
      .then(function (data) {
        modelArchEl.textContent = data.architecture || "";
        modelVersionEl.textContent = data.model_version || "";
        modelParamsEl.textContent = formatParams(data.parameter_count);
        modelCardEl.hidden = false;
      })
      .catch(function () {
        modelCardEl.hidden = true;
      });
  }

  // --- SVG Charts (TimingChart & CpuctChart) ---
  function niceTicks(maxVal, count) {
    if (maxVal <= 0) return [0, 1];
    var rough = maxVal / Math.max(1, count);
    var mag = Math.pow(10, Math.floor(Math.log10(rough)));
    var norm = rough / mag;
    var step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
    step *= mag;
    var top = Math.ceil(maxVal / step) * step;
    var ticks = [];
    for (var v = 0; v <= top + step * 0.001; v += step) {
      ticks.push(Number(v.toFixed(4)));
    }
    return ticks;
  }

  function formatTick(v) {
    if (Math.abs(v - Math.round(v)) < 1e-6) return String(Math.round(v));
    return String(Number(v.toFixed(2)));
  }

  function renderLineChart(container, opts) {
    var width = container.clientWidth || 440;
    var height = CHART_HEIGHT;
    var pad = { top: 8, right: 12, bottom: 28, left: 48 };
    var plotW = Math.max(10, width - pad.left - pad.right);
    var plotH = Math.max(10, height - pad.top - pad.bottom);

    var data = opts.data;
    var yMaxRaw = 0;
    for (var i = 0; i < data.length; i++) {
      if (data[i].y > yMaxRaw) yMaxRaw = data[i].y;
    }
    var yTicks = niceTicks(yMaxRaw > 0 ? yMaxRaw : (opts.emptyYMax || 4), 4);
    var yMax = yTicks[yTicks.length - 1];

    var xMin = data.length > 0 ? data[0].x : 0;
    var xMax = data.length > 1 ? data[data.length - 1].x : xMin + 1;

    function mapX(x) {
      if (data.length <= 1) return pad.left + plotW / 2;
      return pad.left + ((x - xMin) / (xMax - xMin)) * plotW;
    }

    function mapY(y) {
      return pad.top + plotH - (y / yMax) * plotH;
    }

    var svgParts = [];
    svgParts.push('<svg class="chart-svg" viewBox="0 0 ' + width + " " + height + '" role="img" aria-label="' + opts.ariaLabel + '">');

    // Horizontal dashed gridlines & Y ticks
    for (var t = 0; t < yTicks.length; t++) {
      var val = yTicks[t];
      var yPos = mapY(val);
      svgParts.push(
        '<line x1="' + pad.left + '" y1="' + yPos.toFixed(1) + '" x2="' + (width - pad.right) + '" y2="' + yPos.toFixed(1) +
        '" stroke="var(--line)" stroke-dasharray="3 3" stroke-width="1"/>'
      );
      svgParts.push(
        '<text x="' + (pad.left - 8) + '" y="' + (yPos + 4).toFixed(1) +
        '" text-anchor="end" font-size="12" fill="var(--muted)">' + formatTick(val) + "</text>"
      );
    }

    // Axis lines
    svgParts.push(
      '<line x1="' + pad.left + '" y1="' + (pad.top + plotH) + '" x2="' + (width - pad.right) + '" y2="' + (pad.top + plotH) +
      '" stroke="var(--line)" stroke-width="1"/>'
    );
    svgParts.push(
      '<line x1="' + pad.left + '" y1="' + pad.top + '" x2="' + pad.left + '" y2="' + (pad.top + plotH) +
      '" stroke="var(--line)" stroke-width="1"/>'
    );

    // X ticks
    var xTickIndices = [];
    if (opts.xTicks) {
      for (var xi = 0; xi < opts.xTicks.length; xi++) {
        var xv = opts.xTicks[xi];
        var xp = pad.left + ((xv - xMin) / (xMax - xMin)) * plotW;
        svgParts.push(
          '<text x="' + xp.toFixed(1) + '" y="' + (pad.top + plotH + 15) +
          '" text-anchor="middle" font-size="12" fill="var(--muted)">' + xv + "</text>"
        );
      }
    } else if (data.length > 0) {
      var step = Math.max(1, Math.ceil(data.length / 8));
      for (var k = 0; k < data.length; k += step) xTickIndices.push(k);
      if (xTickIndices[xTickIndices.length - 1] !== data.length - 1) xTickIndices.push(data.length - 1);
      for (var j = 0; j < xTickIndices.length; j++) {
        var pt = data[xTickIndices[j]];
        svgParts.push(
          '<text x="' + mapX(pt.x).toFixed(1) + '" y="' + (pad.top + plotH + 15) +
          '" text-anchor="middle" font-size="12" fill="var(--muted)">' + pt.x + "</text>"
        );
      }
    }

    // X axis label
    svgParts.push(
      '<text x="' + (pad.left + plotW / 2).toFixed(1) + '" y="' + (height - 1) +
      '" text-anchor="middle" font-size="12" fill="var(--muted)">' + opts.xLabel + "</text>"
    );

    // Cursor line & active dot placeholders
    svgParts.push('<line class="chart-cursor" x1="0" y1="' + pad.top + '" x2="0" y2="' + (pad.top + plotH) + '" stroke="var(--accent)" stroke-width="1" stroke-dasharray="3 3" opacity="0"/>');

    // Line & points
    if (data.length > 1) {
      var d = data
        .map(function (pt, idx) {
          return (idx === 0 ? "M" : "L") + mapX(pt.x).toFixed(1) + "," + mapY(pt.y).toFixed(1);
        })
        .join(" ");
      svgParts.push('<path d="' + d + '" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>');
    }

    if (opts.showDots && data.length > 0) {
      for (var m = 0; m < data.length; m++) {
        svgParts.push(
          '<circle cx="' + mapX(data[m].x).toFixed(1) + '" cy="' + mapY(data[m].y).toFixed(1) +
          '" r="3" fill="var(--accent)"/>'
        );
      }
    }

    svgParts.push('<circle class="chart-active-dot" cx="0" cy="0" r="5" fill="var(--accent)" opacity="0"/>');
    svgParts.push('<rect class="chart-hit" x="' + pad.left + '" y="' + pad.top + '" width="' + plotW + '" height="' + plotH + '" fill="transparent"/>');
    svgParts.push("</svg>");

    container.innerHTML = svgParts.join("") + '<div class="chart-tooltip" hidden></div>';

    if (data.length === 0) return;

    var svg = container.querySelector(".chart-svg");
    var hit = container.querySelector(".chart-hit");
    var cursorLine = container.querySelector(".chart-cursor");
    var activeDot = container.querySelector(".chart-active-dot");
    var tooltip = container.querySelector(".chart-tooltip");

    hit.addEventListener("mousemove", function (e) {
      var rect = svg.getBoundingClientRect();
      var relX = ((e.clientX - rect.left) / rect.width) * width;
      var bestIdx = 0;
      var bestDist = Infinity;
      for (var idx = 0; idx < data.length; idx++) {
        var dist = Math.abs(mapX(data[idx].x) - relX);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      }
      var pt = data[bestIdx];
      var px = mapX(pt.x);
      var py = mapY(pt.y);

      cursorLine.setAttribute("x1", px.toFixed(1));
      cursorLine.setAttribute("x2", px.toFixed(1));
      cursorLine.setAttribute("opacity", "1");
      activeDot.setAttribute("cx", px.toFixed(1));
      activeDot.setAttribute("cy", py.toFixed(1));
      activeDot.setAttribute("opacity", "1");

      tooltip.innerHTML =
        '<div class="chart-tooltip-label">' + opts.formatLabel(pt.x) + "</div>" +
        '<div class="chart-tooltip-item">' + opts.formatValue(pt.y) + "</div>";
      tooltip.hidden = false;

      var leftPx = (px / width) * rect.width;
      var topPx = (py / height) * rect.height;
      var clampedLeft = Math.max(56, Math.min(rect.width - 56, leftPx));
      tooltip.style.left = clampedLeft + "px";
      tooltip.style.top = Math.max(44, topPx) + "px";
    });

    hit.addEventListener("mouseleave", function () {
      cursorLine.setAttribute("opacity", "0");
      activeDot.setAttribute("opacity", "0");
      tooltip.hidden = true;
    });
  }

  function renderTimingChart() {
    var data = latencyHistory.map(function (ms, idx) {
      return { x: idx + 1, y: Math.round(ms) };
    });
    renderLineChart(timingChartEl, {
      data: data,
      xLabel: "Move",
      ariaLabel: "Response time chart",
      showDots: true,
      emptyYMax: 100,
      formatLabel: function (x) { return "Move " + x; },
      formatValue: function (y) { return "Response time: " + y + "ms"; }
    });
  }

  function expScale(visits, start, approach) {
    return approach + (start - approach) * Math.exp(-DECAY_K * visits);
  }

  function renderCpuctChart() {
    if (settings.cpuctType === "static") {
      cpuctBlockEl.hidden = true;
      diagnosticsGridEl.classList.remove("has-two");
      return;
    }

    cpuctBlockEl.hidden = false;
    diagnosticsGridEl.classList.add("has-two");
    cpuctSubtitleEl.textContent =
      "How c_puct itself changes as a position gets visited more, given the current " +
      settings.cpuctType + " setting and c_puct value.";

    var start = settings.cpuctType === "increment" ? 0.5 : settings.cPuct;
    var approach = settings.cpuctType === "increment" ? settings.cPuct : 0.5;
    var data = [];
    for (var i = 0; i <= CPUCT_POINTS; i++) {
      var visits = Math.round((i / CPUCT_POINTS) * MAX_VISITS);
      data.push({ x: visits, y: Number(expScale(visits, start, approach).toFixed(3)) });
    }

    renderLineChart(cpuctChartEl, {
      data: data,
      xLabel: "Visits",
      xTicks: [0, 500, 1000, 1500, 2000],
      ariaLabel: "c_puct schedule chart",
      showDots: false,
      emptyYMax: 2,
      formatLabel: function (x) { return x + " visits"; },
      formatValue: function (y) { return "c_puct: " + y; }
    });
  }

  // --- Rendering ---
  function renderStatus() {
    var blackCount = 0;
    var whiteCount = 0;
    for (var i = 0; i < state.board.length; i++) {
      if (state.board[i] === -1) blackCount++;
      else if (state.board[i] === 1) whiteCount++;
    }
    blackScoreEl.textContent = String(blackCount);
    whiteScoreEl.textContent = String(whiteCount);
    badgeBlackEl.setAttribute("aria-label", "Black: " + blackCount);
    badgeWhiteEl.setAttribute("aria-label", "White: " + whiteCount);

    var aiPlayer = -humanPlayer;
    var aiThinking = !state.gameOver && state.currentPlayer === aiPlayer && errorMessage === null;

    var status;
    if (errorMessage) {
      status = "Error: " + errorMessage;
    } else if (state.gameOver) {
      if (blackCount === whiteCount) status = "It's a draw.";
      else status = (blackCount > whiteCount ? "Black" : "White") + " wins.";
    } else if (aiThinking) {
      status = "AI is thinking...";
    } else if (state.currentPlayer === humanPlayer) {
      status = "Your move.";
    } else {
      status = "AI's move.";
    }

    statusEl.textContent = status;
  }

  function renderBoard() {
    var isHumanTurn = !state.gameOver && state.currentPlayer === humanPlayer;
    var legalMoves = isHumanTurn ? getValidMoves(state.board, humanPlayer) : [];
    var legalSet = {};
    for (var k = 0; k < legalMoves.length; k++) {
      legalSet[toIndex(legalMoves[k].row, legalMoves[k].col)] = true;
    }

    var frag = document.createDocumentFragment();
    for (var index = 0; index < SIZE * SIZE; index++) {
      var r = Math.floor(index / SIZE);
      var c = index % SIZE;
      var value = state.board[index];
      var isLegal = Boolean(legalSet[index]);
      var hintProb = hintProbs ? hintProbs[index] : 0;
      var highlighted = hintProb > 0;

      var cell = document.createElement("button");
      cell.type = "button";
      cell.className = "cell";
      cell.disabled = !isLegal;
      cell.setAttribute(
        "aria-label",
        value === 1 ? "White piece" : value === -1 ? "Black piece" : isLegal ? "Legal move" : "Empty"
      );

      if (highlighted) {
        var alpha = Math.min(0.2 + hintProb * 0.7, 0.9);
        var tint = "rgba(229, 166, 26, " + alpha.toFixed(3) + ")";
        cell.style.background = "linear-gradient(" + tint + ", " + tint + "), var(--board-cell)";
      }

      if (value !== 0) {
        var disc = document.createElement("span");
        disc.className = "disc " + (value === 1 ? "disc-white" : "disc-black");
        cell.appendChild(disc);
      } else if (isLegal && showMoveHints && !highlighted) {
        var dot = document.createElement("span");
        dot.className = "move-dot";
        cell.appendChild(dot);
      }

      (function (row, col) {
        cell.addEventListener("click", function () {
          playHumanMove({ row: row, col: col });
        });
      })(r, c);

      frag.appendChild(cell);
    }

    boardEl.innerHTML = "";
    boardEl.appendChild(frag);
  }

  function render() {
    renderStatus();
    renderBoard();
  }

  // --- Turn & Hints coordination ---
  function triggerAiTurnIfNeeded() {
    var aiPlayer = -humanPlayer;
    if (state.gameOver || state.currentPlayer !== aiPlayer) return;
    if (!hasValidMoves(state.board, aiPlayer)) return;

    var gen = ++gameGeneration;
    errorMessage = null;
    hintProbs = null;
    render();

    requestAiMove(state.board, aiPlayer)
      .then(function (data) {
        if (gen !== gameGeneration) return;
        if (typeof data.elapsed_ms === "number") {
          latencyHistory.push(data.elapsed_ms);
          renderTimingChart();
        }
        if (data.move === 64) {
          render();
          return;
        }
        var move = { row: Math.floor(data.move / SIZE), col: data.move % SIZE };
        state = advanceTurn(state, move);
        render();
        if (!state.gameOver && state.currentPlayer === aiPlayer) {
          triggerAiTurnIfNeeded();
        } else {
          refreshAiHints();
        }
      })
      .catch(function (err) {
        if (gen !== gameGeneration) return;
        errorMessage = friendlyErrorMessage(err);
        render();
      });
  }

  function refreshAiHints() {
    var isHumanTurn = !state.gameOver && state.currentPlayer === humanPlayer;
    if (!showAiHints || !isHumanTurn) {
      hintGeneration++;
      hintProbs = null;
      renderBoard();
      return;
    }

    var gen = ++hintGeneration;
    hintProbs = null;
    renderBoard();

    requestHints(state.board, humanPlayer)
      .then(function (data) {
        if (gen !== hintGeneration) return;
        hintProbs = Array.isArray(data.probs) ? data.probs : null;
        renderBoard();
      })
      .catch(function () {
        if (gen !== hintGeneration) return;
        hintProbs = null;
      });
  }

  function playHumanMove(move) {
    if (state.gameOver || state.currentPlayer !== humanPlayer) return;
    var legal = getValidMoves(state.board, humanPlayer);
    var ok = legal.some(function (m) {
      return m.row === move.row && m.col === move.col;
    });
    if (!ok) return;

    errorMessage = null;
    hintProbs = null;
    hintGeneration++;
    state = advanceTurn(state, move);
    render();

    if (!state.gameOver && state.currentPlayer !== humanPlayer) {
      triggerAiTurnIfNeeded();
    } else {
      refreshAiHints();
    }
  }

  function resetGame() {
    gameGeneration++;
    hintGeneration++;
    state = createInitialState();
    errorMessage = null;
    hintProbs = null;
    latencyHistory = [];
    render();
    renderTimingChart();
    triggerAiTurnIfNeeded();
    refreshAiHints();
  }

  function onSettingsChanged() {
    renderCpuctChart();
    renderTimingChart();
    var aiPlayer = -humanPlayer;
    if (!state.gameOver && state.currentPlayer === aiPlayer) {
      triggerAiTurnIfNeeded();
    } else {
      refreshAiHints();
    }
  }

  // --- Custom Dropdown wiring ---
  function initDropdown(rootEl, onChange) {
    var trigger = rootEl.querySelector(".dropdown-trigger");
    var labelEl = rootEl.querySelector(".dropdown-text");
    var menu = rootEl.querySelector(".dropdown-menu");
    var options = Array.prototype.slice.call(rootEl.querySelectorAll(".dropdown-option"));

    function setOpen(open) {
      menu.hidden = !open;
      trigger.setAttribute("aria-expanded", String(open));
    }

    trigger.addEventListener("click", function () {
      var wasOpen = !menu.hidden;
      closeAllDropdowns();
      setOpen(!wasOpen);
    });

    options.forEach(function (opt) {
      opt.addEventListener("click", function () {
        var val = opt.getAttribute("data-value");
        rootEl.setAttribute("data-value", val);
        labelEl.textContent = opt.textContent;
        options.forEach(function (o) {
          var sel = o === opt;
          o.classList.toggle("is-selected", sel);
          o.setAttribute("aria-selected", String(sel));
        });
        setOpen(false);
        onChange(val);
      });
    });

    return { close: function () { setOpen(false); } };
  }

  var dropdowns = [];
  function closeAllDropdowns() {
    dropdowns.forEach(function (d) { d.close(); });
  }

  document.addEventListener("pointerdown", function (e) {
    if (!e.target.closest(".dropdown")) closeAllDropdowns();
  });

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeAllDropdowns();
  });

  dropdowns.push(
    initDropdown(document.getElementById("dropdown-play-as"), function (val) {
      var nextPlayer = Number(val) === 1 ? 1 : -1;
      if (nextPlayer !== humanPlayer) {
        humanPlayer = nextPlayer;
        resetGame();
      }
    })
  );

  dropdowns.push(
    initDropdown(document.getElementById("dropdown-cpuct-type"), function (val) {
      settings.cpuctType = val;
      onSettingsChanged();
    })
  );

  // --- NumberField wiring (string-buffered, clamps only on blur) ---
  function initNumberField(input, min, max, isInt, onValidChange) {
    input.addEventListener("input", function () {
      var raw = input.value.trim();
      var parsed = Number(raw);
      if (raw !== "" && !isNaN(parsed) && parsed >= min && parsed <= max) {
        onValidChange(isInt ? Math.round(parsed) : parsed);
      }
    });

    input.addEventListener("blur", function () {
      var parsed = Number(input.value);
      var clamped = isNaN(parsed) ? min : Math.min(max, Math.max(min, parsed));
      var finalVal = isInt ? Math.round(clamped) : Number(clamped.toFixed(2));
      input.value = String(finalVal);
      onValidChange(finalVal);
    });
  }

  initNumberField(simsEl, 1, 5000, true, function (v) {
    if (v !== settings.numMctsSims) {
      settings.numMctsSims = v;
      onSettingsChanged();
    }
  });

  initNumberField(cpuctValEl, 0.1, 5, false, function (v) {
    if (v !== settings.cPuct) {
      settings.cPuct = v;
      onSettingsChanged();
    }
  });

  // --- Toggles & button ---
  moveHintsEl.addEventListener("change", function () {
    showMoveHints = moveHintsEl.checked;
    renderBoard();
  });

  aiHintsEl.addEventListener("change", function () {
    showAiHints = aiHintsEl.checked;
    refreshAiHints();
  });

  newGameBtn.addEventListener("click", resetGame);

  // Re-render charts on viewport resize so SVGs stay crisp
  var resizeTimer = null;
  window.addEventListener("resize", function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      renderTimingChart();
      renderCpuctChart();
    }, 80);
  });

  // Initial boot
  render();
  renderTimingChart();
  renderCpuctChart();
  checkHealth();
})();
