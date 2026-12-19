# ECOSPECTIVE Backend

FastAPI service for the ECOSPECTIVE geospatial environmental intelligence platform.

## Requirements

- Python 3.10 or newer
- pip

## Local setup (Windows PowerShell)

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

If PowerShell blocks virtual-environment activation, run the commands below in Command Prompt instead:

```bat
.venv\Scripts\activate.bat
```

## Verify the API

- Health endpoint: http://127.0.0.1:8000/api/v1/health
- API documentation: http://127.0.0.1:8000/docs
- Platform information: http://127.0.0.1:8000/api/v1/platform

This is the initial API foundation. Database persistence, geospatial processing endpoints and trained ML models are not implemented yet; they will be added in later development phases after their data and validation requirements are defined.
