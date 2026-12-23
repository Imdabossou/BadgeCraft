import os
import secrets
import sys
from datetime import datetime, timedelta
from typing import Optional
from urllib.parse import urlencode

import httpx
from fastapi import Depends, HTTPException, Query
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
import jwt
import bcrypt
from sqlmodel import Session, select

from models import User, OrgMember, get_session

SECRET_KEY = os.getenv("SECRET_KEY", "").strip()
TEMPORARY_KEY = not SECRET_KEY or SECRET_KEY.startswith("CHANGE_ME")
if TEMPORARY_KEY:
    # Compose passes an empty value when .env doesn't set one. A throwaway key keeps
    # the app usable and safe, at the cost of signing everyone out on each restart.
    print("WARNING: SECRET_KEY is not set in .env. Using a temporary key: "
          "everyone will be signed out whenever the server restarts.", file=sys.stderr, flush=True)
    SECRET_KEY = secrets.token_hex(32)
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "10080"))  # 7 days

GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "")
GOOGLE_CLIENT_SECRET = os.getenv("GOOGLE_CLIENT_SECRET", "")
GOOGLE_REDIRECT_URI = os.getenv("GOOGLE_REDIRECT_URI", "https://badgecraft.example.com/api/auth/google/callback")

bearer_scheme = HTTPBearer(auto_error=False)


# ── Passwords ─────────────────────────────────────────────────────────────────

def hash_password(password: str) -> str:
    pwd_bytes = password.encode('utf-8')[:72]
    salt = bcrypt.gensalt()
    return bcrypt.hashpw(pwd_bytes, salt).decode('utf-8')


def verify_password(plain: str, hashed: str) -> bool:
    try:
        pwd_bytes = plain.encode('utf-8')[:72]
        hashed_bytes = hashed.encode('utf-8')
        return bcrypt.checkpw(pwd_bytes, hashed_bytes)
    except Exception:
        return False


# ── JWT ───────────────────────────────────────────────────────────────────────

RESET_TOKEN_MINUTES = 60


def _encode(payload: dict, minutes: int) -> str:
    return jwt.encode({**payload, "exp": datetime.utcnow() + timedelta(minutes=minutes)}, SECRET_KEY, algorithm=ALGORITHM)


def create_access_token(user: User) -> str:
    return _encode({"sub": str(user.id), "v": user.token_version}, ACCESS_TOKEN_EXPIRE_MINUTES)


def create_reset_token(user: User) -> str:
    """For a password reset link. Using it raises token_version, so it only works once."""
    return _encode({"sub": str(user.id), "v": user.token_version, "use": "reset"}, RESET_TOKEN_MINUTES)


def user_from_token(session: Session, token: str, use: Optional[str] = None) -> Optional[User]:
    """The account a token belongs to, or None if it's invalid, expired, from before the
    last password change, or meant for something else."""
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user = session.get(User, int(payload["sub"]))
    except (jwt.PyJWTError, KeyError, ValueError):
        return None
    if not user or payload.get("use") != use or payload.get("v", 0) != user.token_version:
        return None
    return user


# ── Current user dependency ───────────────────────────────────────────────────

def get_current_user(
    token: Optional[str] = Query(None),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    session: Session = Depends(get_session),
) -> User:
    token_str = credentials.credentials if credentials else token
    if not token_str:
        raise HTTPException(status_code=401, detail="Not authenticated")
    user = user_from_token(session, token_str)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    return user


# ── Org membership check ──────────────────────────────────────────────────────

def require_org_role(min_role: str = "member"):
    """Returns a dependency that checks the user is a member of the org with at least min_role."""
    ROLE_RANK = {"member": 0, "admin": 1, "owner": 2}

    def _check(
        org_id: int,
        current_user: User = Depends(get_current_user),
        session: Session = Depends(get_session),
    ) -> OrgMember:
        membership = session.exec(
            select(OrgMember).where(
                OrgMember.org_id == org_id,
                OrgMember.user_id == current_user.id,
            )
        ).first()
        if not membership:
            raise HTTPException(status_code=403, detail="Not a member of this organisation")
        if ROLE_RANK.get(membership.role, -1) < ROLE_RANK.get(min_role, 0):
            raise HTTPException(status_code=403, detail=f"Requires {min_role} role or higher")
        return membership

    return _check


# ── Google OAuth ──────────────────────────────────────────────────────────────

def google_auth_url(state: str) -> str:
    params = {
        "client_id": GOOGLE_CLIENT_ID,
        "redirect_uri": GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "access_type": "offline",
    }
    return f"https://accounts.google.com/o/oauth2/v2/auth?{urlencode(params)}"


async def google_exchange_code(code: str) -> dict:
    async with httpx.AsyncClient() as client:
        token_res = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": GOOGLE_CLIENT_ID,
                "client_secret": GOOGLE_CLIENT_SECRET,
                "redirect_uri": GOOGLE_REDIRECT_URI,
                "grant_type": "authorization_code",
            },
        )
        token_res.raise_for_status()
        tokens = token_res.json()

        user_res = await client.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        user_res.raise_for_status()
        return user_res.json()
