# Replay & Revise — Chess Coaching Studio

An interactive chess coaching web app powered by **Stockfish** and `python-chess`:

- **Guided Replay & Revise:** Auto-pauses before student mistakes so students can revise moves live and get Stockfish coaching feedback.
- **What-If Sparring:** Play out revised moves against a rating-matched Stockfish opponent (`600–2000 Elo`).
- **Mistake Bank Quiz:** Spaced-repetition mistake cards saved per student with streaks.
- **One-Click Lichess Import & PGN Upload:** Fetch latest games from any Lichess username or Swiss/Arena tournament URL, or upload `.pgn` files.

## Deploy to Render (Free Tier)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/vetmohit89/chess-coach-studio)

## Run Locally

```bash
pip install -r requirements.txt
python app.py
```
Then open `http://127.0.0.1:8765`.
