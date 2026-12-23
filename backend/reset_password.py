"""Prints a password reset link, for servers without email:

    docker compose exec backend python reset_password.py someone@example.com
"""
import sys

from sqlmodel import Session

from auth import RESET_TOKEN_MINUTES, TEMPORARY_KEY, create_reset_token
from email_utils import reset_url
from models import engine


def main(args: list[str]) -> str:
    from main import _find_user
    if len(args) != 1:
        sys.exit("Usage: python reset_password.py someone@example.com")
    if TEMPORARY_KEY:
        sys.exit("Set SECRET_KEY in .env and restart first. Without it, the server wouldn't recognise the link.")
    with Session(engine) as session:
        user = _find_user(session, args[0])
        if not user:
            sys.exit(f"No account uses {args[0]}")
        return (f"Reset link for {user.email}. It works once, for {RESET_TOKEN_MINUTES} minutes:\n\n"
                f"{reset_url(create_reset_token(user))}\n")


if __name__ == "__main__":
    print(main(sys.argv[1:]))
