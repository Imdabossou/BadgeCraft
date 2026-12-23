import html as html_lib
import os
import aiosmtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

SMTP_HOST = os.getenv("SMTP_HOST", "")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "")
SMTP_PASS = os.getenv("SMTP_PASS", "")
FROM_EMAIL = os.getenv("FROM_EMAIL", "noreply@badgecraft.example.com")
BASE_URL = os.getenv("BASE_URL", "https://badgecraft.example.com").rstrip("/")


def _page(title: str, intro: str, button: str, url: str, footer: str) -> str:
    """The HTML for an email with one button. Escape anything a user typed first."""
    return f"""
    <!DOCTYPE html>
    <html>
    <body style="font-family:sans-serif;max-width:520px;margin:40px auto;color:#1a1a1a">
      <div style="background:#f05537;padding:24px 32px;border-radius:12px 12px 0 0">
        <h1 style="color:white;margin:0;font-size:22px">BadgeCraft</h1>
      </div>
      <div style="border:1px solid #eee;border-top:none;padding:32px;border-radius:0 0 12px 12px">
        <h2 style="margin-top:0">{title}</h2>
        {intro}
        <a href="{url}"
           style="display:inline-block;background:#f05537;color:white;padding:12px 28px;
                  border-radius:8px;text-decoration:none;font-weight:600;margin:16px 0">
          {button}
        </a>
        <p style="color:#666;font-size:13px">Or copy this link: <br><code style="background:#f5f5f5;padding:4px 8px;border-radius:4px;word-break:break-all">{url}</code></p>
        <p style="color:#999;font-size:12px;margin-top:32px">{footer}</p>
      </div>
    </body>
    </html>
    """


async def _send(to_email: str, subject: str, html: str) -> bool:
    """Returns whether the email went out."""
    if not SMTP_HOST:
        return False
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = FROM_EMAIL
    msg["To"] = to_email
    msg.attach(MIMEText(html, "html"))

    tls = {"use_tls": True} if SMTP_PORT == 465 else {"start_tls": True}
    try:
        await aiosmtplib.send(
            msg,
            hostname=SMTP_HOST,
            port=SMTP_PORT,
            username=SMTP_USER or None,
            password=SMTP_PASS or None,
            timeout=20,
            **tls,
        )
    except (aiosmtplib.SMTPException, OSError, ValueError) as e:
        print(f"[email] Could not send: {type(e).__name__}: {e}", flush=True)
        return False
    return True


async def send_invite_email(to_email: str, org_name: str, inviter_name: str, invite_code: str) -> bool:
    """Returns whether the email went out. The invite link works either way."""
    # Names are chosen by users, so they can't be trusted as HTML or header text
    subject = f"Invitation to join {' '.join(org_name.split())} on BadgeCraft"
    org_name, inviter_name = html_lib.escape(org_name), html_lib.escape(inviter_name)
    return await _send(to_email, subject, _page(
        "You've been invited!",
        f"<p><strong>{inviter_name}</strong> has invited you to join <strong>{org_name}</strong> on BadgeCraft.</p>"
        "<p>Click the button below to accept your invitation and get started:</p>",
        "Accept Invitation", f"{BASE_URL}/?invite={invite_code}",
        "This invitation expires in 7 days. If you didn't expect this email, you can ignore it."))


def reset_url(token: str) -> str:
    # In the fragment, which browsers never send to a server, so it stays out of access logs
    return f"{BASE_URL}/#reset={token}"


async def send_reset_email(to_email: str, token: str) -> bool:
    return await _send(to_email, "Reset your BadgeCraft password", _page(
        "Reset your password",
        "<p>Someone asked to reset the password for your BadgeCraft account. "
        "Click the button below to choose a new one:</p>",
        "Choose a new password", reset_url(token),
        "This link works once and expires in an hour. If you didn't ask for it, you can ignore this email: "
        "your password hasn't changed."))
