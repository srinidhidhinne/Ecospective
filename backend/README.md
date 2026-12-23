# ECOSPECTIVE Backend

FastAPI service for the ECOSPECTIVE geospatial environmental intelligence platform.

## Requirements

- Python 3.10 or newer
- Docker Desktop with Docker Compose
- Git

## Start PostgreSQL + PostGIS

Run these commands from the repository root:

```powershell
docker compose up -d db
docker compose ps
```

Wait until the database container reports that it is healthy.

The local development database is configured as:

- Database: `ecospective`
- User: `ecospective`
- Password: `ecospective_dev_password`
- Port: `5432`

These credentials are for local development only. Do not use them in a deployed environment.

## Start the FastAPI backend (Windows PowerShell)

From the repository root:

```powershell
cd backend
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
Copy-Item .env.example .env
uvicorn app.main:app --reload
```

If PowerShell blocks virtual-environment activation, use Command Prompt and run:

```bat
.venv\Scripts\activate.bat
```

If you already created the virtual environment, activate it and run `pip install -r requirements.txt` again to install the new database packages.

If a `.env` file already exists, add or update its `DATABASE_URL` value to match the local development database shown in `.env.example`.

## Verify the services

- API health: http://127.0.0.1:8000/api/v1/health
- Database + PostGIS health: http://127.0.0.1:8000/api/v1/health/database
- API documentation: http://127.0.0.1:8000/docs

The database health endpoint should return `"status": "healthy"` and a PostGIS version.

## Stop the database

```powershell
docker compose down
```

To delete the local database and all its stored data (destructive):

```powershell
docker compose down -v
```

Do not run the destructive command unless you intentionally want to reset the local database.
