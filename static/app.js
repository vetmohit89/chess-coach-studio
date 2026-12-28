/* Replay & Revise — Interactive Chess Coaching Studio */

const FILES = "abcdefgh";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// ---------------------------------------------------------------------------
// App State
// ---------------------------------------------------------------------------
const App = {
  mode: "replay", // "replay" | "spar" | "quiz"
  pgns: [],
  currentPgn: "",
  students: [],
  currentStudent: "",
  games: [],
  gameData: null,       // Full analyzed game object
  ply: 0,               // 0..moves.length (index into gameData.moves)
  boardFen: START_FEN,
  legalMoves: [],
  inCheck: false,
  turn: "w",
  flipped: false,
  selectedSq: null,
  arrows: [],
  highlights: {},
  hintSq: null,
  revisingMove: null,   // Move object when paused for revision
  revisedFen: null,     // Position after student's revised move
  pendingPromo: null,   // {from, to}

  // Sparring State
  sparOriginFen: null,
  sparHistory: [],      // [{fen, san, side, cp_white, eval_white}]
  sparStudentColor: "w",
  botBusy: false,

  // Quiz State
  mistakes: [],
  activeQuizIndex: -1,

  // Eval Bar State
  lastEval: { cpWhite: 0, labelText: "0.0" },
};

