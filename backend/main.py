from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, EmailStr, HttpUrl, model_validator
import httpx
import os
from typing import List, Union
import asyncio
from dotenv import load_dotenv
from io import BytesIO
import openpyxl
import html
import re
from datetime import date

# Load environment variables from .env file
load_dotenv()

app = FastAPI(title="Email Sender API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class Recipient(BaseModel):
    email: EmailStr
    name: str = ""

class EmailContent(BaseModel):
    subject: str
    body: str = ""
    button_text: str = ""
    button_url: Union[HttpUrl, None] = None
    # When set, this complete HTML document is sent as-is (only {{isim}} is filled in).
    html_template: str = ""

    @model_validator(mode="after")
    def validate_button(self):
        if bool(self.button_text.strip()) != bool(self.button_url):
            raise ValueError("Buton metni ve bağlantısı birlikte girilmelidir.")
        return self

class PreviewRequest(EmailContent):
    name: str = ""

class EmailRequest(EmailContent):
    recipients: List[Union[EmailStr, Recipient]]

class EmailResult(BaseModel):
    email: str
    success: bool
    message: str

class EmailResponse(BaseModel):
    total: int
    successful: int
    failed: int
    results: List[EmailResult]

# --- Premium e-posta şablonu -------------------------------------------------
NAVY, GOLD, INK, MUTED = "#13253b", "#bf9659", "#2c3847", "#76808d"
IVORY, PAPER, HAIRLINE = "#f3efe7", "#fbf9f5", "#ebe4d7"
SERIF = "Georgia,'Times New Roman',Times,serif"
SANS = "'Helvetica Neue',Helvetica,Arial,sans-serif"
CONTACT_EMAIL = "aywaretechnologies@gmail.com"

_URL = re.compile(r"(https?://[^\s<]+)")
_BOLD = re.compile(r"\*\*(.+?)\*\*")
_BULLET = re.compile(r"^[-•*–]\s+(.+)$")
_NUMBERED = re.compile(r"^(\d{1,2})[.)]\s+(.+)$")
_HEADING = re.compile(r"^#{1,3}\s+(.+)$")
_CLOSING = re.compile(
    r"^(saygılarımla|saygılarımızla|saygılar|iyi çalışmalar|sevgilerimle|teşekkürler|"
    r"teşekkür ederiz|teşekkür ederim|en iyi dileklerimle|best regards|kind regards|regards|sincerely)[\s,.!]*$"
)

def _tr_lower(text: str) -> str:
    return text.replace("İ", "i").replace("I", "ı").lower()

def _plain(text: str) -> str:
    """Strip the light markup users can type (**bold**, # heading)."""
    lines = [_HEADING.sub(r"\1", line.strip()) for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    return _BOLD.sub(r"\1", "\n".join(lines))

def _inline(text: str) -> str:
    out = _BOLD.sub(rf'<strong style="font-weight:bold;color:{NAVY};">\1</strong>', html.escape(text))
    def link(match: re.Match) -> str:
        url, trail = match.group(1), ""
        while url and url[-1] in ".,;:!?)":
            url, trail = url[:-1], url[-1] + trail
        return f'<a href="{url}" style="color:{NAVY};text-decoration:underline;">{url}</a>{trail}'
    return _URL.sub(link, out)

def _row(content: str, style: str) -> str:
    return f'<tr><td class="txt" style="{style}">{content}</td></tr>'

def _render_body(text: str) -> tuple[str, str, str]:
    """Turn plain text into styled rows. Returns (rows_html, signature_html, preheader)."""
    lines = [line.rstrip() for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()

    # Signature: everything from a closing line ("Saygılarımızla,") near the end.
    sig_at = next((i for i in range(len(lines) - 1, -1, -1) if _CLOSING.match(_tr_lower(lines[i].strip()))), None)
    if sig_at is not None and len(lines) - sig_at > 8:
        sig_at = None
    main, signature = (lines[:sig_at], lines[sig_at:]) if sig_at is not None else (lines, [])

    rows, preheader = [], ""
    body_style = f"padding:0 0 22px;font-family:{SANS};font-size:16px;line-height:1.8;color:{INK};"
    if main and main[0].strip().endswith(",") and len(main[0].strip()) <= 90:
        rows.append(_row(_inline(main.pop(0).strip()),
                         f"padding:0 0 22px;font-family:{SERIF};font-size:19px;line-height:1.5;color:{NAVY};"))

    paragraph: list[str] = []
    items: list[tuple[str, str]] = []
    list_kind = ""

    def flush_paragraph():
        nonlocal preheader
        if paragraph:
            if not preheader:
                preheader = _plain(" ".join(paragraph))
            rows.append(_row("<br>".join(_inline(p) for p in paragraph), body_style))
            paragraph.clear()

    def flush_list():
        nonlocal list_kind
        if not items:
            return
        inner = ""
        for marker, item in items:
            mark = (f'<span style="font-family:{SERIF};font-size:15px;color:{GOLD};">{marker}</span>' if list_kind == "ol"
                    else f'<span style="font-size:10px;line-height:1;color:{GOLD};">&#9670;</span>')
            pad_top = "3px" if list_kind == "ol" else "7px"
            inner += (f'<tr><td width="30" valign="top" style="width:30px;padding:{pad_top} 0 0;">{mark}</td>'
                      f'<td valign="top" style="padding:0 0 12px;font-family:{SANS};font-size:16px;line-height:1.7;color:{INK};">{_inline(item)}</td></tr>')
        rows.append(f'<tr><td style="padding:2px 0 14px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">{inner}</table></td></tr>')
        items.clear()
        list_kind = ""

    for line in main:
        stripped = line.strip()
        heading, bullet, numbered = _HEADING.match(stripped), _BULLET.match(stripped), _NUMBERED.match(stripped)
        if not stripped:
            flush_paragraph(); flush_list()
        elif heading:
            flush_paragraph(); flush_list()
            rows.append(_row(_inline(heading.group(1)),
                             f"padding:10px 0 14px;font-family:{SERIF};font-size:21px;line-height:1.35;color:{NAVY};"))
        elif bullet or numbered:
            flush_paragraph()
            kind = "ul" if bullet else "ol"
            if list_kind and list_kind != kind:
                flush_list()
            list_kind = kind
            items.append(("", bullet.group(1)) if bullet else (numbered.group(1).zfill(2), numbered.group(2)) if numbered else ("", ""))
        else:
            flush_list()
            paragraph.append(stripped)
    flush_paragraph(); flush_list()

    signature_html = ""
    if signature:
        closing, rest = signature[0].strip(), [s.strip() for s in signature[1:] if s.strip()]
        sig = (f'<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
               f'<td style="width:44px;height:1px;line-height:1px;font-size:0;background-color:{GOLD};">&nbsp;</td></tr></table>'
               f'<div style="padding-top:22px;font-family:{SANS};font-size:16px;line-height:1.7;color:{INK};">{_inline(closing)}</div>')
        if rest:
            sig += f'<div style="padding-top:10px;font-family:{SERIF};font-size:19px;line-height:1.4;color:{NAVY};">{_inline(rest[0])}</div>'
        if len(rest) > 1:
            sig += f'<div style="padding-top:4px;font-family:{SANS};font-size:14px;line-height:1.65;color:{MUTED};">{"<br>".join(_inline(s) for s in rest[1:])}</div>'
        signature_html = f'<tr><td style="padding:14px 0 0;">{sig}</td></tr>'

    return "\n".join(rows), signature_html, preheader[:140]

def fill_html_template(template: str, name: str) -> str:
    """Insert the recipient name into a user-supplied HTML template (escaped, since it lands inside HTML)."""
    return template.replace("{{isim}}", html.escape(name))

def html_to_text(document: str) -> str:
    """Plain-text alternative for clients that do not show HTML."""
    text = re.sub(r"(?is)<(head|style|script)\b.*?</\1>", "", document)
    text = re.sub(r'(?is)<a\b[^>]*href="(https?://[^"]+)"[^>]*>(.*?)</a>',
                  lambda m: m.group(2) if m.group(1) in m.group(2) else f"{m.group(2)} ({m.group(1)})", text)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</td>", " ", text)
    text = re.sub(r"(?i)</(p|h[1-6]|tr|div|li|table)>", "\n\n", text)
    text = html.unescape(re.sub(r"<[^>]+>", "", text))
    lines = [re.sub(r"[ \t ]+", " ", line).strip() for line in text.split("\n")]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()

def format_email_body(text_body: str, button_text: str = "", button_url: str = "", subject: str = "") -> str:
    """Render user text inside a premium, email-client-friendly (table + inline CSS) template."""
    rows, signature, preheader = _render_body(text_body)
    button = ""
    if button_text and button_url:
        button = f'''<tr><td style="padding:12px 0 30px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td bgcolor="{NAVY}" style="background-color:{NAVY};border-radius:3px;border-bottom:2px solid {GOLD};">
              <a href="{html.escape(button_url, quote=True)}" style="display:inline-block;padding:17px 34px 15px;font-family:{SANS};font-size:15px;font-weight:bold;letter-spacing:0.4px;color:#ffffff;text-decoration:none;">{html.escape(button_text)}&nbsp;&nbsp;<span style="color:{GOLD};">&#8594;</span></a>
            </td>
          </tr></table>
        </td></tr>'''
    hero = ""
    if subject.strip():
        hero = f'''<tr><td class="px" style="padding:54px 52px 0;background-color:#ffffff;">
          <h1 class="hero" style="margin:0;font-family:{SERIF};font-size:31px;line-height:1.25;font-weight:normal;color:{NAVY};">{html.escape(subject.strip())}</h1>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;"><tr>
            <td style="width:52px;height:2px;line-height:2px;font-size:0;background-color:{GOLD};">&nbsp;</td>
          </tr></table>
        </td></tr>'''
    top_pad = "38px" if hero else "54px"
    return f'''<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">
<title>{html.escape(subject)}</title>
<style>
  body {{ margin:0; padding:0; -webkit-text-size-adjust:100%; }}
  @media only screen and (max-width:620px) {{
    .px {{ padding-left:26px !important; padding-right:26px !important; }}
    .hero {{ font-size:25px !important; }}
    .txt {{ font-size:16px !important; }}
  }}
</style></head>
<body style="margin:0;padding:0;background-color:{IVORY};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">{html.escape(preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:{IVORY};">
    <tr><td align="center" style="padding:44px 12px 40px;">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background-color:#ffffff;border:1px solid {HAIRLINE};">
        <tr><td class="px" style="padding:30px 52px 28px;background-color:{NAVY};">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
            <td style="font-family:{SERIF};font-size:21px;letter-spacing:7px;color:#ffffff;">AYWARE</td>
            <td align="right" style="font-family:{SANS};font-size:10px;letter-spacing:3.5px;color:{GOLD};">TECHNOLOGIES</td>
          </tr></table>
        </td></tr>
        <tr><td style="height:3px;line-height:3px;font-size:0;background-color:{GOLD};">&nbsp;</td></tr>
        {hero}
        <tr><td class="px" style="padding:{top_pad} 52px 46px;background-color:#ffffff;overflow-wrap:anywhere;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            {rows}
            {button}
            {signature}
          </table>
        </td></tr>
        <tr><td class="px" align="center" style="padding:30px 52px 32px;background-color:{PAPER};border-top:1px solid {HAIRLINE};">
          <div style="font-family:{SERIF};font-size:12px;letter-spacing:5px;color:{NAVY};">AYWARE TECHNOLOGIES</div>
          <div style="padding-top:10px;font-family:{SANS};font-size:13px;line-height:1.6;">
            <a href="mailto:{CONTACT_EMAIL}" style="color:{GOLD};text-decoration:none;">{CONTACT_EMAIL}</a>
          </div>
          <div style="padding-top:16px;font-family:{SANS};font-size:11px;line-height:1.6;color:{MUTED};">
            Bu e-postayı almak istemiyorsanız yanıtlayarak bildirmeniz yeterlidir; adresiniz listemizden çıkarılır.
          </div>
        </td></tr>
      </table>
      <div style="padding-top:20px;font-family:{SANS};font-size:11px;letter-spacing:1px;color:#a39f97;">&copy; {date.today().year} Ayware Technologies</div>
    </td></tr>
  </table>
</body></html>'''

async def send_single_email(recipient: str, subject: str, body: str, api_key: str, button_text: str = "", button_url: str = "", html_document: str = "") -> EmailResult:
    url = "https://api.resend.com/emails"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json"
    }
    
    if html_document:
        formatted_body, text_body = html_document, html_to_text(html_document)
    else:
        formatted_body = format_email_body(body, button_text, button_url, subject)
        text_body = _plain(body) + (f"\n\n{button_text}: {button_url}" if button_text and button_url else "")

    payload = {
        "from": "Ayware Technologies <iletisim@yigittilaver.com>",
        "reply_to": "aywaretechnologies@gmail.com",
        "to": recipient,
        "subject": subject,
        "html": formatted_body,
        "text": text_body
    }

    try:
        async with httpx.AsyncClient() as client:
            response = await client.post(url, json=payload, headers=headers, timeout=10.0)

            if response.status_code == 200:
                return EmailResult(
                    email=recipient,
                    success=True,
                    message="Email sent successfully"
                )
            else:
                error_detail = response.json().get("message", response.text)
                return EmailResult(
                    email=recipient,
                    success=False,
                    message=f"Failed: {error_detail}"
                )
    except Exception as e:
        return EmailResult(
            email=recipient,
            success=False,
            message=f"Error: {str(e)}"
        )

@app.post("/send-emails", response_model=EmailResponse)
async def send_emails(request: EmailRequest):
    api_key = os.getenv("RESEND_API_KEY")

    if not api_key:
        raise HTTPException(status_code=500, detail="RESEND_API_KEY not configured")

    if not request.recipients:
        raise HTTPException(status_code=400, detail="No recipients provided")

    template = request.html_template.strip()
    if not template and not request.body.strip():
        raise HTTPException(status_code=400, detail="Mesaj veya HTML şablon gerekli")

    personalized = any("{{isim}}" in part for part in (request.subject, request.body, template))
    if personalized and any(not isinstance(r, Recipient) or not r.name.strip() for r in request.recipients):
        raise HTTPException(status_code=400, detail="{{isim}} kullanmak için her alıcının adı gerekli")

    # Send emails sequentially to respect rate limits (2 requests/second)
    results = []
    for index, recipient in enumerate(request.recipients):
        email = recipient.email if isinstance(recipient, Recipient) else recipient
        name = recipient.name.strip() if isinstance(recipient, Recipient) else ""
        result = await send_single_email(
            email, request.subject.replace("{{isim}}", name), request.body.replace("{{isim}}", name), api_key,
            request.button_text.strip(), str(request.button_url) if request.button_url else "",
            fill_html_template(template, name) if template else "",
        )
        results.append(result)
        # Wait 0.5 seconds between requests to stay under rate limit
        if index < len(request.recipients) - 1:
            await asyncio.sleep(0.5)

    successful = sum(1 for r in results if r.success)
    failed = len(results) - successful

    return EmailResponse(
        total=len(results),
        successful=successful,
        failed=failed,
        results=results
    )

@app.post("/preview-email")
async def preview_email(content: PreviewRequest):
    if content.html_template.strip():
        return {"html": fill_html_template(content.html_template, content.name or "[isim]")}
    return {"html": format_email_body(content.body, content.button_text.strip(), str(content.button_url) if content.button_url else "", content.subject)}

@app.post("/upload-excel")
async def upload_excel(file: UploadFile = File(...)):
    """
    Upload Excel file and extract email addresses from the first column.
    Returns a list of email addresses.
    """
    if not file.filename or not file.filename.lower().endswith('.xlsx'):
        raise HTTPException(status_code=400, detail="Lütfen .xlsx biçiminde bir Excel dosyası yükleyin")
    
    try:
        # Read file content
        contents = await file.read()
        workbook = openpyxl.load_workbook(BytesIO(contents))
        
        # Get the first sheet
        sheet = workbook.active
        if sheet is None:
            raise HTTPException(status_code=400, detail="Excel dosyasında çalışma sayfası yok")
        
        # Extract emails from first column, skipping empty cells
        emails = []
        for row in sheet.iter_rows(values_only=True):
            if row[0] and isinstance(row[0], str) and '@' in row[0]:
                email = str(row[0]).strip()
                # Basic email validation
                if email and '@' in email:
                    emails.append(email)
        
        rows = [[str(value).strip() if value is not None else "" for value in row]
                for row in sheet.iter_rows(values_only=True)]
        return {"emails": emails, "count": len(emails), "rows": rows}
    
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error reading Excel file: {str(e)}")

@app.get("/health")
async def health_check():
    return {"status": "healthy"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
