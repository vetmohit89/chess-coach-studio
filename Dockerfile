FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends stockfish \
    && rm -rf /var/lib/apt/lists/* \
    && (test -x /usr/games/stockfish || ln -sf "$(which stockfish)" /usr/games/stockfish)

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py .
COPY static ./static
COPY pgns ./pgns
COPY data ./data

ENV STOCKFISH_PATH=/usr/games/stockfish
ENV STOCKFISH_THREADS=1
ENV STOCKFISH_HASH=32
ENV PYTHONUNBUFFERED=1

EXPOSE 8765
CMD ["python", "app.py"]
