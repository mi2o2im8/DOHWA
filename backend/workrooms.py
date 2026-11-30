"""Persistent workrooms, chat, and WebRTC signaling."""

import hashlib
import hmac
import json
import os
import random
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

router = APIRouter(prefix="/rooms", tags=["workrooms"])
CAPACITY = 6
LEASE_SECONDS = 30


# ⭐ 방과 메시지는 접속 상태와 별개로 영속 저장합니다.
@contextmanager
def transaction():
    path = os.getenv("DOHWA_WORKROOM_DB", str(Path(__file__).with_name("workrooms.sqlite3")))
    connection = sqlite3.connect(path, timeout=10)
    connection.row_factory = sqlite3.Row
    try:
        connection.executescript("""
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS rooms (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL,
                category TEXT NOT NULL, number TEXT UNIQUE, password TEXT,
                closed INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS members (
                room TEXT REFERENCES rooms(id), peer TEXT, user TEXT, name TEXT,
                expires REAL, mic INTEGER DEFAULT 0, headset INTEGER DEFAULT 1,
                speaking INTEGER DEFAULT 0, screen INTEGER DEFAULT 0, camera INTEGER DEFAULT 0,
                PRIMARY KEY (room, peer)
            );
            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT REFERENCES rooms(id),
                name TEXT, body TEXT, created REAL
            );
            CREATE TABLE IF NOT EXISTS signals (
                id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT REFERENCES rooms(id),
                sender TEXT, recipient TEXT, body TEXT, created REAL
            );
        """)
        connection.execute("BEGIN IMMEDIATE")
        now = time.time()
        connection.execute("DELETE FROM members WHERE expires < ?", (now,))
        connection.execute("DELETE FROM signals WHERE created < ?", (now - 60,))
        yield connection
        connection.commit()
    finally:
        connection.close()


class Identity(BaseModel):
    id: str
    name: str


def identity(authorization: Annotated[str | None, Header()] = None):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "로그인 후 작업방을 이용해 주세요.")
    url = os.getenv("SUPABASE_URL")
    key = os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise HTTPException(503, "작업방 로그인 서버 설정을 확인해 주세요.")
    try:
        response = httpx.get(
            url.rstrip("/") + "/auth/v1/user",
            headers={"apikey": key, "Authorization": authorization},
            timeout=5,
        )
        if response.status_code in (401, 403):
            raise HTTPException(401, "다시 로그인해 주세요.")
        response.raise_for_status()
        user = response.json()
        nickname = user.get("user_metadata", {}).get("nickname")
        if not nickname:
            profiles = httpx.get(
                url.rstrip("/") + "/rest/v1/profiles",
                params={"id": f"eq.{user['id']}", "select": "nickname"},
                headers={"apikey": key, "Authorization": authorization},
                timeout=5,
            )
            if profiles.is_success and profiles.json():
                nickname = profiles.json()[0].get("nickname")
        return Identity(id=user["id"], name=str(nickname or "작업자")[:32])
    except (httpx.HTTPError, ValueError, KeyError):
        raise HTTPException(503, "작업방 로그인 확인에 실패했어요.")


User = Annotated[Identity, Depends(identity)]


class RoomCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    category: Literal["free", "drawing", "feedback"]
    visibility: Literal["public", "private"]
    password: str = Field(default="", max_length=128)


class Join(BaseModel):
    peer: UUID
    password: str | None = Field(default=None, max_length=128)
    previous: UUID | None = None


class Presence(BaseModel):
    mic: bool
    headset: bool
    speaking: bool
    screen: bool
    camera: bool


class Message(BaseModel):
    body: str = Field(min_length=1, max_length=300)


class Signal(BaseModel):
    recipient: UUID
    kind: Literal["offer", "answer", "candidate"]
    data: dict


def password_hash(password, salt):
    digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1)
    return f"{salt}:{digest.hex()}"


def get_room(db, room_id):
    room = db.execute("SELECT * FROM rooms WHERE id = ?", (room_id,)).fetchone()
    if not room:
        raise HTTPException(404, "작업방을 찾을 수 없어요.")
    if room["closed"]:
        raise HTTPException(410, "종료된 작업방이에요.")
    return room


def require_member(db, room_id, peer, user):
    member = db.execute(
        "SELECT * FROM members WHERE room = ? AND peer = ? AND user = ?",
        (room_id, str(peer), user.id),
    ).fetchone()
    if not member:
        raise HTTPException(403, "작업방에 다시 입장해 주세요.")
    return member


