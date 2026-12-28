@echo off
title Replay & Revise - Chess Coaching App
cd /d "%~dp0"
echo Starting Replay & Revise Chess Coaching App on http://127.0.0.1:8765 ...
start "" "http://127.0.0.1:8765"
python app.py
pause
