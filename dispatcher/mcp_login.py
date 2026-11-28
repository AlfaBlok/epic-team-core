#!/usr/bin/env python3
"""Headless OAuth login of the console against the local T3 Code server.

Mints a one-time pairing code with `t3 auth pairing create`, uses it as the
"pairing-code" approval decision of T3's MCP OAuth flow, and stores the issued
30-day MCP client token in the token file (mode 600). Never prints it.
Re-run to renew (install.sh's epicteam-t3-token timer does, weekly).

Usage: mcp_login.py [access] [token-file]   (access default full-access; token-file default $T3_TOKEN_FILE, else ~/.config/epicteam/t3token)
"""
import base64, hashlib, json, os, secrets, subprocess, sys, urllib.parse, urllib.request


def t3_origin():
    """Local T3 server origin. T3 may pick a random port on restart (2026-10-19: 37397, not 3773) and writes
    the real one to ~/.t3/userdata/server-runtime.json (`origin`). Order: T3_BASE_URL / T3_MCP_URL -> that file -> :3773."""
    if os.environ.get("T3_BASE_URL"):
        return os.environ["T3_BASE_URL"].rstrip("/")
    if os.environ.get("T3_MCP_URL"):
        return os.environ["T3_MCP_URL"].rstrip("/").rsplit("/mcp", 1)[0]
    try:
        f = os.environ.get("T3_RUNTIME_FILE") or os.path.expanduser("~/.t3/userdata/server-runtime.json")
        o = json.load(open(f)).get("origin")
        if isinstance(o, str) and o.startswith(("http://", "https://")):
            return o.rstrip("/")
    except (OSError, ValueError, AttributeError):
        pass
    return "http://127.0.0.1:3773"


BASE = t3_origin()
RES = BASE + "/mcp"
REDIR = "http://127.0.0.1:9/cb"
ACCESS = sys.argv[1] if len(sys.argv) > 1 else "full-access"


def req(path, body, form=False):
    data = urllib.parse.urlencode(body).encode() if form else json.dumps(body).encode()
    ct = "application/x-www-form-urlencoded" if form else "application/json"
    r = urllib.request.Request(BASE + path, data, {"Content-Type": ct})
    try:
        return json.load(urllib.request.urlopen(r, timeout=30))
    except urllib.error.HTTPError as e:
        sys.exit("HTTP %s on %s: %s" % (e.code, path, e.read().decode()[:300]))


reg = req("/oauth/mcp/register", {"client_name": "epicteam console",
                                  "redirect_uris": [REDIR], "token_endpoint_auth_method": "none"})
cid = reg["client_id"]
verifier = secrets.token_urlsafe(48)
challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
out = subprocess.check_output([os.environ.get("T3_BIN", "t3"), "auth", "pairing", "create", "--ttl", "5m", "--label", "epicteam-mcp-login", "--json"])
j = json.loads(out)
code_in = j.get("credential") or j.get("token") or j.get("code") or j.get("secret")
if not code_in:
    sys.exit("pairing output keys: %s" % list(j))
auth = {"response_type": "code", "client_id": cid, "redirect_uri": REDIR, "code_challenge": challenge,
        "code_challenge_method": "S256", "state": "x", "resource": RES}
dec = req("/oauth/mcp/decision", {"authorization": auth,
                                  "decision": {"_tag": "pairing-code", "access": ACCESS, "code": code_in}})
code = urllib.parse.parse_qs(urllib.parse.urlparse(dec["redirectTo"]).query)["code"][0]
tok = req("/oauth/mcp/token", {"grant_type": "authorization_code", "code": code, "redirect_uri": REDIR,
                               "client_id": cid, "code_verifier": verifier, "resource": RES}, form=True)
p = os.path.expanduser(sys.argv[2] if len(sys.argv) > 2 else os.environ.get("T3_TOKEN_FILE") or "~/.config/epicteam/t3token")
os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, tok["access_token"].encode())
os.close(fd)
print("ok: token stored, expires_in=%s scope=%s" % (tok["expires_in"], tok["scope"]))
