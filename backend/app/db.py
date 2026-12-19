import os

from dotenv import load_dotenv
from sqlalchemy import create_engine, text
from sqlalchemy.exc import SQLAlchemyError

load_dotenv()

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql+psycopg://ecospective:ecospective_dev_password@localhost:5432/ecospective",
)

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    future=True,
)


def check_database_connection() -> dict:
    """Check PostgreSQL connectivity and confirm that PostGIS is enabled."""
    try:
        with engine.connect() as connection:
            postgis_version = connection.execute(
                text("SELECT PostGIS_Full_Version()")
            ).scalar_one()

        return {
            "connected": True,
            "database": "postgresql",
            "extension": "postgis",
            "postgis_version": postgis_version,
        }
    except SQLAlchemyError:
        return {
            "connected": False,
            "database": "postgresql",
            "extension": "postgis",
        }
