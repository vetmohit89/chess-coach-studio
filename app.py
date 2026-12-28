import io
import json
import math
import os
import random
import re
import shutil
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import chess
import chess.engine
import chess.pgn

APP_DIR = Path(__file__).resolve().parent
WORKSPACE_DIR = APP_DIR.parent
STATIC_DIR = APP_DIR / "static"
DATA_DIR = Path(os.environ.get("DATA_DIR", str(APP_DIR / "data")))
PGNS_DIR = Path(os.environ.get("PGNS_DIR", str(APP_DIR / "pgns")))
CACHE_PATH = DATA_DIR / "analysis_cache.json"
MISTAKES_PATH = DATA_DIR / "mistake_bank.json"

DATA_DIR.mkdir(parents=True, exist_ok=True)
PGNS_DIR.mkdir(parents=True, exist_ok=True)


def find_stockfish_binary() -> Path:
    candidates = []
    env_sf = os.environ.get("STOCKFISH_PATH")
    if env_sf:
        candidates.append(Path(env_sf))
    candidates.extend([
        APP_DIR / "engine" / "stockfish.exe",
        APP_DIR / "engine" / "stockfish",
        Path("/usr/games/stockfish"),
        Path("/usr/bin/stockfish"),
    ])
    which_sf = shutil.which("stockfish")
    if which_sf:
        candidates.append(Path(which_sf))
    for c in candidates:
        if c and c.exists():
            return c
    return APP_DIR / "engine" / "stockfish.exe"


ENGINE_EXE = find_stockfish_binary()


# ---------------------------------------------------------------------------
# Engine Manager (Thread-safe persistent Stockfish instance)
# ---------------------------------------------------------------------------
class EngineManager:
    def __init__(self, exe_path: Path):
        self.exe_path = exe_path
        self.lock = threading.Lock()
        self.engine = None

    def _ensure(self):
        if self.engine is None:
            if not self.exe_path.exists():
                self.exe_path = find_stockfish_binary()
            if not self.exe_path.exists():
                raise FileNotFoundError(f"Stockfish binary not found at {self.exe_path}")
            self.engine = chess.engine.SimpleEngine.popen_uci(str(self.exe_path))
            is_cloud = bool(os.environ.get("PORT"))
            threads = int(os.environ.get("STOCKFISH_THREADS", "1" if is_cloud else "2"))
            hash_mb = int(os.environ.get("STOCKFISH_HASH", "32" if is_cloud else "64"))
            self.engine.configure({"Threads": threads, "Hash": hash_mb})
        return self.engine

    def reset_strength(self, eng):
        try:
            eng.configure({"UCI_LimitStrength": False})
        except Exception:
            pass

    def analyse(self, board: chess.Board, limit: chess.engine.Limit, multipv: int = 1):
        with self.lock:
            eng = self._ensure()
            self.reset_strength(eng)
            if multipv > 1:
                return eng.analyse(board, limit, multipv=multipv)
            return eng.analyse(board, limit)

    def play_rated(self, board: chess.Board, elo: int):
        """Play a human-like move calibrated to target Lichess/club Elo (600-2200)."""
        with self.lock:
            eng = self._ensure()
            elo = max(600, min(2400, int(elo)))
            legal_count = board.legal_moves.count()
            if legal_count == 1:
                mv = next(iter(board.legal_moves))
                return mv

            if elo >= 1350:
                try:
                    eng.configure({"UCI_LimitStrength": True, "UCI_Elo": min(2850, elo)})
                    res = eng.play(board, chess.engine.Limit(time=0.18))
                    self.reset_strength(eng)
                    if res.move:
                        return res.move
                except Exception:
                    self.reset_strength(eng)

            # For 600-1349 Elo: use MultiPV + controlled human-like weighted choice
            self.reset_strength(eng)
            k = min(6, legal_count)
            infos = eng.analyse(board, chess.engine.Limit(depth=6, time=0.10), multipv=k)
            if not isinstance(infos, list):
                infos = [infos]
            scored = []
            for info in infos:
                pv = info.get("pv")
                if not pv:
                    continue
                cp = score_to_cp(info["score"], board.turn)
                scored.append((pv[0], cp))
            if not scored:
                return next(iter(board.legal_moves))

            best_cp = scored[0][1]
            # Higher Elo -> strongly prefers top move; lower Elo -> occasionally picks 2nd-5th move
            temp = max(40.0, (1400 - elo) * 0.45)
            # Filter out outright forced-mate self-blunders if Elo >= 950 and non-losing moves exist
            weights = []
            for mv, cp in scored:
                diff = max(0, best_cp - cp)
                if elo >= 950 and diff > 450 and len(scored) > 1:
                    w = 0.02
                else:
                    w = math.exp(-diff / temp)
                weights.append(max(0.01, w))
            chosen = random.choices([m for m, _ in scored], weights=weights, k=1)[0]
            return chosen

    def quit(self):
        with self.lock:
            if self.engine is not None:
                try:
                    self.engine.quit()
                except Exception:
                    pass
                self.engine = None


ENGINE = EngineManager(ENGINE_EXE)
STORAGE_LOCK = threading.Lock()