@router.get("")
def list_rooms():
    with transaction() as db:
        return [
            dict(row) | {"description": "", "capacity": CAPACITY}
            for row in db.execute("""
                SELECT r.id, r.name, r.category, COUNT(m.peer) AS memberCount
                FROM rooms r LEFT JOIN members m ON m.room = r.id
                WHERE r.closed = 0 AND r.number IS NULL
                GROUP BY r.id ORDER BY r.created DESC
            """)
        ]


@router.post("")
def create_room(data: RoomCreate, user: User):
    name = data.name.strip()
    if not name or (data.visibility == "private" and not data.password.strip()):
        raise HTTPException(422, "방 이름과 비공개 비밀번호를 확인해 주세요.")
    room_id = str(uuid4())
    number = None
    password = None
    with transaction() as db:
        if data.visibility == "private":
            for _ in range(20):
                number = str(secrets.randbelow(900000) + 100000)
                if not db.execute("SELECT 1 FROM rooms WHERE number = ?", (number,)).fetchone():
                    break
            else:
                raise HTTPException(503, "방 번호를 만드는 중 오류가 발생했어요.")
            password = password_hash(data.password, secrets.token_hex(16))
        db.execute(
            "INSERT INTO rooms VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
            (room_id, user.id, name, data.category, number, password, time.time()),
        )
    return {"id": room_id, "name": name, "visibility": data.visibility, "roomNumber": number}


@router.post("/{room_reference}/join")
def join_room(room_reference: str, data: Join, user: User):
    peer = str(data.peer)
    with transaction() as db:
        lookup = db.execute("SELECT id FROM rooms WHERE number = ?", (room_reference,)).fetchone()
        room = get_room(db, lookup["id"] if lookup else room_reference)
        room_id = room["id"]
        existing = db.execute(
            "SELECT user FROM members WHERE room = ? AND peer = ?", (room_id, peer)
        ).fetchone()
        if existing and existing["user"] != user.id:
            raise HTTPException(403, "다시 입장해 주세요.")
        previous = db.execute(
            "SELECT 1 FROM members WHERE room = ? AND peer = ? AND user = ?",
            (room_id, str(data.previous), user.id),
        ).fetchone()
        if room["password"] and not existing and not previous and room["owner"] != user.id:
            salt = room["password"].split(":")[0]
            if not data.password or not hmac.compare_digest(password_hash(data.password, salt), room["password"]):
                raise HTTPException(403, "방 번호 또는 비밀번호를 확인해 주세요.")
        if previous and data.previous != data.peer:
            db.execute("DELETE FROM members WHERE room = ? AND peer = ?", (room_id, str(data.previous)))
        count = db.execute("SELECT COUNT(*) FROM members WHERE room = ?", (room_id,)).fetchone()[0]
        if not existing and count >= CAPACITY:
            raise HTTPException(409, "작업방의 정원이 찼어요.")
        db.execute("""
            INSERT INTO members (room, peer, user, name, expires) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (room, peer) DO UPDATE SET expires = excluded.expires
        """, (room_id, peer, user.id, user.name, time.time() + LEASE_SECONDS))
        return {"id": room_id, "name": room["name"], "owner": room["owner"] == user.id, "peer": peer}


@router.post("/{room_id}/state")
def room_state(room_id: str, peer: UUID, presence: Presence, user: User, after: int = 0, signal_after: int = 0):
    peer_id = str(peer)
    with transaction() as db:
        get_room(db, room_id)
        require_member(db, room_id, peer, user)
        db.execute("""
            UPDATE members SET expires = ?, mic = ?, headset = ?, speaking = ?, screen = ?, camera = ?
            WHERE room = ? AND peer = ?
        """, (time.time() + LEASE_SECONDS, presence.mic, presence.headset, presence.speaking,
              presence.screen, presence.camera, room_id, peer_id))
        members = db.execute("""
            SELECT peer AS id, name, mic, headset, speaking, screen, camera
            FROM members WHERE room = ? ORDER BY peer
        """, (room_id,))
        messages = db.execute("""
            SELECT id, name, body, created FROM messages
            WHERE room = ? AND id > ? ORDER BY id LIMIT 200
        """, (room_id, after))
        signals = db.execute("""
            SELECT id, sender, body FROM signals WHERE room = ? AND recipient = ? AND id > ?
            ORDER BY id LIMIT 200
        """, (room_id, peer_id, signal_after))
        return {
            "members": [dict(row) for row in members],
            "messages": [dict(row) for row in messages],
            "signals": [
                {"id": row["id"], "sender": row["sender"], **json.loads(row["body"])}
                for row in signals
            ],
        }