// ---------------------------------------------------------------------------
// API Helpers
// ---------------------------------------------------------------------------
async function apiGet(url) {
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function apiPost(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ---------------------------------------------------------------------------
// Crisp Tournament Staunton SVG Pieces
// ---------------------------------------------------------------------------
function pieceSVG(code) {
  const isW = code === code.toUpperCase();
  const fill = isW ? "#ffffff" : "#1e1e1e";
  const stroke = isW ? "#1a1a1a" : "#f3f4f6";
  const detail = isW ? "#1a1a1a" : "#e5e7eb";
  const p = code.toLowerCase();
  const shapes = {
    p: `<circle cx="22.5" cy="14" r="5" fill="${fill}" stroke="${stroke}" stroke-width="2"/>
        <path d="M16 22c0-2.5 2.5-4 6.5-4s6.5 1.5 6.5 4c0 2-1.5 3.5-2.5 5l3.5 8H15l3.5-8c-1-1.5-2.5-3-2.5-5z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <rect x="12" y="34.5" width="21" height="3.5" rx="1.5" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`,
    r: `<path d="M11 10h4v4h5v-4h5v4h5v-4h4v7l-3 3v12l3 3v3H11v-3l3-3V20l-3-3v-7z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <line x1="14" y1="20" x2="31" y2="20" stroke="${detail}" stroke-width="1.5"/>
        <line x1="14" y1="32" x2="31" y2="32" stroke="${detail}" stroke-width="1.5"/>`,
    n: `<path d="M14 36h18v-3l-2-2c1-5 1-11-3-16-2-2.5-4-4-7-4l-1-3-3 3c-2 1-4 4-5 7l2 2 4-1 2 2c-3 3-5 7-5 12v3z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <circle cx="17.5" cy="17.5" r="1.4" fill="${detail}"/>`,
    b: `<circle cx="22.5" cy="9.5" r="2.5" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>
        <path d="M15 26c0-6 3.5-11 7.5-13.5 4 2.5 7.5 7.5 7.5 13.5 0 2.5-1.5 4.5-3.5 5.5l2.5 4.5H16l2.5-4.5C16.5 30.5 15 28.5 15 26z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M20 20h5M22.5 17.5v5" stroke="${detail}" stroke-width="1.8" stroke-linecap="round"/>
        <rect x="12" y="35" width="21" height="3" rx="1.2" fill="${fill}" stroke="${stroke}" stroke-width="1.8"/>`,
    q: `<circle cx="9" cy="14" r="2.2" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>
        <circle cx="16" cy="10" r="2.2" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>
        <circle cx="22.5" cy="9" r="2.2" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>
        <circle cx="29" cy="10" r="2.2" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>
        <circle cx="36" cy="14" r="2.2" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>
        <path d="M10 16.5l4 15.5h17l4-15.5-6.5 7.5-6-11.5-6 11.5-6.5-7.5z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <rect x="12" y="33" width="21" height="4.5" rx="1.5" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`,
    k: `<path d="M22.5 6v7M19 9.5h7" stroke="${stroke}" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M13 24c0-5 3.5-8.5 7-8.5 1.2 0 2 .6 2.5 1.5.5-.9 1.3-1.5 2.5-1.5 3.5 0 7 3.5 7 8.5 0 4-2.5 7-4 9H17c-1.5-2-4-5-4-9z" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
        <rect x="13" y="33.5" width="19" height="4" rx="1.5" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`,
  };
  return `<svg class="piece-svg" viewBox="0 0 45 45">${shapes[p]}</svg>`;
}

// ---------------------------------------------------------------------------
// FEN & Board Rendering
// ---------------------------------------------------------------------------
function parseFenGrid(fen) {
  const parts = fen.split(" ");
  const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
  const rows = parts[0].split("/");
  for (let r = 0; r < 8; r++) {
    let c = 0;
    for (const ch of rows[r]) {
      if (ch >= "1" && ch <= "8") c += parseInt(ch, 10);
      else { grid[7 - r][c] = ch; c++; }
    }
  }
  return { grid, turn: parts[1] || "w" };
}

function sqToRC(sq) { return [parseInt(sq[1], 10) - 1, FILES.indexOf(sq[0])]; }
function rcToSq(r, c) { return FILES[c] + (r + 1); }

async function setBoardFen(fen, { clearOverlays = true } = {}) {
  App.boardFen = fen;
  App.selectedSq = null;
  if (clearOverlays) {
    App.arrows = [];
    App.highlights = {};
    App.hintSq = null;
  }
  const info = await apiPost("/api/legal-moves", { fen });
  App.legalMoves = info.legal_moves;
  App.turn = info.turn;
  App.inCheck = info.in_check;
  document.getElementById("turn-indicator").textContent = info.is_game_over
    ? info.game_over_reason
    : (info.turn === "w" ? "⚪ White to move" : "⚫ Black to move");
  renderBoard();
}

function formatEvalShort(cpWhite, labelText) {
  if (labelText && (labelText.includes("M") || labelText === "#")) {
    return labelText.replace("M0", "#").replace("-#", "#");
  }
  const pawns = cpWhite / 100;
  if (Math.abs(pawns) < 0.05) return "0.0";
  return pawns > 0 ? `+${pawns.toFixed(1)}` : pawns.toFixed(1);
}

function setEvalBar(cpWhite, labelText) {
  App.lastEval = { cpWhite, labelText };
  renderEvalBar();
}

function renderEvalBar() {
  const { cpWhite, labelText } = App.lastEval || { cpWhite: 0, labelText: "0.0" };
  const pawns = cpWhite / 100;
  const whitePct = Math.max(5, Math.min(95, 50 + (pawns / 8) * 45));
  const fill = document.getElementById("eval-fill-white");
  const lbl = document.getElementById("eval-label");
  const bar = fill.parentElement;

  fill.style.height = whitePct + "%";
  // Anchor White's fill to whichever side of the board White occupies
  if (App.flipped) {
    // Black at bottom, White at top -> White fill at top, Black grows upward from bottom
    fill.style.marginTop = "0";
    fill.style.marginBottom = "auto";
  } else {
    // White at bottom, Black at top -> White fill at bottom, grows upward from bottom
    fill.style.marginTop = "auto";
    fill.style.marginBottom = "0";
  }

  const txt = formatEvalShort(cpWhite, labelText);
  lbl.textContent = txt;
  const whiteAhead = cpWhite >= 0;
  // Place label on the winning side's end of the bar with guaranteed contrast
  const labelAtTop = App.flipped ? whiteAhead : !whiteAhead;
  if (labelAtTop) {
    lbl.style.top = "5px";
    lbl.style.bottom = "auto";
  } else {
    lbl.style.bottom = "5px";
    lbl.style.top = "auto";
  }
  lbl.style.color = whiteAhead ? "#111827" : "#f8fafc";

  const who = Math.abs(cpWhite) < 25
    ? "Equal position"
    : (whiteAhead ? `White ahead (${txt})` : `Black ahead (${txt})`);
  bar.title = `Stockfish Evaluation: ${who} (+ favors White, - favors Black)`;
}

function drawArrows() {
  const svg = document.getElementById("arrow-layer");
  svg.innerHTML = `<defs>
    <marker id="arr-green" markerWidth="4" markerHeight="4" refX="2.3" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 Z" fill="#16a34a"/></marker>
    <marker id="arr-red"   markerWidth="4" markerHeight="4" refX="2.3" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 Z" fill="#ef4444"/></marker>
    <marker id="arr-blue"  markerWidth="4" markerHeight="4" refX="2.3" refY="2" orient="auto"><path d="M0,0 L4,2 L0,4 Z" fill="#3b82f6"/></marker>
  </defs>`;
  for (const a of App.arrows) {
    if (!a.from || !a.to) continue;
    const [sr, sc] = sqToRC(a.from);
    const [tr, tc] = sqToRC(a.to);
    const x1 = (App.flipped ? 7 - sc : sc) * 58 + 29;
    const y1 = (App.flipped ? sr : 7 - sr) * 58 + 29;
    const x2 = (App.flipped ? 7 - tc : tc) * 58 + 29;
    const y2 = (App.flipped ? tr : 7 - tr) * 58 + 29;
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
    const ex = x2 - (dx / len) * 12, ey = y2 - (dy / len) * 12;
    const colMap = { green: "#16a34a", red: "#ef4444", blue: "#3b82f6" };
    const color = colMap[a.color] || "#16a34a";
    const marker = `url(#arr-${a.color || "green"})`;
    svg.innerHTML += `<line x1="${x1}" y1="${y1}" x2="${ex}" y2="${ey}" stroke="${color}" stroke-width="8" stroke-opacity="0.82" stroke-linecap="round" marker-end="${marker}"/>`;
  }
}

function renderBoard() {
  const { grid, turn } = parseFenGrid(App.boardFen);
  const el = document.getElementById("board");
  el.innerHTML = "";

  const legalDests = App.selectedSq
    ? new Set(App.legalMoves.filter(u => u.startsWith(App.selectedSq)).map(u => u.slice(2, 4)))
    : new Set();

  for (let dr = 0; dr < 8; dr++) {
    for (let dc = 0; dc < 8; dc++) {
      const r = App.flipped ? dr : 7 - dr;
      const c = App.flipped ? 7 - dc : dc;
      const sq = rcToSq(r, c);
      const isLight = (r + c) % 2 === 1;
      const pc = grid[r][c];

      const div = document.createElement("div");
      let cls = `sq ${isLight ? "sq-light" : "sq-dark"}`;
      if (App.selectedSq === sq) cls += " sq-sel";
      if (App.highlights[sq]) cls += ` sq-${App.highlights[sq]}`;
      if (App.hintSq === sq) cls += " sq-hint";
      if (App.inCheck && pc && ((turn === "w" && pc === "K") || (turn === "b" && pc === "k"))) {
        cls += " sq-check";
      }
      div.className = cls;
      div.onclick = () => onSquareClick(sq);

      if (dc === 0) {
        const rk = document.createElement("span");
        rk.className = `coord-rank ${isLight ? "coord-on-light" : "coord-on-dark"}`;
        rk.textContent = r + 1;
        div.appendChild(rk);
      }
      if (dr === 7) {
        const fl = document.createElement("span");
        fl.className = `coord-file ${isLight ? "coord-on-light" : "coord-on-dark"}`;
        fl.textContent = FILES[c];
        div.appendChild(fl);
      }

      if (pc) div.innerHTML += pieceSVG(pc);

      if (legalDests.has(sq)) {
        const ind = document.createElement("div");
        ind.className = pc ? "legal-ring" : "legal-dot";
        div.appendChild(ind);
      }
      el.appendChild(div);
    }
  }
  drawArrows();
  renderEvalBar();
}

// ---------------------------------------------------------------------------
// Player Banners & Loading
// ---------------------------------------------------------------------------
function updatePlayerBanners() {
  if (!App.gameData) return;
  const g = App.gameData;
  const topIsWhite = App.flipped;
  const topName = topIsWhite ? g.white : g.black;
  const topElo  = topIsWhite ? g.white_elo : g.black_elo;
  const botName = topIsWhite ? g.black : g.white;
  const botElo  = topIsWhite ? g.black_elo : g.white_elo;

  document.getElementById("top-player-name").textContent = topName;
  document.getElementById("top-player-elo").textContent = `(${topElo})`;
  document.getElementById("top-color-dot").className = `color-dot ${topIsWhite ? "dot-white" : "dot-black"}`;

  document.getElementById("bot-player-name").textContent = botName;
  document.getElementById("bot-player-elo").textContent = `(${botElo})`;
  document.getElementById("bot-color-dot").className = `color-dot ${topIsWhite ? "dot-black" : "dot-white"}`;

  document.getElementById("bot-badge").classList.toggle("hidden", App.mode !== "spar");
}

function setLoading(show, text = "Analyzing with Stockfish...") {
  document.getElementById("loading-text").textContent = text;
  document.getElementById("board-loading").classList.toggle("hidden", !show);
}

// ---------------------------------------------------------------------------
// Move Handling (Click-to-Move + Promotion)
// ---------------------------------------------------------------------------
function onSquareClick(sq) {
  if (App.botBusy) return;
  if (App.mode === "spar" && App.turn !== App.sparStudentColor) return;

  const { grid } = parseFenGrid(App.boardFen);
  const [r, c] = sqToRC(sq);
  const pc = grid[r][c];

  if (App.selectedSq) {
    const matching = App.legalMoves.filter(u => u.startsWith(App.selectedSq + sq));
    if (matching.length > 0) {
      if (matching.length > 1) {
        // Pawn promotion!
        openPromotionModal(App.selectedSq, sq);
        return;
      }
      executePlayerMove(matching[0]);
      return;
    }
  }

  const isOwn = pc && ((App.turn === "w" && pc === pc.toUpperCase()) || (App.turn === "b" && pc === pc.toLowerCase()));
  if (isOwn) {
    App.selectedSq = sq;
  } else {
    App.selectedSq = null;
  }
  renderBoard();
}

function openPromotionModal(from, to) {
  App.pendingPromo = { from, to };
  const modal = document.getElementById("promo-modal");
  const box = document.getElementById("promo-choices");
  box.innerHTML = "";
  const pieces = App.turn === "w" ? ["Q", "R", "B", "N"] : ["q", "r", "b", "n"];
  for (const ch of pieces) {
    const btn = document.createElement("button");
    btn.className = "promo-btn";
    btn.innerHTML = pieceSVG(ch);
    btn.onclick = () => {
      modal.classList.add("hidden");
      const uci = from + to + ch.toLowerCase();
      App.pendingPromo = null;
      executePlayerMove(uci);
    };
    box.appendChild(btn);
  }
  modal.classList.remove("hidden");
}

async function executePlayerMove(uci) {
  App.selectedSq = null;
  if (App.mode === "replay") {
    await handleReplayRevision(uci);
  } else if (App.mode === "spar") {
    await handleSparPlayerMove(uci);
  } else if (App.mode === "quiz") {
    await handleQuizPlayerMove(uci);
  }
}

// ---------------------------------------------------------------------------
// MODE 1: Guided Replay & Revise
// ---------------------------------------------------------------------------
function setCoachFeedback(html, tone = "neutral") {
  const el = document.getElementById("coach-feedback");
  el.className = `feedback-card ${tone}`;
  el.innerHTML = html;
}

async function goToPly(targetPly, { skipAutoPause = false } = {}) {
  if (!App.gameData) return;
  const moves = App.gameData.moves;
  targetPly = Math.max(0, Math.min(moves.length, targetPly));
  App.ply = targetPly;
  App.revisingMove = null;
  App.revisedFen = null;
  App.hintSq = null;
  App.arrows = [];
  App.highlights = {};

  const autoPause = document.getElementById("chk-auto-pause").checked;
  const nextMove = moves[targetPly]; // 0-indexed -> move about to be played

  if (targetPly === 0) {
    await setBoardFen((moves[0] && moves[0].fen_before) || START_FEN);
    setEvalBar(20, "+0.2");
  } else {
    const prev = moves[targetPly - 1];
    App.highlights = { [prev.uci.slice(0, 2)]: "last", [prev.uci.slice(2, 4)]: "last" };
    await setBoardFen(prev.fen_after, { clearOverlays: false });
    setEvalBar(prev.cp_white_after, prev.eval_white);
  }

  // Check if next move is a student turning point to revise!
  const compareEl = document.getElementById("revision-compare");
  const tagBadge = document.getElementById("move-tag-badge");

  if (nextMove && nextMove.is_turning_point && autoPause && !skipAutoPause) {
    App.revisingMove = nextMove;
    const dot = nextMove.side === "w" ? "." : "...";
    compareEl.classList.remove("hidden");
    document.getElementById("cmp-game-move").textContent = `${nextMove.move_no}${dot} ${nextMove.san}`;
    document.getElementById("cmp-eval-swing").textContent =
      `${(nextMove.cp_student_before / 100).toFixed(2)} → ${(nextMove.cp_student_after / 100).toFixed(2)}`;
    tagBadge.className = `badge badge-${nextMove.tag}`;
    tagBadge.textContent = nextMove.tag;
    tagBadge.classList.remove("hidden");

    setCoachFeedback(
      `<b>⚡ Turning Point (Move ${nextMove.move_no}${dot})</b><br/>` +
      `In the game, <b>${App.gameData.student}</b> played <b class="text-err">${nextMove.san}</b> (win% dropped ${nextMove.win_drop}%).<br/>` +
      `<b>Your turn:</b> Click a piece on the board to revise this move!`,
      "warn"
    );
  } else {
    compareEl.classList.add("hidden");
    if (targetPly > 0) {
      const m = moves[targetPly - 1];
      const dot = m.side === "w" ? "." : "...";
      if (m.tag !== "good") {
        tagBadge.className = `badge badge-${m.tag === "inaccuracy" ? "mistake" : m.tag}`;
        tagBadge.textContent = m.tag;
        tagBadge.classList.remove("hidden");
      } else {
        tagBadge.classList.add("hidden");
      }
      let msg = `Move <b>${m.move_no}${dot} ${m.san}</b> (Eval: <span class="mono">${m.eval_white}</span>).`;
      if (m.comment) {
        msg += `<br/><span class="small">${m.comment}</span>`;
      }
      if (m.is_student && m.tag !== "good") {
        msg += m.best_san
          ? `<br/>Stockfish preferred <b class="text-ok">${m.best_san}</b> (win% drop: ${m.win_drop}%). Click <b>◀ Prev</b> to retry revising this move!`
          : `<br/>Win% dropped ${m.win_drop}%. Click <b>◀ Prev</b> then <b>✓ Show Best</b> to revise this move!`;
      } else {
        msg += `<br/>Step forward, click <b>⚡ Next Turning Point</b>, or try any move directly on the board to explore a "What-If" revision!`;
      }
      setCoachFeedback(msg, m.is_student && m.tag === "blunder" ? "error" : "neutral");
    } else {
      tagBadge.classList.add("hidden");
      setCoachFeedback(
        `Loaded <b>${App.gameData.white}</b> vs <b>${App.gameData.black}</b> (${App.gameData.result}).<br/>` +
        `Click <b>⚡ Next Turning Point</b> to jump straight to ${App.gameData.student}'s first mistake, or step through move-by-move.`,
        "info"
      );
    }
  }

  renderMoveList();
  drawEvalChart();
}

async function handleReplayRevision(uci) {
  if (!App.gameData) return;
  const orig = App.revisingMove || App.gameData.moves[App.ply];
  setLoading(true, "Stockfish evaluating your revised move...");
  try {
    const res = await apiPost("/api/evaluate-move", {
      fen: App.boardFen,
      move_uci: uci,
      student_color: App.gameData.student_color,
      original_uci: orig ? orig.uci : null,
      original_cp_after: orig ? orig.cp_student_after : null,
    });
    if (!res.valid) {
      setCoachFeedback(`Illegal move: ${res.error}`, "error");
      return;
    }

    App.revisedFen = res.fen_after;
    App.boardFen = res.fen_after;
    App.legalMoves = res.legal_moves_after;
    App.turn = res.turn_after;
    App.inCheck = res.in_check_after;
    App.hintSq = null;

    setEvalBar(res.cp_white_after, res.eval_white);

    if (res.verdict === "best" || res.verdict === "great" || res.verdict === "better") {
      App.highlights = { [uci.slice(0, 2)]: "ok", [uci.slice(2, 4)]: "ok" };
      App.arrows = [{ from: uci.slice(0, 2), to: uci.slice(2, 4), color: "green" }];
      setCoachFeedback(
        `<b class="text-ok">✓ ${res.san}</b> (${res.eval_white})<br/>${res.coach_message}`,
        "success"
      );
    } else {
      App.highlights = { [uci.slice(0, 2)]: "err", [uci.slice(2, 4)]: "err" };
      App.arrows = [{ from: uci.slice(0, 2), to: uci.slice(2, 4), color: "red" }];
      if (res.refutation_uci) {
        App.arrows.push({ from: res.refutation_uci.slice(0, 2), to: res.refutation_uci.slice(2, 4), color: "red" });
      }
      setCoachFeedback(
        `<b class="text-err">✕ ${res.san}</b> (${res.eval_white})<br/>${res.coach_message}`,
        res.verdict === "inaccuracy" ? "warn" : "error"
      );
    }

    renderBoard();
  } finally {
    setLoading(false);
  }
}

async function showGameBlunder() {
  if (!App.gameData) return;
  const m = App.revisingMove || App.gameData.moves[App.ply];
  if (!m) return;
  App.highlights = { [m.uci.slice(0, 2)]: "err", [m.uci.slice(2, 4)]: "err" };
  App.arrows = [{ from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), color: "red" }];
  if (m.refutation_uci) {
    App.arrows.push({ from: m.refutation_uci.slice(0, 2), to: m.refutation_uci.slice(2, 4), color: "red" });
  }
  await setBoardFen(m.fen_after, { clearOverlays: false });
  setEvalBar(m.cp_white_after, m.eval_white);
  const dot = m.side === "w" ? "." : "...";
  setCoachFeedback(
    `<b class="text-err">Original Game Move: ${m.move_no}${dot} ${m.san}</b> (Eval: ${m.eval_white})<br/>` +
    (m.refutation_san ? `Opponent's strongest punishment: <b>${m.refutation_san}</b> (red arrow). ` : "") +
    `Click <b>↺ Retry Move</b> to revise it!`,
    "error"
  );
}

async function showHint(targetBoxFn) {
  setLoading(true, "Computing Coach Hint...");
  try {
    const h = await apiPost("/api/hint", { fen: App.boardFen });
    App.hintSq = h.from_sq;
    renderBoard();
    targetBoxFn(`<b>💡 Coach Hint:</b> ${h.hint_text}`, "info");
  } finally {
    setLoading(false);
  }
}

async function showBestMove(targetBoxFn) {
  setLoading(true, "Finding Stockfish #1 move...");
  try {
    const h = await apiPost("/api/hint", { fen: App.boardFen });
    App.arrows = [{ from: h.best_uci.slice(0, 2), to: h.best_uci.slice(2, 4), color: "green" }];
    App.hintSq = null;
    renderBoard();
    targetBoxFn(
      `<b class="text-ok">✓ Stockfish #1: ${h.best_san}</b> (Eval: <span class="mono">${h.eval_white}</span>)<br/>` +
      `<span class="small muted">Line: ${h.pv_san}</span>`,
      "success"
    );
  } finally {
    setLoading(false);
  }
}

function jumpNextTurningPoint() {
  if (!App.gameData) return;
  const tps = App.gameData.turning_points || [];
  if (tps.length === 0) {
    setCoachFeedback("No major turning points (win% drop ≥ 12%) found in this game — great accuracy!", "success");
    return;
  }
  // Each turning point ply is 1-indexed; we want to pause at ply - 1 (right before student's move)
  const next = tps.find(p => p - 1 > App.ply);
  const target = next !== undefined ? next - 1 : tps[0] - 1;
  goToPly(target, { skipAutoPause: false });
}

// ---------------------------------------------------------------------------
// MODE 2: What-If Sparring (Rating-Matched Stockfish Opponent)
// ---------------------------------------------------------------------------
function setSparFeedback(html, tone = "info") {
  const el = document.getElementById("spar-feedback");
  el.className = `feedback-card ${tone}`;
  el.innerHTML = html;
}

async function startSparFromCurrent() {
  const originFen = App.boardFen;
  App.sparOriginFen = originFen;
  App.sparStudentColor = App.gameData ? App.gameData.student_color : App.turn;
  if (App.mode === "quiz" && App.activeQuizIndex >= 0) {
    App.sparStudentColor = App.mistakes[App.activeQuizIndex].side;
  }

  // Default bot Elo to the actual opponent's Elo from the game
  if (App.gameData && App.gameData.opponent_elo) {
    const clamped = Math.max(600, Math.min(2000, Math.round(App.gameData.opponent_elo / 50) * 50));
    document.getElementById("bot-elo-slider").value = clamped;
    document.getElementById("bot-elo-value").textContent = `${clamped} Elo`;
  }

  App.sparHistory = [{ fen: originFen, san: "Start", side: null }];
  App.flipped = App.sparStudentColor === "b";
  switchMode("spar", { keepBoard: true });
  renderSparLog();

  if (App.turn !== App.sparStudentColor) {
    // Student just played a revised move, so it's the Opponent Bot's turn right away!
    setSparFeedback(`Great revision! Now the <b>Opponent Bot (${getBotElo()} Elo)</b> will respond to your move...`, "info");
    await triggerBotReply();
  } else {
    setSparFeedback(`<b>Your turn!</b> Play any move on the board to spar against the <b>${getBotElo()} Elo</b> opponent bot.`, "info");
  }
}

function getBotElo() {
  return parseInt(document.getElementById("bot-elo-slider").value, 10);
}

async function handleSparPlayerMove(uci) {
  setLoading(true, "Checking move...");
  try {
    const res = await apiPost("/api/evaluate-move", {
      fen: App.boardFen,
      move_uci: uci,
      student_color: App.sparStudentColor,
    });
    if (!res.valid) return;

    App.boardFen = res.fen_after;
    App.legalMoves = res.legal_moves_after;
    App.turn = res.turn_after;
    App.inCheck = res.in_check_after;
    App.highlights = { [uci.slice(0, 2)]: "last", [uci.slice(2, 4)]: "last" };
    App.arrows = [];
    App.hintSq = null;
    App.sparHistory.push({ fen: res.fen_after, san: res.san, side: App.sparStudentColor, cp_white: res.cp_white_after, eval_white: res.eval_white });
    setEvalBar(res.cp_white_after, res.eval_white);
    renderBoard();
    renderSparLog();

    if (res.is_game_over) {
      setSparFeedback(`<b>🏆 ${res.game_over_reason}</b>`, "success");
      return;
    }

    const note = res.win_drop >= 18
      ? `<span class="text-err">Watch out! ${res.san} dropped advantage (best was ${res.best_san}).</span>`
      : `You played <b>${res.san}</b> (Eval: ${res.eval_white}).`;
    setSparFeedback(`${note} Opponent bot is thinking...`, res.win_drop >= 18 ? "warn" : "info");
    await triggerBotReply();
  } finally {
    setLoading(false);
  }
}

async function triggerBotReply() {
  App.botBusy = true;
  try {
    const elo = getBotElo();
    const res = await apiPost("/api/bot-move", { fen: App.boardFen, elo });
    if (res.is_game_over && !res.uci) {
      setSparFeedback(`<b>${res.game_over_reason}</b>`, "info");
      return;
    }
    const botSide = App.sparStudentColor === "w" ? "b" : "w";
    App.boardFen = res.fen_after;
    App.legalMoves = res.legal_moves_after;
    App.turn = res.turn_after;
    App.inCheck = res.in_check_after;
    App.highlights = { [res.uci.slice(0, 2)]: "last", [res.uci.slice(2, 4)]: "last" };
    App.arrows = [];
    App.sparHistory.push({ fen: res.fen_after, san: res.san, side: botSide, cp_white: res.cp_white_after, eval_white: res.eval_white });
    setEvalBar(res.cp_white_after, res.eval_white);
    renderBoard();
    renderSparLog();

    if (res.is_game_over) {
      setSparFeedback(`Opponent Bot played <b>${res.san}</b>. <b>${res.game_over_reason}</b>`, "warn");
    } else {
      setSparFeedback(`Opponent Bot (${elo} Elo) played <b>${res.san}</b> (Eval: <span class="mono">${res.eval_white}</span>). <b>Your turn!</b>`, "neutral");
    }
  } finally {
    App.botBusy = false;
  }
}

function renderSparLog() {
  const el = document.getElementById("spar-moves-log");
  if (App.sparHistory.length <= 1) {
    el.innerHTML = `<span class="muted">No sparring moves played yet.</span>`;
    return;
  }
  el.innerHTML = App.sparHistory.slice(1).map((m, i) => {
    const tag = m.side === App.sparStudentColor ? "You" : "Bot";
    return `<div><span class="muted">${i + 1}.</span> <b>${tag}: ${m.san}</b> <span class="muted">(${m.eval_white || ""})</span></div>`;
  }).join("");
  el.scrollTop = el.scrollHeight;
}

async function undoSparMove() {
  if (App.botBusy || App.sparHistory.length <= 1) return;
  // Pop back to student's turn (usually 2 plies if bot replied, else 1)
  App.sparHistory.pop();
  if (App.sparHistory.length > 1 && App.sparHistory[App.sparHistory.length - 1].side === App.sparStudentColor) {
    App.sparHistory.pop();
  }
  const top = App.sparHistory[App.sparHistory.length - 1];
  await setBoardFen(top.fen);
  if (top.cp_white !== undefined) setEvalBar(top.cp_white, top.eval_white);
  renderSparLog();
  setSparFeedback("Move undone — try a different idea!", "info");
}

// ---------------------------------------------------------------------------
// MODE 3: Mistake Bank Quiz
// ---------------------------------------------------------------------------
function setQuizFeedback(html, tone = "neutral") {
  const el = document.getElementById("quiz-feedback");
  el.className = `feedback-card ${tone}`;
  el.innerHTML = html;
}

async function loadMistakeBank() {
  const student = App.currentStudent || "";
  const data = await apiGet(`/api/mistakes?student=${encodeURIComponent(student)}`);
  App.mistakes = data.mistakes || [];
  document.getElementById("quiz-count-badge").textContent = App.mistakes.length;
  document.getElementById("quiz-student-name").textContent = student || "All";
  document.getElementById("quiz-progress").textContent = `${App.mistakes.length} saved`;
  renderQuizList();
}

function renderQuizList() {
  const el = document.getElementById("quiz-list");
  if (App.mistakes.length === 0) {
    el.innerHTML = `<div class="muted small">No saved mistake cards yet. Click <b>★ Save Position to Mistake Bank</b> during Guided Replay to add drills!</div>`;
    return;
  }
  el.innerHTML = "";
  App.mistakes.forEach((c, idx) => {
    const div = document.createElement("div");
    div.className = `quiz-card ${App.activeQuizIndex === idx ? "active" : ""}`;
    div.innerHTML = `
      <div class="quiz-card-top">
        <span>${c.theme || "Turning Point"} (M${c.move_no})</span>
        <button class="del-btn" title="Remove card">✕</button>
      </div>
      <div class="quiz-card-sub">
        <span>vs ${c.opponent || "Opponent"} · Blunder: <b class="text-err">${c.played_san}</b></span>
        <span class="mono text-ok">🔥${c.streak || 0} (${c.solved_count || 0}/${c.attempts || 0})</span>
      </div>
    `;
    div.onclick = (e) => {
      if (e.target.classList.contains("del-btn")) return;
      loadQuizCard(idx);
    };
    div.querySelector(".del-btn").onclick = async (e) => {
      e.stopPropagation();
      await fetch(`/api/mistakes/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      if (App.activeQuizIndex === idx) App.activeQuizIndex = -1;
      await loadMistakeBank();
    };
    el.appendChild(div);
  });
}

async function loadQuizCard(idx) {
  if (idx < 0 || idx >= App.mistakes.length) return;
  App.activeQuizIndex = idx;
  const c = App.mistakes[idx];
  App.flipped = c.side === "b";
  await setBoardFen(c.fen);
  renderQuizList();
  const dot = c.side === "w" ? "." : "...";
  setQuizFeedback(
    `<b>${c.theme}</b> — vs ${c.opponent} (Move ${c.move_no}${dot})<br/>` +
    `${c.note ? c.note + "<br/>" : ""}` +
    `In the game, <b>${c.student}</b> played <b class="text-err">${c.played_san}</b>. Find a better move!`,
    "warn"
  );
  // Update player banners for quiz
  document.getElementById("top-player-name").textContent = c.opponent || "Opponent";
  document.getElementById("top-player-elo").textContent = "";
  document.getElementById("bot-player-name").textContent = c.student;
  document.getElementById("bot-player-elo").textContent = `Streak: ${c.streak || 0}`;
}

async function handleQuizPlayerMove(uci) {
  if (App.activeQuizIndex < 0) return;
  const c = App.mistakes[App.activeQuizIndex];
  setLoading(true, "Checking quiz answer with Stockfish...");
  try {
    const res = await apiPost("/api/evaluate-move", {
      fen: App.boardFen,
      move_uci: uci,
      student_color: c.side,
      original_uci: c.played_uci,
    });
    if (!res.valid) return;

    const solved = res.verdict === "best" || res.verdict === "great";
    await apiPost("/api/mistakes/record", { id: c.id, solved });
    await loadMistakeBank();

    App.boardFen = res.fen_after;
    App.legalMoves = res.legal_moves_after;
    App.turn = res.turn_after;
    App.inCheck = res.in_check_after;
    setEvalBar(res.cp_white_after, res.eval_white);

    if (solved) {
      App.highlights = { [uci.slice(0, 2)]: "ok", [uci.slice(2, 4)]: "ok" };
      App.arrows = [{ from: uci.slice(0, 2), to: uci.slice(2, 4), color: "green" }];
      setQuizFeedback(
        `<b class="text-ok">✓ Solved! ${res.san}</b><br/>${res.coach_message}`,
        "success"
      );
    } else {
      App.highlights = { [uci.slice(0, 2)]: "err", [uci.slice(2, 4)]: "err" };
      App.arrows = [{ from: uci.slice(0, 2), to: uci.slice(2, 4), color: "red" }];
      setQuizFeedback(
        `<b class="text-err">✕ ${res.san}</b> — ${res.coach_message} <a href="#" id="quiz-retry-link" style="color:var(--primary)">Try again</a>`,
        "error"
      );
      const retry = document.getElementById("quiz-retry-link");
      if (retry) retry.onclick = (e) => { e.preventDefault(); loadQuizCard(App.activeQuizIndex); };
    }
    renderBoard();
  } finally {
    setLoading(false);
  }
}

async function saveCurrentToMistakeBank() {
  if (!App.gameData) return;
  const m = App.revisingMove || App.gameData.moves[App.ply] || App.gameData.moves[App.ply - 1];
  if (!m) return;
  const theme = m.move_no <= 8 ? "Opening Habit" : (m.move_no >= 28 ? "Endgame Precision" : "Tactical Awareness");
  await apiPost("/api/mistakes", {
    student: App.gameData.student,
    game_id: App.gameData.game_id,
    opponent: `${App.gameData.opponent} (${App.gameData.opponent_elo})`,
    move_no: m.move_no,
    side: m.side,
    fen: m.fen_before,
    played_uci: m.uci,
    played_san: m.san,
    best_uci: m.best_uci,
    best_san: m.best_san,
    eval_before: m.eval_white_before,
    eval_after: m.eval_white,
    theme,
    note: `Win% dropped ${m.win_drop}%. Best was ${m.best_san}.`,
  });
  await loadMistakeBank();
  setCoachFeedback(`<b>★ Saved to ${App.gameData.student}'s Mistake Bank!</b> You can drill it anytime in the <b>Mistake Bank Quiz</b> tab.`, "success");
}

// ---------------------------------------------------------------------------
// Move List & Eval Sparkline Canvas
// ---------------------------------------------------------------------------
function renderMoveList() {
  const el = document.getElementById("moves-list");
  if (!App.gameData) { el.innerHTML = ""; return; }
  const moves = App.gameData.moves;
  document.getElementById("tp-count-label").textContent = `${App.gameData.turning_points.length} turning points`;
  document.getElementById("game-accuracy-pill").textContent =
    `Accuracy: ${App.gameData.student_accuracy}% · ACPL: ${App.gameData.student_acpl}`;

  el.innerHTML = "";
  for (let i = 0; i < moves.length; i += 2) {
    const num = document.createElement("div");
    num.className = "mv-num";
    num.textContent = `${moves[i].move_no}.`;
    el.appendChild(num);

    for (let j = 0; j < 2; j++) {
      const m = moves[i + j];
      const cell = document.createElement("div");
      if (!m) {
        el.appendChild(cell);
        continue;
      }
      const isCurrent = App.ply === m.ply;
      cell.className = `mv-cell ${isCurrent ? "active" : ""}`;
      const sym = m.tag === "blunder" ? "??" : (m.tag === "mistake" ? "?" : (m.tag === "inaccuracy" ? "?!" : ""));
      const tagCls = m.tag !== "good" ? `mv-tag-${m.tag}` : "";
      cell.innerHTML = `<span>${m.san}<span class="${tagCls}">${sym}</span></span><span class="small muted">${m.is_turning_point ? "⚡" : ""}</span>`;
      cell.onclick = () => goToPly(m.ply, { skipAutoPause: true });
      el.appendChild(cell);
    }
  }
  const act = el.querySelector(".mv-cell.active");
  if (act) {
    // Scroll ONLY inside the #moves-list container without scrolling the page window
    const cRect = el.getBoundingClientRect();
    const aRect = act.getBoundingClientRect();
    if (aRect.top < cRect.top) {
      el.scrollTop -= (cRect.top - aRect.top) + 4;
    } else if (aRect.bottom > cRect.bottom) {
      el.scrollTop += (aRect.bottom - cRect.bottom) + 4;
    }
  }
}

function drawEvalChart() {
  const canvas = document.getElementById("eval-chart");
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  if (!App.gameData || !App.gameData.moves.length) return;

  const moves = App.gameData.moves;
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  ctx.fillStyle = isLight ? "#eef2f7" : "#12151d";
  ctx.fillRect(0, 0, W, H);

  // Midline (0.00)
  ctx.strokeStyle = isLight ? "#cbd5e1" : "#334155";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, H / 2);
  ctx.lineTo(W, H / 2);
  ctx.stroke();

  const xOf = (idx) => (idx / Math.max(1, moves.length)) * W;
  const yOf = (cpStu) => {
    const clamped = Math.max(-700, Math.min(700, cpStu));
    return H / 2 - (clamped / 700) * (H / 2 - 6);
  };

  // Fill curve from Student POV (above midline = student winning!)
  ctx.beginPath();
  ctx.moveTo(0, H / 2);
  moves.forEach((m, i) => ctx.lineTo(xOf(i + 1), yOf(m.cp_student_after)));
  ctx.lineTo(W, H / 2);
  ctx.closePath();
  ctx.fillStyle = "rgba(59, 130, 246, 0.24)";
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(0, H / 2);
  moves.forEach((m, i) => ctx.lineTo(xOf(i + 1), yOf(m.cp_student_after)));
  ctx.strokeStyle = "#3b82f6";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Turning-point red/amber dots
  moves.forEach((m, i) => {
    if (m.is_turning_point) {
      ctx.beginPath();
      ctx.arc(xOf(i + 1), yOf(m.cp_student_after), 3.6, 0, Math.PI * 2);
      ctx.fillStyle = m.tag === "blunder" ? "#ef4444" : "#f59e0b";
      ctx.fill();
    }
  });

  // Current ply vertical marker
  const cx = xOf(App.ply);
  ctx.strokeStyle = "#f59e0b";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx, 0);
  ctx.lineTo(cx, H);
  ctx.stroke();
}

// ---------------------------------------------------------------------------
// Sidebar: PGNs, Students, Games
// ---------------------------------------------------------------------------
async function loadPgns(selectFilename) {
  const data = await apiGet("/api/pgns");
  App.pgns = data.pgns || [];
  const sel = document.getElementById("pgn-select");
  sel.innerHTML = App.pgns.map(p =>
    `<option value="${p.filename}">${p.filename} (${p.games_count} games)</option>`
  ).join("");
  if (selectFilename && App.pgns.some(p => p.filename === selectFilename)) {
    sel.value = selectFilename;
  }
  App.currentPgn = sel.value;
  if (App.currentPgn) await loadStudents();
}

async function loadStudents() {
  const data = await apiGet(`/api/students?pgn=${encodeURIComponent(App.currentPgn)}`);
  App.students = data.students || [];
  const sel = document.getElementById("student-select");
  sel.innerHTML = App.students.map(s =>
    `<option value="${s.name}">${s.name} (${s.wins}W-${s.losses}L · ${s.elo})</option>`
  ).join("");

  // Default to vetmohit89 if present!
  const preferred = App.students.find(s => s.name.toLowerCase() === "vetmohit89");
  if (preferred) sel.value = preferred.name;
  App.currentStudent = sel.value;
  await onStudentChanged();
}

async function onStudentChanged() {
  App.currentStudent = document.getElementById("student-select").value;
  const st = App.students.find(s => s.name === App.currentStudent);
  document.getElementById("student-summary").innerHTML = st
    ? `<span>Record: <b>${st.wins}W - ${st.losses}L - ${st.draws}D</b></span><span class="mono">Elo ${st.elo}</span>`
    : "";
  await loadGames();
  await loadMistakeBank();
}

async function loadGames() {
  const data = await apiGet(`/api/games?pgn=${encodeURIComponent(App.currentPgn)}&student=${encodeURIComponent(App.currentStudent)}`);
  App.games = data.games || [];
  const list = document.getElementById("games-list");
  list.innerHTML = "";
  App.games.forEach((g, idx) => {
    const div = document.createElement("div");
    const isActive = App.gameData && App.gameData.game_index === g.game_index && App.gameData.pgn === g.pgn;
    div.className = `game-item ${isActive ? "active" : ""}`;
    const resCls = g.outcome === "win" ? "res-win" : (g.outcome === "loss" ? "res-loss" : "res-draw");
    const badge = g.cached
      ? `<span class="mono">${g.accuracy}% · ⚡${g.turning_points_count}</span>`
      : `<span class="muted">Click to analyze</span>`;
    const titleText = g.chapter_name
      ? `${g.student_color === "w" ? "⚪" : "⚫"} ${g.chapter_name}`
      : `${g.student_color === "w" ? "⚪" : "⚫"} vs ${g.opponent} (${g.opponent_elo})`;
    div.innerHTML = `
      <div class="game-row-top">
        <span>${titleText}</span>
        <span class="${resCls}">${g.outcome.toUpperCase()}</span>
      </div>
      <div class="game-row-bot">
        <span>G${idx + 1} · ${g.moves_count}m</span>
        ${badge}
      </div>
    `;
    div.onclick = () => openGame(g);
    list.appendChild(div);
  });

  // Auto-open first cached game if none loaded yet
  if (!App.gameData && App.games.length > 0) {
    const cachedFirst = App.games.find(g => g.cached) || App.games[0];
    if (cachedFirst.cached) await openGame(cachedFirst);
  }
}

async function openGame(g) {
  setLoading(true, g.cached ? "Loading game..." : `Analyzing vs ${g.opponent} with Stockfish...`);
  try {
    const analyzed = await apiPost("/api/analyze-game", {
      pgn: g.pgn,
      game_index: g.game_index,
      student: App.currentStudent,
    });
    App.gameData = analyzed;
    App.flipped = analyzed.student_color === "b";
    switchMode("replay", { keepBoard: true });
    updatePlayerBanners();
    await loadGames(); // refresh cached badges
    await goToPly(0);
  } catch (err) {
    setCoachFeedback(`<b class="text-err">Could not analyze game:</b> ${err.message}`, "error");
  } finally {
    setLoading(false);
  }
}

// ---------------------------------------------------------------------------
// Mode Switching & Wiring
// ---------------------------------------------------------------------------
function switchMode(mode, { keepBoard = false } = {}) {
  App.mode = mode;
  document.querySelectorAll(".mode-btn").forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
  document.getElementById("panel-replay").classList.toggle("hidden", mode !== "replay");
  document.getElementById("panel-spar").classList.toggle("hidden", mode !== "spar");
  document.getElementById("panel-quiz").classList.toggle("hidden", mode !== "quiz");
  document.getElementById("replay-transport").classList.toggle("hidden", mode !== "replay");
  document.getElementById("eval-chart-wrap").classList.toggle("hidden", mode !== "replay");

  const ind = document.getElementById("mode-indicator");
  if (mode === "replay") {
    ind.className = "badge badge-replay"; ind.textContent = "GUIDED REPLAY";
    if (!keepBoard && App.gameData) goToPly(App.ply, { skipAutoPause: true });
  } else if (mode === "spar") {
    ind.className = "badge badge-bot"; ind.textContent = "WHAT-IF SPARRING";
  } else if (mode === "quiz") {
    ind.className = "badge badge-quiz"; ind.textContent = "MISTAKE BANK QUIZ";
    if (!keepBoard && App.mistakes.length > 0) loadQuizCard(App.activeQuizIndex >= 0 ? App.activeQuizIndex : 0);
  }
  updatePlayerBanners();
}

function bindEvents() {
  document.querySelectorAll(".mode-btn").forEach(btn => {
    btn.onclick = () => {
      if (btn.dataset.mode === "spar" && App.mode !== "spar") {
        startSparFromCurrent();
      } else {
        switchMode(btn.dataset.mode);
      }
    };
  });

  document.getElementById("pgn-select").onchange = async (e) => {
    App.currentPgn = e.target.value;
    App.gameData = null;
    await loadStudents();
  };
  document.getElementById("student-select").onchange = async () => {
    App.gameData = null;
    await onStudentChanged();
  };

  // Upload PGN
  document.getElementById("pgn-file-input").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setLoading(true, `Uploading ${file.name}...`);
    try {
      const text = await file.text();
      const res = await apiPost("/api/upload-pgn", { filename: file.name, content: text });
      await loadPgns(res.filename);
      setCoachFeedback(`<b>✓ Uploaded ${res.filename}!</b> Select any game on the left to analyze.`, "success");
    } catch (err) {
      setCoachFeedback(`<b class="text-err">Upload failed:</b> ${err.message}`, "error");
    } finally {
      setLoading(false);
      e.target.value = "";
    }
  };

  // Import directly from Lichess (supports Broadcast, Study, Swiss, Arena, Single Game, Username, or direct .pgn URL)
  document.getElementById("btn-import-lichess").onclick = async () => {
    const def = App.currentStudent || "vetmohit89";
    const q = window.prompt(
      "Paste ANY Lichess link (Broadcast, Study, Swiss, Arena, Game) or a username (e.g. vetmohit89):",
      def
    );
    if (!q || !q.trim()) return;
    setLoading(true, `Fetching games from Lichess (${q.trim()})...`);
    try {
      const res = await apiPost("/api/import-lichess", { query: q.trim(), max_games: 15 });
      await loadPgns(res.filename);
      setCoachFeedback(`<b>✓ Imported ${res.games_count} games</b> from Lichess into <span class="mono">${res.filename}</span>!`, "success");
    } catch (err) {
      setCoachFeedback(`<b class="text-err">Import failed:</b> ${err.message}`, "error");
    } finally {
      setLoading(false);
    }
  };

  // Batch analyze all student games
  document.getElementById("btn-analyze-all").onclick = async () => {
    for (let i = 0; i < App.games.length; i++) {
      const g = App.games[i];
      if (g.cached) continue;
      setLoading(true, `Analyzing game ${i + 1}/${App.games.length} vs ${g.opponent}...`);
      await apiPost("/api/analyze-game", { pgn: g.pgn, game_index: g.game_index, student: App.currentStudent });
    }
    setLoading(false);
    await loadGames();
  };

  // Transport controls
  document.getElementById("btn-first").onclick = () => goToPly(0, { skipAutoPause: true });
  document.getElementById("btn-prev").onclick = () => goToPly(App.ply - 1, { skipAutoPause: true });
  document.getElementById("btn-next").onclick = () => goToPly(App.ply + 1);
  document.getElementById("btn-last").onclick = () => goToPly(App.gameData ? App.gameData.moves.length : 0, { skipAutoPause: true });
  document.getElementById("btn-next-mistake").onclick = jumpNextTurningPoint;
  document.getElementById("btn-flip").onclick = () => { App.flipped = !App.flipped; updatePlayerBanners(); renderBoard(); };

  // Eval chart click to jump
  document.getElementById("eval-chart").onclick = (e) => {
    if (!App.gameData) return;
    const rect = e.target.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    const target = Math.round(frac * App.gameData.moves.length);
    goToPly(target, { skipAutoPause: true });
  };

  // Replay Coach Actions
  document.getElementById("btn-spar-here").onclick = startSparFromCurrent;
  document.getElementById("btn-hint").onclick = () => showHint(setCoachFeedback);
  document.getElementById("btn-best").onclick = () => showBestMove(setCoachFeedback);
  document.getElementById("btn-show-blunder").onclick = showGameBlunder;
  document.getElementById("btn-reset-pos").onclick = () => goToPly(App.ply, { skipAutoPause: false });
  document.getElementById("btn-save-mistake").onclick = saveCurrentToMistakeBank;

  // Sparring Controls
  document.getElementById("bot-elo-slider").oninput = (e) => {
    document.getElementById("bot-elo-value").textContent = `${e.target.value} Elo`;
  };
  document.getElementById("btn-spar-undo").onclick = undoSparMove;
  document.getElementById("btn-spar-hint").onclick = () => showHint(setSparFeedback);
  document.getElementById("btn-spar-reset").onclick = async () => {
    if (!App.sparOriginFen) return;
    App.sparHistory = [{ fen: App.sparOriginFen, san: "Start", side: null }];
    await setBoardFen(App.sparOriginFen);
    renderSparLog();
    if (App.turn !== App.sparStudentColor) await triggerBotReply();
  };
  document.getElementById("btn-spar-exit").onclick = () => switchMode("replay");

  // Quiz Controls
  document.getElementById("btn-quiz-hint").onclick = () => showHint(setQuizFeedback);
  document.getElementById("btn-quiz-best").onclick = () => showBestMove(setQuizFeedback);
  document.getElementById("btn-quiz-spar").onclick = startSparFromCurrent;
  document.getElementById("btn-quiz-next").onclick = () => {
    if (!App.mistakes.length) return;
    loadQuizCard((App.activeQuizIndex + 1) % App.mistakes.length);
  };

  // Theme toggle
  document.getElementById("theme-toggle").onclick = () => {
    const html = document.documentElement;
    const next = html.getAttribute("data-theme") === "dark" ? "light" : "dark";
    html.setAttribute("data-theme", next);
    document.getElementById("theme-toggle").textContent = next === "dark" ? "☀ Light" : "🌙 Dark";
    drawEvalChart();
  };

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (App.mode !== "replay") return;
    if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); goToPly(App.ply - 1, { skipAutoPause: true }); }
    if (e.key === "ArrowRight") { e.preventDefault(); goToPly(App.ply + 1); }
  });
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
(async function init() {
  bindEvents();
  await setBoardFen(START_FEN);
  await loadPgns();
})();