# ---------------------------------------------------------------------------
# Scoring & Accuracy Helpers (Lichess Official Volatility-Weighted Formula)
# ---------------------------------------------------------------------------
def score_to_cp(score: chess.engine.PovScore, pov: chess.Color) -> int:
    s = score.pov(pov)
    if s.is_mate():
        m = s.mate()
        return 1000 if (m is not None and m > 0) else -1000
    cp = s.score()
    if cp is None:
        return 0
    return max(-1000, min(1000, cp))


def score_to_display(score: chess.engine.PovScore, pov: chess.Color) -> str:
    s = score.pov(pov)
    if s.is_mate():
        m = s.mate()
        if m == 0:
            return "#"
        return f"M{m}" if m > 0 else f"-M{abs(m)}"
    cp = s.score() or 0
    return f"{cp / 100:+.2f}"


def cp_to_win_pct(cp: int) -> float:
    return 50.0 + 50.0 * (2.0 / (1.0 + math.exp(-0.00368208 * cp)) - 1.0)


def move_accuracy(win_before: float, win_after: float) -> float:
    drop = max(0.0, win_before - win_after)
    if drop <= 0.0:
        return 100.0
    acc = 103.1668 * math.exp(-0.04354 * drop) - 3.1669
    return max(0.0, min(100.0, acc))


def classify_win_drop(win_drop: float) -> str:
    if win_drop >= 20.0:
        return "blunder"
    if win_drop >= 10.0:
        return "mistake"
    if win_drop >= 5.0:
        return "inaccuracy"
    return "good"


