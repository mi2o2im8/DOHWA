"""Persistent workrooms, chat, and WebRTC signaling."""

import base64
import binascii
import hashlib
import hmac
import json
import os
import random
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

router = APIRouter(prefix="/rooms", tags=["workrooms"])
CAPACITY = 6
LEASE_SECONDS = 30
FEATURED_SECONDS = 10 * 60
SEOUL_TIME = timezone(timedelta(hours=9))
COVER_PREFIX = "data:image/jpeg;base64,"
MAX_COVER_LENGTH = 360_000


# ⭐ 동일 계정의 여러 탭을 한 명으로 계산하고, 3명 아래로 내려가면 연속 시간을 초기화합니다.
def update_steady_rooms(db, now):
    db.execute("""
        DELETE FROM steady_rooms
        WHERE room NOT IN (
            SELECT room FROM members GROUP BY room HAVING COUNT(DISTINCT user) >= 3
        )
    """)
    db.execute("""
        INSERT OR IGNORE INTO steady_rooms (room, since)
        SELECT m.room, ? FROM members m JOIN rooms r ON r.id = m.room
        WHERE r.number IS NULL AND r.closed = 0
        GROUP BY m.room HAVING COUNT(DISTINCT m.user) >= 3
    """, (now,))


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
            CREATE TABLE IF NOT EXISTS steady_rooms (
                room TEXT PRIMARY KEY REFERENCES rooms(id), since REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS room_limits (
                room TEXT PRIMARY KEY REFERENCES rooms(id), capacity INTEGER NOT NULL
                    CHECK (capacity BETWEEN 1 AND 6)
            );
            CREATE TABLE IF NOT EXISTS room_covers (
                room TEXT PRIMARY KEY REFERENCES rooms(id), image TEXT NOT NULL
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
        update_steady_rooms(connection, now)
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


class RoomLimit(BaseModel):
    capacity: int = Field(default=CAPACITY, ge=1, le=CAPACITY)


class RoomCreate(RoomLimit):
    name: str = Field(min_length=1, max_length=80)
    category: Literal["free", "drawing", "feedback"]
    visibility: Literal["public", "private"]
    password: str = Field(default="", max_length=128)
    peer: UUID | None = None
    cover: str | None = Field(default=None, max_length=MAX_COVER_LENGTH)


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
    now = datetime.now(SEOUL_TIME)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    with transaction() as db:
        rows = db.execute("""
            SELECT r.id, r.name, r.category, COUNT(m.peer) AS memberCount,
                   c.image AS coverUrl, l.capacity, s.since, r.created
            FROM rooms r
            LEFT JOIN members m ON m.room = r.id
            LEFT JOIN room_covers c ON c.room = r.id
            LEFT JOIN room_limits l ON l.room = r.id
            LEFT JOIN steady_rooms s ON s.room = r.id
            WHERE r.closed = 0 AND r.number IS NULL
            GROUP BY r.id ORDER BY r.created DESC, r.id
        """).fetchall()
    eligible = [
        row for row in rows
        if row["since"] is not None and now.timestamp() - max(today, row["since"]) >= FEATURED_SECONDS
    ]
    ranked = eligible or rows
    featured = sorted(ranked, key=lambda row: (
        -row["memberCount"], (row["since"] or float("inf")) if eligible else 0, -row["created"],
    ))[:3]
    featured_ids = {row["id"] for row in featured}
    ordered = featured + [row for row in rows if row["id"] not in featured_ids]
    return [
        room_listing(row) | {"featured": row["id"] in featured_ids}
        for row in ordered
    ]


def room_listing(row):
    return {
        "id": row["id"], "name": row["name"], "category": row["category"],
        "memberCount": row["memberCount"], "description": "", "capacity": row["capacity"] or CAPACITY,
        "coverUrl": row["coverUrl"],
    }


# ⭐ 호스트방 탭은 로그인한 방장이 만든 공개방도 함께 조회합니다.
@router.post("/mine")
def list_my_rooms(user: User, include_public: bool = False):
    with transaction() as db:
        rows = db.execute("""
            SELECT r.id, r.name, r.category, COUNT(m.peer) AS memberCount,
                   c.image AS coverUrl, l.capacity, r.number IS NOT NULL AS isPrivate
            FROM rooms r
            LEFT JOIN members m ON m.room = r.id
            LEFT JOIN room_covers c ON c.room = r.id
            LEFT JOIN room_limits l ON l.room = r.id
            WHERE r.closed = 0 AND r.owner = ?
              AND (? OR r.number IS NOT NULL)
            GROUP BY r.id ORDER BY r.created DESC, r.id
        """, (user.id, include_public)).fetchall()

    if include_public:
        return [
            room_listing(row) | {"isPrivate": bool(row["isPrivate"])}
            for row in rows
        ]

    return [room_listing(row) for row in rows]


def validate_cover(cover):
    if not cover.startswith(COVER_PREFIX):
        raise HTTPException(422, "대표 이미지를 확인해 주세요.")
    try:
        image = base64.b64decode(cover[len(COVER_PREFIX):], validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(422, "대표 이미지를 확인해 주세요.") from None
    if not image.startswith(b"\xff\xd8\xff") or not image.endswith(b"\xff\xd9"):
        raise HTTPException(422, "대표 이미지를 확인해 주세요.")


class CoverUpdate(BaseModel):
    cover: str = Field(max_length=MAX_COVER_LENGTH)


@router.post("/{room_id}/cover")
def update_room_cover(room_id: str, peer: UUID, data: CoverUpdate, user: User):
    # ⭐ 방장과 일반 참여자 모두 동일한 입장 권한으로 이미지를 변경할 수 있습니다.
    with transaction() as db:
        get_room(db, room_id)
        require_member(db, room_id, peer, user)
        validate_cover(data.cover)
        db.execute("""
            INSERT INTO room_covers (room, image) VALUES (?, ?)
            ON CONFLICT (room) DO UPDATE SET image = excluded.image
        """, (room_id, data.cover))
    return {"ok": True}


def room_capacity(db, room_id):
    row = db.execute("SELECT capacity FROM room_limits WHERE room = ?", (room_id,)).fetchone()
    return row["capacity"] if row else CAPACITY


@router.post("/{room_id}/capacity")
def change_room_capacity(room_id: str, peer: UUID, data: RoomLimit, user: User):
    # ⭐ 정원 확인과 변경을 같은 트랜잭션에서 처리합니다.
    with transaction() as db:
        room = get_room(db, room_id)
        require_member(db, room_id, peer, user)
        if room["owner"] != user.id:
            raise HTTPException(403, "방장만 입장 정원을 바꿀 수 있어요.")
        count = db.execute("SELECT COUNT(*) FROM members WHERE room = ?", (room_id,)).fetchone()[0]
        if data.capacity < count:
            raise HTTPException(409, "현재 참여 인원보다 정원을 낮출 수 없어요.")
        db.execute("""
            INSERT INTO room_limits (room, capacity) VALUES (?, ?)
            ON CONFLICT (room) DO UPDATE SET capacity = excluded.capacity
        """, (room_id, data.capacity))
    return {"capacity": data.capacity}


@router.post("")
def create_room(data: RoomCreate, user: User):
    name = data.name.strip()
    if not name or (data.visibility == "private" and not data.password.strip()):
        raise HTTPException(422, "방 이름과 비공개 비밀번호를 확인해 주세요.")
    if data.cover:
        validate_cover(data.cover)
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
        db.execute("INSERT INTO room_limits VALUES (?, ?)", (room_id, data.capacity))
        if data.cover:
            db.execute("INSERT INTO room_covers VALUES (?, ?)", (room_id, data.cover))
        # ⭐ 방 생성과 방장 입장을 동일한 트랜잭션에서 처리합니다.
        if data.peer is not None:
            db.execute(
                "INSERT INTO members (room, peer, user, name, expires) VALUES (?, ?, ?, ?, ?)",
                (room_id, str(data.peer), user.id, user.name, time.time() + LEASE_SECONDS),
            )
    return {
        "id": room_id, "name": name, "visibility": data.visibility,
        "roomNumber": number, "capacity": data.capacity, "owner": True, "peer": str(data.peer) if data.peer else None,
    }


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
        capacity = room_capacity(db, room_id)
        if not existing and count >= capacity:
            raise HTTPException(409, "작업방의 정원이 찼어요.")
        db.execute("""
            INSERT INTO members (room, peer, user, name, expires) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (room, peer) DO UPDATE SET expires = excluded.expires
        """, (room_id, peer, user.id, user.name, time.time() + LEASE_SECONDS))
        update_steady_rooms(db, time.time())
        return {
            "id": room_id, "name": room["name"], "owner": room["owner"] == user.id,
            "peer": peer, "roomNumber": room["number"], "capacity": capacity,
        }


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
            "capacity": room_capacity(db, room_id),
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
        update_steady_rooms(db, time.time())
    return {"ok": True}


@router.post("/{room_id}/close")
def close_room(room_id: str, user: User):
    with transaction() as db:
        room = get_room(db, room_id)
        if room["owner"] != user.id:
            raise HTTPException(403, "방장만 작업방을 종료할 수 있어요.")
        db.execute("UPDATE rooms SET closed = 1 WHERE id = ?", (room_id,))
        db.execute("DELETE FROM steady_rooms WHERE room = ?", (room_id,))
        db.execute("DELETE FROM room_covers WHERE room = ?", (room_id,))
        db.execute("DELETE FROM messages WHERE room = ?", (room_id,))
        db.execute("DELETE FROM members WHERE room = ?", (room_id,))
        db.execute("DELETE FROM signals WHERE room = ?", (room_id,))
    return {"ok": True}
