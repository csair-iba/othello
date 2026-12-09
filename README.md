# Othello

An Othello (Reversi) engine (Monte Carlo Tree Search + a CNN, AlphaZero-style) with a static web frontend, built by CSAIR at IBA Karachi. Played live at [csair-iba.github.io/othello](https://csair-iba.github.io/othello/).

## Structure

- `frontend/`: static HTML/CSS/JS board UI published to GitHub Pages via `.github/workflows/pages.yml` at `/othello/`.
- `backend/`: FastAPI server wrapping the C++ bitboard + MCTS + CNN engine, deployed to Google Cloud Run. See `backend/README.md`.

## Local development

Set up the backend virtual environment and start the API on port `8000` (see `backend/README.md` for model checkpoint placement and the optional C++ extension):

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple -r requirements.txt
uvicorn main:app --reload --port 8000
```

Serve the static frontend on port `8001`:

```bash
python3 -m http.server 8001 --directory frontend
```

Open `http://127.0.0.1:8001/?api=http://localhost:8000` to point the frontend at your local backend (without `?api=`, it uses the deployed Cloud Run URL set in `DEFAULT_API_URL` at the top of `frontend/js/othello.js`).

## Deployment

- **Frontend:** Enable GitHub Pages in `csair-iba/othello` (`Settings > Pages > Source: GitHub Actions`). Pushes touching `frontend/` deploy automatically to `https://csair-iba.github.io/othello/`.
- **Backend:** Ensure `ALLOWED_ORIGINS` on Cloud Run includes `https://csair-iba.github.io`.

## Provenance

The board representation, MCTS, and CNN architecture originated in [`othello-engine`](https://github.com/syedtaha22/othello-engine), including the training loop that produced the deployed model. This repository is focused on serving moves and hosting the web interface.

## License

MIT, see [LICENSE](LICENSE).