@router.post("/{room_id}/signal")
def signal_peer(room_id: str, peer: UUID, signal: Signal, user: User):
    body = signal.model_dump_json(exclude={"recipient"})
    if len(body) > 65536:
        raise HTTPException(413, "연결 정보가 너무 커요.")
    with transaction() as db:
        get_room(db, room_id)
        require_member(db, room_id, peer, user)
        recipient = str(signal.recipient)
        if not db.execute(
            "SELECT 1 FROM members WHERE room = ? AND peer = ?", (room_id, recipient)
        ).fetchone():
            raise HTTPException(404, "참여자가 연결을 종료했어요.")
        db.execute(
            "INSERT INTO signals (room, sender, recipient, body, created) VALUES (?, ?, ?, ?, ?)",
            (room_id, str(peer), recipient, body, time.time()),
        )
    return {"ok": True}


@router.post("/{room_id}/messages")
def write_message(room_id: str, peer: UUID, message: Message, user: User):
    body = message.body.strip()
    if not body:
        raise HTTPException(422, "메시지를 입력해 주세요.")
    with transaction() as db:
        get_room(db, room_id)
        member = require_member(db, room_id, peer, user)
        db.execute(
            "INSERT INTO messages (room, name, body, created) VALUES (?, ?, ?, ?)",
            (room_id, member["name"], body, time.time()),
        )
    return {"ok": True}


DICE = (
    ("고양이", "찻잔", "고래", "낡은 우산", "유리병"),
    ("비 오는 시장", "달빛 아래 정원", "우주 우체국", "꿈속의 기차역"),
    ("라벤더와 크림색", "청록과 금색", "코랄과 남색", "세이지와 살구색"),
)


@router.post("/{room_id}/dice")
def roll_dice(room_id: str, peer: UUID, user: User):
    with transaction() as db:
        get_room(db, room_id)
        require_member(db, room_id, peer, user)
    ideas = None
    # 설정된 서버의 AI 추천 어댑터는 { "ideas": ["사물·동물", "콘셉트", "색감"] }를 반환합니다.
    if recommend_url := os.getenv("DOHWA_DICE_RECOMMENDER_URL"):
        try:
            response = httpx.post(
                recommend_url,
                json={"categories": ["사물 또는 동물", "콘셉트", "색감"]},
                timeout=5,
            )
            response.raise_for_status()
            candidate = response.json()["ideas"]
            if isinstance(candidate, list) and len(candidate) == 3 and all(
                isinstance(item, str) and 0 < len(item.strip()) <= 60 for item in candidate
            ):
                ideas = candidate
        except (httpx.HTTPError, KeyError, ValueError, TypeError):
            pass
    label = "AI 추천" if ideas else "샘플 무작위 추천"
    ideas = ideas or [random.choice(group) for group in DICE]
    body = f"[{label}] " + " / ".join(ideas)
    with transaction() as db:
        get_room(db, room_id)
        require_member(db, room_id, peer, user)
        db.execute(
            "INSERT INTO messages (room, name, body, created) VALUES (?, ?, ?, ?)",
            (room_id, "캐릭터봇", body, time.time()),
        )
    return {"ok": True}


@router.post("/{room_id}/leave")
def leave_room(room_id: str, peer: UUID, user: User):
    with transaction() as db:
        db.execute("DELETE FROM members WHERE room = ? AND peer = ? AND user = ?", (room_id, str(peer), user.id))
    return {"ok": True}


@router.post("/{room_id}/close")
def close_room(room_id: str, user: User):
    with transaction() as db:
        room = get_room(db, room_id)
        if room["owner"] != user.id:
            raise HTTPException(403, "방장만 작업방을 종료할 수 있어요.")
        db.execute("UPDATE rooms SET closed = 1 WHERE id = ?", (room_id,))
        db.execute("DELETE FROM messages WHERE room = ?", (room_id,))
        db.execute("DELETE FROM members WHERE room = ?", (room_id,))
        db.execute("DELETE FROM signals WHERE room = ?", (room_id,))
    return {"ok": True}
