import os
from collections.abc import Generator
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import create_engine, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

load_dotenv(Path(__file__).resolve().parents[1] / ".env", override=False)

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql+psycopg://ecospective:ecospective_dev_password@localhost:5432/ecospective",
)

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    future=True,
)

SessionLocal = sessionmaker(
    bind=engine,
    autoflush=False,
    autocommit=False,
    future=True,
)


class Base(DeclarativeBase):
    pass


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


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
