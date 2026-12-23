# Run Visiban from source

Run the backend and frontend directly on your machine, without Docker. This is for contributors.

**Go deeper:** [Local configuration](local-configuration.md), [Testing](testing.md), [Dependency lock](dependency-lock.md).

## Backend

```bash
cd backend
python -m venv .venv
source .venv/bin/activate       # Windows: .venv\Scripts\activate
pip install -r requirements.txt
# Docker images install the hash-pinned backend/requirements.lock instead. If
# you edit requirements.txt, run scripts/lock-backend-requirements.sh and commit
# the regenerated lock (see docs/development/dependency-lock.md).
# Re-run `pip install -r requirements.txt` after every pull that changes
# requirements.txt: a stale venv shows up as a bare ModuleNotFoundError (e.g.
# mcp 1.x vs the 2.x pin), not as a clear "out of date" message. From a
# checkout, `scripts/wt doctor` warns about any `==` pin that differs from
# what is installed, naming the package and both versions.

cp ../.env.example .env
# The example DATABASE_URL names the Compose-only host `db`:
# set DATABASE_URL=sqlite:///db.sqlite3 for local SQLite

python manage.py migrate
python manage.py ensure_site_admin   # prints one-time password
python manage.py runserver
```

## Frontend

```bash
cd frontend
npm install
npm run dev
```

**Point Vite at the API:** `npm run dev` expects the backend at `http://localhost:8000`. Create `frontend/.env.local` to tell Vite where the API is. The file is gitignored; never commit it.

```bash
# frontend/.env.local — local dev only, never included in Docker builds
VITE_API_URL=http://localhost:8000
```

A commented template is at `frontend/.env.local.example`.
