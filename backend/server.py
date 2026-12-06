import base64
import logging
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

import bcrypt
import jwt
from dotenv import load_dotenv
from fastapi import APIRouter, Depends, FastAPI, File, Form, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel, EmailStr, Field

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / ".env")
MONGO_URL = os.environ["MONGO_URL"]
DB_NAME = os.getenv("DB_NAME", "medivault")
JWT_SECRET = os.getenv("JWT_SECRET", "medivault-development-secret")
PUBLIC_APP_URL = os.getenv("PUBLIC_APP_URL", "http://localhost:8081").rstrip("/")
client = AsyncIOMotorClient(MONGO_URL)
db = client[DB_NAME]
logger = logging.getLogger("medivault")

app = FastAPI(title="MediVault API")
api = APIRouter(prefix="/api")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def token_for(user: dict[str, Any]) -> str:
    return jwt.encode({"sub": user["id"], "exp": datetime.now(timezone.utc) + timedelta(days=7)}, JWT_SECRET, algorithm="HS256")


async def auth_user(authorization: str = Header(default="")) -> dict[str, Any]:
    if not authorization.startswith("Bearer "):
        raise HTTPException(401, "Your session expired. Please sign in again.")
    try:
        payload = jwt.decode(authorization[7:], JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Your session expired. Please sign in again.")
    user = await db.users.find_one({"id": payload.get("sub")}, {"_id": 0})
    if not user:
        raise HTTPException(401, "Your session expired. Please sign in again.")
    return user


class Credentials(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class SignupInput(Credentials):
    name: str = Field(min_length=2, max_length=80)


class ProfileInput(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    blood_group: Optional[str] = None
    date_of_birth: Optional[str] = None
    allergies: list[str] = []
    conditions: list[str] = []
    emergency_contact: dict[str, str] = {}


class EmergencyInput(BaseModel):
    include_blood_group: bool = True
    include_allergies: bool = False
    include_conditions: bool = False
    include_emergency_contact: bool = True


class ShareInput(BaseModel):
    record_ids: list[str] = Field(min_length=1)
    expires_at: str  # ISO date string, YYYY-MM-DD, must be today or later


def safe_user(user: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in user.items() if k not in {"password_hash", "_id"}}


@api.post("/auth/signup")
async def signup(body: SignupInput):
    email = body.email.lower()
    if await db.users.find_one({"email": email}, {"_id": 0}):
        raise HTTPException(409, "An account with this email already exists.")
    user = {"id": str(uuid.uuid4()), "email": email, "name": body.name.strip(), "password_hash": bcrypt.hashpw(body.password.encode(), bcrypt.gensalt()).decode(), "created_at": now_iso()}
    await db.users.insert_one(user.copy())
    await db.profiles.insert_one({"user_id": user["id"], "name": user["name"], "blood_group": None, "date_of_birth": None, "allergies": [], "conditions": [], "emergency_contact": {}})
    return {"token": token_for(user), "user": safe_user(user)}


@api.post("/auth/login")
async def login(body: Credentials):
    user = await db.users.find_one({"email": body.email.lower()}, {"_id": 0})
    if not user or not bcrypt.checkpw(body.password.encode(), user["password_hash"].encode()):
        raise HTTPException(401, "Email or password is incorrect. Please try again.")
    return {"token": token_for(user), "user": safe_user(user)}


@api.get("/profile")
async def profile(user: dict[str, Any] = Depends(auth_user)):
    item = await db.profiles.find_one({"user_id": user["id"]}, {"_id": 0})
    if not item:
        item = {"user_id": user["id"], "name": user["name"], "blood_group": None, "date_of_birth": None, "allergies": [], "conditions": [], "emergency_contact": {}}
    item.pop("user_id", None)
    return {**item, "email": user["email"]}


@api.put("/profile")
async def update_profile(body: ProfileInput, user: dict[str, Any] = Depends(auth_user)):
    values = body.model_dump()
    values["user_id"] = user["id"]
    await db.profiles.replace_one({"user_id": user["id"]}, values, upsert=True)
    await db.users.update_one({"id": user["id"]}, {"$set": {"name": body.name.strip()}})
    values.pop("user_id", None)
    return {**values, "email": user["email"]}


def record_response(doc: dict[str, Any]) -> dict[str, Any]:
    doc = {k: v for k, v in doc.items() if k != "_id"}
    doc.setdefault("file_size", 0)
    return doc


@api.post("/records")
async def create_record(
    name: str = Form(...),
    document_type: str = Form(...),
    record_date: str = Form(...),
    file: Optional[UploadFile] = File(None),
    user: dict[str, Any] = Depends(auth_user),
):
    if not 2 <= len(name.strip()) <= 60:
        raise HTTPException(422, "Document name must be between 2 and 60 characters.")
    if document_type not in {"Lab report", "Prescription", "X-ray", "Other"}:
        raise HTTPException(422, "Choose a document type.")
    try:
        chosen_date = datetime.fromisoformat(record_date).date()
        if chosen_date > datetime.now(timezone.utc).date():
            raise ValueError()
    except ValueError:
        raise HTTPException(422, "Record date must be a valid date that is not in the future.")
    content = b""
    filename = name.strip()
    content_type = "application/octet-stream"
    if file:
        content = await file.read()
        if len(content) > 10 * 1024 * 1024:
            raise HTTPException(422, "Files must be 10 MB or smaller.")
        filename = file.filename or filename
        content_type = file.content_type or content_type
    item = {"id": str(uuid.uuid4()), "user_id": user["id"], "name": name.strip(), "document_type": document_type, "record_date": record_date, "upload_date": now_iso(), "file_size": len(content), "filename": filename, "content_type": content_type, "content_base64": base64.b64encode(content).decode() if content else ""}
    await db.records.insert_one(item.copy())
    return record_response(item)


@api.get("/records")
async def records(query: str = Query(""), type: str = Query(""), from_date: str = Query("", alias="from"), to_date: str = Query("", alias="to"), user: dict[str, Any] = Depends(auth_user)):
    criteria: dict[str, Any] = {"user_id": user["id"]}
    if query:
        criteria["name"] = {"$regex": query, "$options": "i"}
    if type:
        criteria["document_type"] = type
    if from_date or to_date:
        criteria["record_date"] = {}
        if from_date:
            criteria["record_date"]["$gte"] = from_date
        if to_date:
            criteria["record_date"]["$lte"] = to_date
    docs = await db.records.find(criteria, {"_id": 0, "content_base64": 0}).sort("record_date", -1).to_list(100)
    return [record_response(d) for d in docs]


@api.get("/records/{record_id}")
async def record(record_id: str, user: dict[str, Any] = Depends(auth_user)):
    item = await db.records.find_one({"id": record_id, "user_id": user["id"]}, {"_id": 0})
    if not item:
        raise HTTPException(404, "This record could not be found")
    return record_response(item)


@api.put("/records/{record_id}")
async def update_record(record_id: str, name: str = Form(...), document_type: str = Form(...), record_date: str = Form(...), user: dict[str, Any] = Depends(auth_user)):
    updated = await db.records.find_one_and_update({"id": record_id, "user_id": user["id"]}, {"$set": {"name": name.strip(), "document_type": document_type, "record_date": record_date}}, {"_id": 0, "return_document": True})
    if not updated:
        raise HTTPException(404, "This record could not be found")
    return record_response(updated)


@api.delete("/records/{record_id}")
async def delete_record(record_id: str, user: dict[str, Any] = Depends(auth_user)):
    result = await db.records.delete_one({"id": record_id, "user_id": user["id"]})
    if not result.deleted_count:
        raise HTTPException(404, "This record could not be found")
    return {"deleted": True}


async def emergency_doc(user: dict[str, Any], body: EmergencyInput, token: Optional[str] = None):
    profile_doc = await db.profiles.find_one({"user_id": user["id"]}, {"_id": 0}) or {}
    emergency_token = token or secrets.token_urlsafe(24)
    doc = {"user_id": user["id"], "token": emergency_token, "active": True, "include_blood_group": body.include_blood_group, "include_allergies": body.include_allergies, "include_conditions": body.include_conditions, "include_emergency_contact": body.include_emergency_contact, "created_at": now_iso()}
    await db.emergency.update_many({"user_id": user["id"], "active": True}, {"$set": {"active": False}})
    await db.emergency.insert_one(doc.copy())
    return {"token": emergency_token, "patient_id": f"MV-{user['id'][:6].upper()}", "name": user["name"], "profile": profile_doc, "selected": body.model_dump()}


@api.post("/emergency/generate")
async def generate_emergency(body: EmergencyInput, user: dict[str, Any] = Depends(auth_user)):
    return await emergency_doc(user, body)


@api.post("/emergency/regenerate")
async def regenerate_emergency(body: EmergencyInput, user: dict[str, Any] = Depends(auth_user)):
    return await emergency_doc(user, body)


@api.get("/emergency/{token}")
async def public_emergency(token: str):
    item = await db.emergency.find_one({"token": token}, {"_id": 0})
    if not item or not item.get("active"):
        return {"active": False, "message": "This emergency ID is no longer active"}
    user = await db.users.find_one({"id": item["user_id"]}, {"_id": 0})
    profile_doc = await db.profiles.find_one({"user_id": item["user_id"]}, {"_id": 0}) or {}
    selected = {"name": user["name"], "patient_id": f"MV-{user['id'][:6].upper()}"}
    if item["include_blood_group"]:
        selected["blood_group"] = profile_doc.get("blood_group")
    if item["include_allergies"]:
        selected["allergies"] = profile_doc.get("allergies", [])
    if item["include_conditions"]:
        selected["conditions"] = profile_doc.get("conditions", [])
    if item["include_emergency_contact"]:
        selected["emergency_contact"] = profile_doc.get("emergency_contact", {})
    return {"active": True, **selected}


@api.post("/shares")
async def create_share(body: ShareInput, user: dict[str, Any] = Depends(auth_user)):
    # Validate expiry date: must be a valid ISO date and not in the past
    try:
        expiry_date = datetime.fromisoformat(body.expires_at).date()
        if expiry_date < datetime.now(timezone.utc).date():
            raise ValueError()
    except ValueError:
        raise HTTPException(422, "Expiry date must be today or a future date (YYYY-MM-DD).")

    # Confirm every requested record belongs to this user
    unique_ids = list(set(body.record_ids))
    count = await db.records.count_documents({"id": {"$in": unique_ids}, "user_id": user["id"]})
    if count != len(unique_ids):
        raise HTTPException(400, "One or more records were not found in your account.")

    token = secrets.token_urlsafe(32)
    share_url = f"{PUBLIC_APP_URL}/share/{token}"
    item = {
        "id": str(uuid.uuid4()),
        "user_id": user["id"],
        "record_ids": unique_ids,
        "expires_at": body.expires_at,
        "created_at": now_iso(),
        "active": True,
        "token": token,
        "url": share_url,
    }
    await db.shares.insert_one(item.copy())
    return record_response(item)


@api.get("/shares")
async def shares(user: dict[str, Any] = Depends(auth_user)):
    today = datetime.now(timezone.utc).date().isoformat()
    docs = await db.shares.find({"user_id": user["id"], "active": True}, {"_id": 0}).sort("created_at", -1).to_list(100)
    # Mark expired shares inactive lazily and exclude them from the response
    active = []
    expired_ids = []
    for doc in docs:
        if doc.get("expires_at", "9999-12-31") < today:
            expired_ids.append(doc["id"])
        else:
            active.append(record_response(doc))
    if expired_ids:
        await db.shares.update_many({"id": {"$in": expired_ids}}, {"$set": {"active": False}})
    return active


@api.delete("/shares/{share_id}")
async def revoke_share(share_id: str, user: dict[str, Any] = Depends(auth_user)):
    result = await db.shares.update_one({"id": share_id, "user_id": user["id"], "active": True}, {"$set": {"active": False}})
    if not result.modified_count:
        raise HTTPException(404, "This share link could not be found.")
    return {"revoked": True}


@api.get("/shares/public/{token}")
async def public_share(token: str):
    """Read-only, unauthenticated endpoint that returns shared records for a valid token."""
    today = datetime.now(timezone.utc).date().isoformat()
    share = await db.shares.find_one({"token": token}, {"_id": 0})
    if not share or not share.get("active"):
        raise HTTPException(404, "This link has expired or was removed.")
    if share.get("expires_at", "9999-12-31") < today:
        await db.shares.update_one({"token": token}, {"$set": {"active": False}})
        raise HTTPException(404, "This link has expired or was removed.")
    docs = await db.records.find(
        {"id": {"$in": share["record_ids"]}},
        {"_id": 0, "id": 1, "name": 1, "document_type": 1, "record_date": 1},
    ).to_list(100)
    return {"expires_at": share["expires_at"], "records": docs}


@api.get("/health-summary")
async def health_summary(user: dict[str, Any] = Depends(auth_user)):
    items = await db.records.find({"user_id": user["id"]}, {"_id": 0, "document_type": 1}).to_list(100)
    return {"records": len(items), "reports": sum(1 for i in items if i.get("document_type") == "Lab report"), "prescriptions": sum(1 for i in items if i.get("document_type") == "Prescription")}


async def seed_demo() -> None:
    email = "demo@medivault.app"
    if await db.users.find_one({"email": email}, {"_id": 0}):
        return
    user = {"id": str(uuid.uuid4()), "email": email, "name": "Aisha Khan", "password_hash": bcrypt.hashpw(b"Demo@1234", bcrypt.gensalt()).decode(), "created_at": now_iso()}
    await db.users.insert_one(user.copy())
    await db.profiles.insert_one({"user_id": user["id"], "name": user["name"], "blood_group": "O+", "date_of_birth": "1993-05-14", "allergies": ["Penicillin"], "conditions": ["Mild asthma"], "emergency_contact": {"name": "Omar Khan", "relationship": "Brother", "phone": "03001234567"}})
    seeds = [("Annual Blood Work", "Lab report", "2026-02-18", "PDF"), ("Chest X-ray", "X-ray", "2026-01-30", "JPG"), ("Vitamin D Prescription", "Prescription", "2025-12-10", "PDF"), ("Vaccination Record", "Other", "2025-11-03", "PDF"), ("Lipid Profile", "Lab report", "2025-09-21", "PDF"), ("Eye Examination", "Other", "2025-07-16", "JPG")]
    await db.records.insert_many([{ "id": str(uuid.uuid4()), "user_id": user["id"], "name": n, "document_type": t, "record_date": d, "upload_date": now_iso(), "file_size": 245760, "filename": f"{n.replace(' ', '_')}.{ext.lower()}", "content_type": "application/pdf" if ext == "PDF" else "image/jpeg", "content_base64": ""} for n, t, d, ext in seeds])


@app.get("/health")
async def health():
    return {"status": "ok"}


app.include_router(api)
app.add_middleware(CORSMiddleware, allow_credentials=True, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.on_event("startup")
async def startup():
    await seed_demo()


@app.on_event("shutdown")
async def shutdown():
    client.close()