def lichess_game_accuracy(moves: list, is_student: bool) -> float:
    sel = [m for m in moves if m["is_student"] == is_student]
    if not sel:
        return 0.0
    wins = [
        cp_to_win_pct(m["cp_student_before"] if is_student else -m["cp_student_before"])
        for m in sel
    ]
    accs = [m["accuracy"] for m in sel]
    n = len(sel)
    win_size = max(2, min(8, n // 10))
    weights = []
    for i in range(n):
        lo = max(0, i - win_size // 2)
        hi = min(n, lo + win_size)
        window = wins[lo:hi]
        mean = sum(window) / len(window)
        std = math.sqrt(sum((x - mean) ** 2 for x in window) / len(window))
        weights.append(max(0.5, min(12.0, std)))
    w_mean = sum(a * w for a, w in zip(accs, weights)) / sum(weights)
    h_mean = n / sum(1.0 / max(1.0, a) for a in accs)
    return round((w_mean + h_mean) / 2.0, 1)


def game_over_info(board: chess.Board):
    if not board.is_game_over():
        return False, None
    if board.is_checkmate():
        winner = "Black" if board.turn == chess.WHITE else "White"
        return True, f"Checkmate! {winner} wins."
    if board.is_stalemate():
        return True, "Draw by stalemate."
    if board.is_insufficient_material():
        return True, "Draw by insufficient material."
    if board.can_claim_threefold_repetition():
        return True, "Draw by repetition."
    return True, "Game over (draw)."


# ---------------------------------------------------------------------------
# Storage Helpers (Cache + Mistake Bank + PGN Discovery)
# ---------------------------------------------------------------------------
def load_json(path: Path, default):
    with STORAGE_LOCK:
        if not path.exists():
            return default
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return default


def save_json(path: Path, obj):
    with STORAGE_LOCK:
        path.write_text(json.dumps(obj, indent=2), encoding="utf-8")


def list_pgn_files():
    seen = {}
    for folder in (PGNS_DIR, WORKSPACE_DIR):
        if not folder.exists():
            continue
        for p in sorted(folder.glob("*.pgn"), key=lambda x: x.name.lower()):
            if p.name not in seen:
                seen[p.name] = p
    out = []
    for name in sorted(seen.keys(), key=str.lower):
        p = seen[name]
        txt = p.read_text(encoding="utf-8", errors="ignore")
        cnt = len(re.findall(r'^\[Event\s+"', txt, re.M))
        out.append({"filename": p.name, "games_count": cnt, "size_kb": round(p.stat().st_size / 1024, 1)})
    return out


def resolve_pgn(filename: str) -> Path:
    safe_name = Path(filename).name
    for folder in (PGNS_DIR, WORKSPACE_DIR):
        p = folder / safe_name
        if p.exists() and p.suffix.lower() == ".pgn":
            return p
    raise FileNotFoundError(f"PGN not found: {safe_name}")


PGN_INDEX_CACHE = {}


def index_pgn_file(filename: str):
    """Fast cached PGN header + byte-offset indexer (handles 500+ game broadcasts in milliseconds)."""
    p = resolve_pgn(filename)
    stat = p.stat()
    sig = (str(p), stat.st_mtime_ns, stat.st_size)
    cached = PGN_INDEX_CACHE.get(str(p))
    if cached and cached["sig"] == sig:
        return cached["entries"]

    raw_bytes = p.read_bytes()
    entries = []
    with open(p, "r", encoding="utf-8", errors="ignore", newline="") as f:
        idx = 0
        while True:
            offset = f.tell()
            headers = chess.pgn.read_headers(f)
            if headers is None:
                break
            end_offset = f.tell()
            chunk = raw_bytes[offset:end_offset].decode("utf-8", errors="ignore")
            # Strip header lines & comments before counting moves
            body = re.sub(r'(?m)^\[[^\]]*\]\s*$', '', chunk)
            body_no_comments = re.sub(r'\{[^}]*\}', ' ', body)
            move_nums = re.findall(r'\b(\d+)\.(?!\.)', body_no_comments)
            has_moves = len(move_nums) > 0
            moves_count = max((int(n) for n in move_nums), default=0)
            entries.append({
                "index": idx,
                "offset": offset,
                "headers": dict(headers),
                "has_moves": has_moves,
                "moves_count": moves_count,
            })
            idx += 1

    PGN_INDEX_CACHE[str(p)] = {"sig": sig, "entries": entries}
    return entries


def read_single_pgn_game(filename: str, game_index: int):
    entries = index_pgn_file(filename)
    if game_index < 0 or game_index >= len(entries):
        raise IndexError("Game index out of range")
    p = resolve_pgn(filename)
    with open(p, "r", encoding="utf-8", errors="ignore", newline="") as f:
        f.seek(entries[game_index]["offset"])
        game = chess.pgn.read_game(f)
    if game is None:
        raise ValueError("Could not parse game from PGN")
    return game


def read_pgn_games(filename: str):
    p = resolve_pgn(filename)
    games = []
    with open(p, encoding="utf-8", errors="ignore") as f:
        idx = 0
        while True:
            g = chess.pgn.read_game(f)
            if g is None:
                break
            games.append((idx, g))
            idx += 1
    return games


def cache_key(filename: str, game_index: int, student: str) -> str:
    return f"{Path(filename).name}::{game_index}::{student}"


def strip_pgn_tags(comment: str) -> str:
    if not comment:
        return ""
    cleaned = re.sub(r"\[%[^\]]*\]", "", comment)
    return re.sub(r"\s+", " ", cleaned).strip()


def analyze_pgn_game(filename: str, game_index: int, student: str, force: bool = False):
    cache = load_json(CACHE_PATH, {})
    ckey = cache_key(filename, game_index, student)
    if not force and ckey in cache:
        return cache[ckey]

    game = read_single_pgn_game(filename, game_index)

    mainline_nodes = list(game.mainline())
    if not mainline_nodes:
        raise ValueError("This chapter has no chess moves (text-only info chapter).")

    white = game.headers.get("White", "White")
    black = game.headers.get("Black", "Black")
    student_color = chess.WHITE if white.lower() == student.lower() else chess.BLACK
    gid = game.headers.get("GameId") or game.headers.get("ChapterName") or f"game_{game_index + 1}"

    board = game.board()
    embedded_eval_count = sum(1 for n in mainline_nodes if n.eval() is not None)
    use_embedded = embedded_eval_count >= max(1, int(len(mainline_nodes) * 0.6))

    is_cloud = bool(os.environ.get("PORT"))
    if is_cloud:
        per_ply_t = min(0.05, 14.0 / max(1, len(mainline_nodes)))
        limit = chess.engine.Limit(depth=10, time=per_ply_t)
    else:
        limit = chess.engine.Limit(depth=12, time=0.07)

    if use_embedded:
        prev_score = chess.engine.PovScore(chess.engine.Cp(20), chess.WHITE)
        prev_best = None
    else:
        info_prev = ENGINE.analyse(board, limit)
        prev_score = info_prev["score"]
        prev_best = info_prev.get("pv", [None])[0]

    moves_data = []
    stu_cpls = []
    stu_counts = {"inaccuracy": 0, "mistake": 0, "blunder": 0}
    opp_counts = {"inaccuracy": 0, "mistake": 0, "blunder": 0}

    for ply, node in enumerate(mainline_nodes, 1):
        move = node.move
        mover = board.turn
        move_no = (ply + 1) // 2
        san = board.san(move)
        best_san = board.san(prev_best) if (prev_best and prev_best in board.legal_moves) else None
        fen_before = board.fen()

        cp_before_mover = score_to_cp(prev_score, mover)
        win_before_mover = cp_to_win_pct(cp_before_mover)
        cp_stu_before = score_to_cp(prev_score, student_color)
        eval_white_before = score_to_display(prev_score, chess.WHITE)

        board.push(move)

        if board.is_game_over():
            if board.is_checkmate():
                curr_score = chess.engine.PovScore(chess.engine.Mate(0), mover)
                cp_after_mover = 1000
                cp_stu_after = 1000 if mover == student_color else -1000
                eval_white_after = "M0" if mover == chess.WHITE else "-M0"
                next_best = None
            else:
                curr_score = chess.engine.PovScore(chess.engine.Cp(0), chess.WHITE)
                cp_after_mover = 0
                cp_stu_after = 0
                eval_white_after = "0.00"
                next_best = None
        elif use_embedded:
            ev = node.eval()
            if ev is not None:
                curr_score = ev
            else:
                curr_score = prev_score
            cp_after_mover = score_to_cp(curr_score, mover)
            cp_stu_after = score_to_cp(curr_score, student_color)
            eval_white_after = score_to_display(curr_score, chess.WHITE)
            next_best = None
        else:
            info_curr = ENGINE.analyse(board, limit)
            curr_score = info_curr["score"]
            cp_after_mover = score_to_cp(curr_score, mover)
            cp_stu_after = score_to_cp(curr_score, student_color)
            eval_white_after = score_to_display(curr_score, chess.WHITE)
            next_best = info_curr.get("pv", [None])[0]

        win_after_mover = cp_to_win_pct(cp_after_mover)
        win_drop = max(0.0, win_before_mover - win_after_mover)
        cpl = max(0, cp_before_mover - cp_after_mover)
        acc = move_accuracy(win_before_mover, win_after_mover)
        tag = classify_win_drop(win_drop)

        if mover == student_color:
            stu_cpls.append(cpl)
            if tag in stu_counts:
                stu_counts[tag] += 1
        else:
            if tag in opp_counts:
                opp_counts[tag] += 1

        refutation_uci = next_best.uci() if next_best else None
        refutation_san = board.san(next_best) if (next_best and next_best in board.legal_moves) else None

        raw_comment = getattr(node, "comment", "") or " ".join(getattr(node, "comments", []) or [])

        moves_data.append({
            "ply": ply,
            "move_no": move_no,
            "side": "w" if mover == chess.WHITE else "b",
            "is_student": mover == student_color,
            "san": san,
            "uci": move.uci(),
            "best_san": best_san,
            "best_uci": prev_best.uci() if prev_best else None,
            "refutation_uci": refutation_uci,
            "refutation_san": refutation_san,
            "fen_before": fen_before,
            "fen_after": board.fen(),
            "eval_white_before": eval_white_before,
            "eval_white": eval_white_after,
            "cp_white_after": score_to_cp(curr_score, chess.WHITE),
            "cp_student_before": cp_stu_before,
            "cp_student_after": cp_stu_after,
            "cpl": cpl,
            "win_drop": round(win_drop, 1),
            "accuracy": round(acc, 1),
            "tag": tag,
            "comment": strip_pgn_tags(raw_comment),
            "is_turning_point": (mover == student_color and win_drop >= 10.0),
        })

        prev_score = curr_score
        prev_best = next_best

    # If we used embedded Lichess [%eval] tags, enrich turning points (up to 12) with exact Stockfish best move + refutation!
    if use_embedded:
        tp_limit = chess.engine.Limit(depth=12, time=0.08)
        enrich_targets = [m for m in moves_data if m["is_turning_point"]][:12]
        for m in enrich_targets:
            try:
                b_pre = chess.Board(m["fen_before"])
                info_b = ENGINE.analyse(b_pre, tp_limit)
                bm = info_b.get("pv", [None])[0]
                if bm and bm in b_pre.legal_moves:
                    m["best_uci"] = bm.uci()
                    m["best_san"] = b_pre.san(bm)
                b_post = chess.Board(m["fen_after"])
                if not b_post.is_game_over():
                    info_r = ENGINE.analyse(b_post, tp_limit)
                    rm = info_r.get("pv", [None])[0]
                    if rm and rm in b_post.legal_moves:
                        m["refutation_uci"] = rm.uci()
                        m["refutation_san"] = b_post.san(rm)
            except Exception:
                pass

    stu_acc = lichess_game_accuracy(moves_data, True)
    opp_acc = lichess_game_accuracy(moves_data, False)
    stu_acpl = round(sum(stu_cpls) / len(stu_cpls), 1) if stu_cpls else 0.0

    def parse_elo(val):
        try:
            return int(val)
        except Exception:
            return 1000

    result_obj = {
        "pgn": Path(filename).name,
        "game_index": game_index,
        "game_id": gid,
        "event": game.headers.get("Event", ""),
        "date": game.headers.get("Date", ""),
        "white": white,
        "black": black,
        "white_elo": parse_elo(game.headers.get("WhiteElo", 1000)),
        "black_elo": parse_elo(game.headers.get("BlackElo", 1000)),
        "student": student,
        "student_color": "w" if student_color == chess.WHITE else "b",
        "opponent": black if student_color == chess.WHITE else white,
        "opponent_elo": parse_elo(game.headers.get("BlackElo" if student_color == chess.WHITE else "WhiteElo", 1000)),
        "result": game.headers.get("Result", "*"),
        "termination": game.headers.get("Termination", ""),
        "student_accuracy": stu_acc,
        "opponent_accuracy": opp_acc,
        "student_acpl": stu_acpl,
        "student_counts": stu_counts,
        "opponent_counts": opp_counts,
        "turning_points": [m["ply"] for m in moves_data if m["is_turning_point"]],
        "moves": moves_data,
    }

    cache[ckey] = result_obj
    save_json(CACHE_PATH, cache)
    return result_obj


# ---------------------------------------------------------------------------
# HTTP Request Handler
# ---------------------------------------------------------------------------
class CoachHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC_DIR), **kwargs)

    def log_message(self, format, *args):
        # Quiet clean logs
        sys.stderr.write(f"[CoachApp] {args[0]}\n")

    def _send_json(self, data, status=HTTPStatus.OK):
        raw = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_body_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        try:
            if path == "/api/health":
                return self._send_json({"ok": True, "engine_ready": ENGINE_EXE.exists()})

            if path == "/api/pgns":
                return self._send_json({"pgns": list_pgn_files()})

            if path == "/api/students":
                pgn_name = (qs.get("pgn") or [""])[0]
                if not pgn_name:
                    pgns = list_pgn_files()
                    if not pgns:
                        return self._send_json({"students": []})
                    pgn_name = pgns[0]["filename"]

                entries = index_pgn_file(pgn_name)
                stats = {}
                for e in entries:
                    if not e["has_moves"]:
                        continue
                    h = e["headers"]
                    w = h.get("White", "")
                    b = h.get("Black", "")
                    res = h.get("Result", "*")
                    we = h.get("WhiteElo", "?")
                    be = h.get("BlackElo", "?")
                    for name, col, elo in [(w, "w", we), (b, "b", be)]:
                        if not name:
                            continue
                        st = stats.setdefault(name, {"name": name, "games": 0, "wins": 0, "losses": 0, "draws": 0, "elo": elo})
                        st["games"] += 1
                        st["elo"] = elo
                        if res == "1/2-1/2":
                            st["draws"] += 1
                        elif (res == "1-0" and col == "w") or (res == "0-1" and col == "b"):
                            st["wins"] += 1
                        elif res in ("1-0", "0-1"):
                            st["losses"] += 1
                students = sorted(stats.values(), key=lambda x: (-x["games"], x["name"].lower()))
                return self._send_json({"pgn": pgn_name, "students": students})

            if path == "/api/games":
                pgn_name = (qs.get("pgn") or [""])[0]
                student = (qs.get("student") or [""])[0]
                if not pgn_name or not student:
                    return self._send_json({"games": []})
                entries = index_pgn_file(pgn_name)
                cache = load_json(CACHE_PATH, {})
                out = []
                for e in entries:
                    if not e["has_moves"]:
                        continue
                    idx = e["index"]
                    h = e["headers"]
                    w = h.get("White", "")
                    b = h.get("Black", "")
                    if student.lower() not in (w.lower(), b.lower()):
                        continue
                    is_w = w.lower() == student.lower()
                    res = h.get("Result", "*")
                    if res == "1/2-1/2":
                        outcome = "draw"
                    elif (res == "1-0" and is_w) or (res == "0-1" and not is_w):
                        outcome = "win"
                    else:
                        outcome = "loss"
                    ckey = cache_key(pgn_name, idx, student)
                    cached = cache.get(ckey)
                    out.append({
                        "pgn": pgn_name,
                        "game_index": idx,
                        "game_id": h.get("GameId") or f"game_{idx + 1}",
                        "chapter_name": h.get("ChapterName") or (f"R{h.get('Round')} vs {b if is_w else w}" if h.get("Round") and h.get("Round") not in ("-", "?") else ""),
                        "student_color": "w" if is_w else "b",
                        "opponent": b if is_w else w,
                        "opponent_elo": h.get("BlackElo" if is_w else "WhiteElo", "?"),
                        "student_elo": h.get("WhiteElo" if is_w else "BlackElo", "?"),
                        "result": res,
                        "outcome": outcome,
                        "termination": h.get("Termination", ""),
                        "moves_count": e["moves_count"],
                        "cached": cached is not None,
                        "accuracy": cached["student_accuracy"] if cached else None,
                        "acpl": cached["student_acpl"] if cached else None,
                        "blunders": cached["student_counts"]["blunder"] if cached else None,
                        "turning_points_count": len(cached["turning_points"]) if cached else None,
                    })
                return self._send_json({"games": out})

            if path == "/api/mistakes":
                student = (qs.get("student") or [""])[0].strip().lower()
                items = load_json(MISTAKES_PATH, [])
                if student:
                    items = [x for x in items if x.get("student", "").lower() == student]
                return self._send_json({"mistakes": items})

            # Static files fallback
            if path == "/" or path == "":
                self.path = "/index.html"
            elif path.startswith("/static/"):
                self.path = path[len("/static"):]
            return super().do_GET()

        except Exception as e:
            return self._send_json({"error": str(e)}, status=HTTPStatus.BAD_REQUEST)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_body_json()

            if path == "/api/upload-pgn":
                raw_name = body.get("filename", "uploaded.pgn")
                content = body.get("content", "")
                safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", Path(raw_name).name)
                if not safe_name.lower().endswith(".pgn"):
                    safe_name += ".pgn"
                if not content.strip():
                    return self._send_json({"error": "Empty PGN content"}, HTTPStatus.BAD_REQUEST)
                dest = PGNS_DIR / safe_name
                dest.write_text(content, encoding="utf-8")
                return self._send_json({"ok": True, "filename": safe_name, "pgns": list_pgn_files()})

            if path == "/api/import-lichess":
                query = (body.get("query") or "").strip()
                max_games = max(1, min(50, int(body.get("max_games", 15))))
                if not query:
                    return self._send_json({"error": "Enter a Lichess username, broadcast, study, swiss, arena, game, or .pgn URL"}, HTTPStatus.BAD_REQUEST)

                # Build candidate PGN URLs in priority order
                candidate_urls = []
                date_str = time.strftime("%Y-%m-%d")
                clean_q = query.split("#")[0].split("?")[0].rstrip("/")

                if re.match(r"^https?://.*\.pgn$", clean_q, re.I):
                    candidate_urls.append(query)
                    base = re.sub(r"[^A-Za-z0-9._-]", "_", Path(urllib.parse.urlparse(clean_q).path).name)
                    fname = base if base.lower().endswith(".pgn") else f"{base}.pgn"
                elif "lichess.org/broadcast/" in clean_q:
                    after = clean_q.split("lichess.org/broadcast/", 1)[1].strip("/")
                    parts = [p for p in after.split("/") if p]
                    slug = re.sub(r"[^A-Za-z0-9_-]", "", parts[0])[:36] if parts else "broadcast"
                    # Broadcast tournament: /broadcast/<slug>/<tournamentId> (2 parts)
                    # Broadcast round/game: /broadcast/<slug>/<roundSlug>/<roundId>(/<gameId>)? (3+ parts)
                    if len(parts) >= 3:
                        round_id = parts[2]
                        candidate_urls.append(f"https://lichess.org/api/broadcast/round/{round_id}.pgn")
                        candidate_urls.append(f"https://lichess.org/api/broadcast/{round_id}.pgn")
                        fname = f"lichess_broadcast_{slug}_{round_id}.pgn"
                    elif len(parts) == 2:
                        tid = parts[1]
                        candidate_urls.append(f"https://lichess.org/api/broadcast/{tid}.pgn")
                        candidate_urls.append(f"https://lichess.org/api/broadcast/round/{tid}.pgn")
                        fname = f"lichess_broadcast_{slug}_{tid}.pgn"
                    else:
                        return self._send_json({"error": "Could not find Broadcast ID in that URL."}, HTTPStatus.BAD_REQUEST)
                elif "lichess.org/study/" in clean_q:
                    after = clean_q.split("lichess.org/study/", 1)[1].strip("/")
                    parts = [p for p in after.split("/") if p]
                    sid = parts[0]
                    if len(parts) >= 2:
                        cid = parts[1]
                        candidate_urls.append(f"https://lichess.org/api/study/{sid}/{cid}.pgn")
                        candidate_urls.append(f"https://lichess.org/api/study/{sid}.pgn")
                        fname = f"lichess_study_{sid}_{cid}.pgn"
                    else:
                        candidate_urls.append(f"https://lichess.org/api/study/{sid}.pgn")
                        fname = f"lichess_study_{sid}.pgn"
                elif re.search(r"lichess\.org/swiss/([A-Za-z0-9]+)", clean_q):
                    tid = re.search(r"lichess\.org/swiss/([A-Za-z0-9]+)", clean_q).group(1)
                    candidate_urls.append(f"https://lichess.org/api/swiss/{tid}/games")
                    fname = f"lichess_swiss_{tid}_{date_str}.pgn"
                elif re.search(r"lichess\.org/tournament/([A-Za-z0-9]+)", clean_q):
                    tid = re.search(r"lichess\.org/tournament/([A-Za-z0-9]+)", clean_q).group(1)
                    candidate_urls.append(f"https://lichess.org/api/tournament/{tid}/games")
                    fname = f"lichess_arena_{tid}_{date_str}.pgn"
                elif re.search(r"lichess\.org/@/([A-Za-z0-9_-]+)", clean_q):
                    user = re.search(r"lichess\.org/@/([A-Za-z0-9_-]+)", clean_q).group(1)
                    candidate_urls.append(f"https://lichess.org/api/games/user/{user}?max={max_games}&evals=true&opening=true")
                    fname = f"lichess_{user}_{date_str}.pgn"
                elif re.search(r"lichess\.org/(?:game/)?([A-Za-z0-9]{8,12})(?:/(?:white|black))?$", clean_q):
                    gid = re.search(r"lichess\.org/(?:game/)?([A-Za-z0-9]{8,12})(?:/(?:white|black))?$", clean_q).group(1)[:8]
                    candidate_urls.append(f"https://lichess.org/game/export/{gid}?evals=true&opening=true")
                    fname = f"lichess_game_{gid}.pgn"
                else:
                    user = re.sub(r"[^A-Za-z0-9_-]", "", clean_q.split("/")[-1])
                    if not user:
                        return self._send_json({"error": "Invalid Lichess username or URL"}, HTTPStatus.BAD_REQUEST)
                    candidate_urls.append(f"https://lichess.org/api/games/user/{user}?max={max_games}&evals=true&opening=true")
                    fname = f"lichess_{user}_{date_str}.pgn"

                pgn_text = None
                last_err = None
                for url in candidate_urls:
                    try:
                        req = urllib.request.Request(
                            url,
                            headers={"Accept": "application/x-chess-pgn", "User-Agent": "ReplayAndReviseChessCoach/1.0"},
                        )
                        with urllib.request.urlopen(req, timeout=45) as resp:
                            pgn_text = resp.read().decode("utf-8", errors="ignore")
                        if pgn_text and '[Event "' in pgn_text:
                            break
                    except Exception as ex:
                        last_err = ex

                if not pgn_text or '[Event "' not in pgn_text:
                    msg = f"Could not fetch PGN from Lichess ({last_err})" if last_err else "No games found for that Lichess link/username."
                    return self._send_json({"error": msg}, HTTPStatus.NOT_FOUND)

                cnt = len(re.findall(r'^\[Event\s+"', pgn_text, re.M))
                dest = PGNS_DIR / fname
                dest.write_text(pgn_text, encoding="utf-8")
                PGN_INDEX_CACHE.pop(str(dest), None)
                return self._send_json({"ok": True, "filename": fname, "games_count": cnt, "pgns": list_pgn_files()})

            if path == "/api/analyze-game":
                pgn_name = body["pgn"]
                game_index = int(body["game_index"])
                student = body["student"]
                force = bool(body.get("force", False))
                data = analyze_pgn_game(pgn_name, game_index, student, force=force)
                return self._send_json(data)

            if path == "/api/legal-moves":
                fen = body["fen"]
                board = chess.Board(fen)
                over, reason = game_over_info(board)
                return self._send_json({
                    "fen": board.fen(),
                    "turn": "w" if board.turn == chess.WHITE else "b",
                    "in_check": board.is_check(),
                    "is_game_over": over,
                    "game_over_reason": reason,
                    "legal_moves": [m.uci() for m in board.legal_moves],
                })

            if path == "/api/evaluate-move":
                fen = body["fen"]
                move_uci = body["move_uci"]
                student_color = chess.WHITE if body.get("student_color", "w") == "w" else chess.BLACK
                original_uci = body.get("original_uci")
                original_cp_after = body.get("original_cp_after")

                board = chess.Board(fen)
                move = chess.Move.from_uci(move_uci)
                if move not in board.legal_moves:
                    # Try auto-queen if promotion missing
                    promo = chess.Move.from_uci(move_uci + "q")
                    if promo in board.legal_moves:
                        move = promo
                        move_uci = move.uci()
                    else:
                        return self._send_json({"valid": False, "error": "Illegal move"})

                san = board.san(move)
                limit = chess.engine.Limit(depth=13, time=0.12)
                infos = ENGINE.analyse(board, limit, multipv=3)
                if not isinstance(infos, list):
                    infos = [infos]

                top_info = infos[0]
                best_move = top_info["pv"][0]
                best_uci = best_move.uci()
                best_san = board.san(best_move)
                cp_before_stu = score_to_cp(top_info["score"], student_color)
                win_before = cp_to_win_pct(cp_before_stu)

                board.push(move)
                over, reason = game_over_info(board)
                if over:
                    if board.is_checkmate():
                        cp_after_stu = 1000
                        cp_white_after = 1000 if student_color == chess.WHITE else -1000
                        eval_white_disp = "M0" if student_color == chess.WHITE else "-M0"
                    else:
                        cp_after_stu = 0
                        cp_white_after = 0
                        eval_white_disp = "0.00"
                    ref_uci = None
                    ref_san = None
                else:
                    after_info = ENGINE.analyse(board, limit)
                    cp_after_stu = score_to_cp(after_info["score"], student_color)
                    cp_white_after = score_to_cp(after_info["score"], chess.WHITE)
                    eval_white_disp = score_to_display(after_info["score"], chess.WHITE)
                    ref_mv = after_info.get("pv", [None])[0]
                    ref_uci = ref_mv.uci() if ref_mv else None
                    ref_san = board.san(ref_mv) if (ref_mv and ref_mv in board.legal_moves) else None

                win_after = cp_to_win_pct(cp_after_stu)
                win_drop = round(max(0.0, win_before - win_after), 1)
                cp_loss = max(0, cp_before_stu - cp_after_stu)

                if original_uci and move_uci == original_uci:
                    verdict = "repeated_blunder"
                    coach_msg = (
                        f"That's the same move played in the game ({san}). "
                        + (f"Watch out for {ref_san}! " if ref_san else "")
                        + "Click Reset and try a safer or stronger move!"
                    )
                elif move_uci == best_uci or (over and board.is_checkmate()):
                    verdict = "best"
                    coach_msg = f"Spot on! {san} is Stockfish's #1 best move! You can play it out vs. the bot or continue the replay."
                elif win_drop <= 4.5 or cp_loss <= 65:
                    verdict = "great"
                    coach_msg = f"Great revision! {san} keeps your position strong (Stockfish's #1 was {best_san}). Ready to spar from here?"
                elif original_cp_after is not None and cp_after_stu >= int(original_cp_after) + 150 and win_drop < 15.0:
                    verdict = "better"
                    coach_msg = f"Much better than the game move! {san} avoids the big drop, though {best_san} is even stronger."
                elif win_drop >= 18.0:
                    verdict = "blunder"
                    coach_msg = (
                        f"Careful! {san} runs into trouble"
                        + (f" (opponent has {ref_san})" if ref_san else "")
                        + ". Try revising again or click Hint!"
                    )
                else:
                    verdict = "inaccuracy"
                    coach_msg = f"{san} is playable, but there's a sharper move here (eval dropped {win_drop:.0f}%). Try again or ask for a Hint!"

                return self._send_json({
                    "valid": True,
                    "uci": move_uci,
                    "san": san,
                    "fen_after": board.fen(),
                    "legal_moves_after": [m.uci() for m in board.legal_moves],
                    "turn_after": "w" if board.turn == chess.WHITE else "b",
                    "in_check_after": board.is_check(),
                    "is_game_over": over,
                    "game_over_reason": reason,
                    "cp_white_after": cp_white_after,
                    "eval_white": eval_white_disp,
                    "cp_student_before": cp_before_stu,
                    "cp_student_after": cp_after_stu,
                    "cp_loss": cp_loss,
                    "win_drop": win_drop,
                    "verdict": verdict,
                    "coach_message": coach_msg,
                    "best_uci": best_uci,
                    "best_san": best_san,
                    "refutation_uci": ref_uci,
                    "refutation_san": ref_san,
                })

            if path == "/api/bot-move":
                fen = body["fen"]
                elo = int(body.get("elo", 1000))
                board = chess.Board(fen)
                over, reason = game_over_info(board)
                if over:
                    return self._send_json({"is_game_over": True, "game_over_reason": reason})

                mv = ENGINE.play_rated(board, elo)
                san = board.san(mv)
                board.push(mv)
                over, reason = game_over_info(board)

                if over:
                    cp_w = (1000 if board.turn == chess.BLACK else -1000) if board.is_checkmate() else 0
                    eval_w = ("M0" if cp_w > 0 else "-M0") if board.is_checkmate() else "0.00"
                else:
                    info = ENGINE.analyse(board, chess.engine.Limit(depth=10, time=0.06))
                    cp_w = score_to_cp(info["score"], chess.WHITE)
                    eval_w = score_to_display(info["score"], chess.WHITE)

                return self._send_json({
                    "uci": mv.uci(),
                    "san": san,
                    "fen_after": board.fen(),
                    "legal_moves_after": [m.uci() for m in board.legal_moves],
                    "turn_after": "w" if board.turn == chess.WHITE else "b",
                    "in_check_after": board.is_check(),
                    "is_game_over": over,
                    "game_over_reason": reason,
                    "cp_white_after": cp_w,
                    "eval_white": eval_w,
                })

            if path == "/api/hint":
                fen = body["fen"]
                board = chess.Board(fen)
                info = ENGINE.analyse(board, chess.engine.Limit(depth=14, time=0.15))
                pv = info.get("pv", [])
                if not pv:
                    return self._send_json({"error": "No legal moves"})
                best = pv[0]
                piece = board.piece_at(best.from_square)
                piece_names = {
                    chess.PAWN: "Pawn",
                    chess.KNIGHT: "Knight",
                    chess.BISHOP: "Bishop",
                    chess.ROOK: "Rook",
                    chess.QUEEN: "Queen",
                    chess.KING: "King",
                }
                from_sq = chess.square_name(best.from_square)
                pname = piece_names.get(piece.piece_type, "piece") if piece else "piece"
                return self._send_json({
                    "from_sq": from_sq,
                    "piece_name": pname,
                    "hint_text": f"Look closely at your {pname} on {from_sq}!",
                    "best_uci": best.uci(),
                    "best_san": board.san(best),
                    "pv_san": board.variation_san(pv[:5]),
                    "eval_white": score_to_display(info["score"], chess.WHITE),
                    "cp_white": score_to_cp(info["score"], chess.WHITE),
                })

            if path == "/api/mistakes":
                items = load_json(MISTAKES_PATH, [])
                card = {
                    "id": body.get("id") or str(uuid.uuid4())[:8],
                    "student": body["student"],
                    "game_id": body.get("game_id", ""),
                    "opponent": body.get("opponent", ""),
                    "move_no": body.get("move_no", 1),
                    "side": body.get("side", "w"),
                    "fen": body["fen"],
                    "played_uci": body.get("played_uci", ""),
                    "played_san": body.get("played_san", ""),
                    "best_uci": body.get("best_uci", ""),
                    "best_san": body.get("best_san", ""),
                    "eval_before": body.get("eval_before", ""),
                    "eval_after": body.get("eval_after", ""),
                    "theme": body.get("theme", "Turning Point"),
                    "note": body.get("note", ""),
                    "attempts": int(body.get("attempts", 0)),
                    "solved_count": int(body.get("solved_count", 0)),
                    "streak": int(body.get("streak", 0)),
                    "created_at": time.strftime("%Y-%m-%d"),
                }
                # Avoid duplicate FEN for same student
                existing = next((i for i, x in enumerate(items) if x["student"].lower() == card["student"].lower() and x["fen"] == card["fen"]), None)
                if existing is not None:
                    items[existing].update({k: v for k, v in card.items() if k not in ("id", "attempts", "solved_count", "streak")})
                    card = items[existing]
                else:
                    items.append(card)
                save_json(MISTAKES_PATH, items)
                return self._send_json({"ok": True, "card": card})

            if path == "/api/mistakes/record":
                cid = body["id"]
                solved = bool(body.get("solved", False))
                items = load_json(MISTAKES_PATH, [])
                for x in items:
                    if x["id"] == cid:
                        x["attempts"] = int(x.get("attempts", 0)) + 1
                        if solved:
                            x["solved_count"] = int(x.get("solved_count", 0)) + 1
                            x["streak"] = int(x.get("streak", 0)) + 1
                        else:
                            x["streak"] = 0
                        save_json(MISTAKES_PATH, items)
                        return self._send_json({"ok": True, "card": x})
                return self._send_json({"error": "Card not found"}, HTTPStatus.NOT_FOUND)

            return self._send_json({"error": f"Unknown endpoint {path}"}, HTTPStatus.NOT_FOUND)

        except Exception as e:
            return self._send_json({"error": str(e)}, status=HTTPStatus.BAD_REQUEST)

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path.startswith("/api/mistakes/"):
            cid = parsed.path.split("/")[-1]
            items = load_json(MISTAKES_PATH, [])
            new_items = [x for x in items if x["id"] != cid]
            save_json(MISTAKES_PATH, new_items)
            return self._send_json({"ok": True, "deleted": cid})
        return self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)


def main():
    port = int(os.environ.get("PORT") or os.environ.get("COACH_PORT") or "8765")
    host = os.environ.get("HOST") or ("0.0.0.0" if os.environ.get("PORT") else "127.0.0.1")
    server = ThreadingHTTPServer((host, port), CoachHandler)
    print(f"Replay & Revise Chess Coaching App running at http://{host}:{port}", flush=True)
    print(f"PGN folders: {PGNS_DIR} (and {WORKSPACE_DIR})", flush=True)
    print(f"Stockfish engine: {ENGINE_EXE} (exists={ENGINE_EXE.exists()})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        ENGINE.quit()
        server.server_close()


if __name__ == "__main__":
    main()
