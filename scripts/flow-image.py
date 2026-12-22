"""StarBridge's single-request gflow worker. No browser credentials in IPC."""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
PIN = ROOT / "runtime" / "flow-profile.sha256"
PROJECTS = ROOT / "runtime" / "flow-projects.sqlite"
MODELS = ("nano3", "nano21", "nano2-lite")
RATIOS = ("1:1","16:9","9:16","4:3","3:4","3:2","2:3","5:4","4:5","21:9","8:1","4:1","1:8","1:4")


def call(args):
    from gflow_cli.cli import main
    # Click accepts argv in memory. Never put user text in a process command line.
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            main.main(args=args, prog_name="gflow", standalone_mode=False)
        except (Exception, SystemExit) as exc:
            err.write(str(exc))
    try:
        result = json.loads(out.getvalue())
    except ValueError:
        result = {}
    return result, err.getvalue() + out.getvalue()


def category(detail):
    for name, pattern in (
        ("pause", r"PUBLIC_ERROR_UNUSUAL_ACTIVITY|WafRejectionError"),
        ("busy", r"ProfileLocked|profile.*in use|profile lease"),
        ("terms", r"accept-upload-terms|upload terms|consent required"),
        ("quota", r"quota|RESOURCE_EXHAUSTED|rate.limit|\b429\b"),
        ("safety", r"safety|content.policy|unsafe|prohibited"),
        ("auth", r"unauthenticated|login required|auth expired|sign.in|AuthError"),
        ("project", r"new-project button|flow-projects-page|project creation"),
        ("browser", r"executable doesn't exist|browser.*not found|playwright install"),
        ("timeout", r"timeout|timed out"),
    ):
        if re.search(pattern, detail, re.I):
            return name
    return "failed"


def other_cli_busy():
    # Yield between the individual browser leases of external batch jobs.
    # Look at executable names only. Never inspect arguments or stop a holder.
    if os.name != "nt":
        return False
    tool = Path(os.environ["SystemRoot"]) / "System32" / "tasklist.exe"
    result = subprocess.run([tool, "/FI", "IMAGENAME eq gflow.exe", "/FO", "CSV", "/NH"],
                            capture_output=True, timeout=8, creationflags=subprocess.CREATE_NO_WINDOW)
    return result.returncode != 0 or b'"gflow.exe"' in result.stdout.lower()


def wait_for_other_cli():
    deadline = time.monotonic() + 120
    while other_cli_busy():
        if time.monotonic() >= deadline:
            return False
        time.sleep(3)
    return True


def identity(row):
    value = json.dumps([row["name"], row["google_account"]]).encode()
    return hashlib.sha256(value).hexdigest()


def account(bind):
    rows, _ = call(["auth", "list", "--json"])
    if not isinstance(rows, list):
        return
    identities = {}
    for row in rows:
        if row.get("cookies_present") and row.get("google_account") and row.get("name"):
            identities[identity(row)] = row
    if bind:
        if len(identities) != 1:
            return
        with PIN.open("x", encoding="ascii") as f:
            f.write(next(iter(identities)))
    return identities.get(PIN.read_text(encoding="ascii").strip()) if PIN.is_file() else None


def client_project(profile, client_key):
    """Only this server's own create receipts can populate a client's binding."""
    if not isinstance(client_key, str) or not re.fullmatch("[a-f0-9]{64}", client_key):
        return None, "binding"
    key = hashlib.sha256((identity(profile) + ":" + client_key).encode()).hexdigest()
    try:
        with contextlib.closing(sqlite3.connect(PROJECTS)) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS projects (
                client TEXT PRIMARY KEY, title TEXT UNIQUE NOT NULL, project TEXT UNIQUE)""")
            # Reserve before the remote call. A crash or lost response must not
            # cause the next request to silently create another project.
            with db:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT project FROM projects WHERE client=?", (key,)).fetchone()
                if row is not None:
                    if not re.fullmatch("[a-zA-Z0-9-]{1,128}", row[0] or ""):
                        return None, "binding"
                    return row[0], None
                title = "StarBridge " + os.urandom(8).hex()
                db.execute("INSERT INTO projects(client,title) VALUES (?,?)", (key,title))
            project, detail = call(["project", "create", "--name", title,
                                    "--profile", profile["name"], "--json"])
            if not isinstance(project, dict) or project.get("status") != "ok":
                cause = category(detail)
                if cause in ("busy", "auth", "pause", "browser", "quota"):
                    with db:
                        db.execute("DELETE FROM projects WHERE client=? AND project IS NULL", (key,))
                return None, "binding" if cause == "failed" else cause
            pid = project.get("project_id")
            if (project.get("profile") != profile["name"] or not isinstance(pid,str)
                    or not re.fullmatch("[a-zA-Z0-9-]{1,128}", pid)):
                return None, "binding"
            with db:
                changed = db.execute("UPDATE projects SET project=? WHERE client=? AND title=? AND project IS NULL",
                                     (pid,key,title))
                if changed.rowcount != 1:
                    return None, "binding"
            return pid, None
    except sqlite3.Error:
        return None, "binding"


def deliver(data, output, mode, model, count, refs):
    from PIL import Image
    from gflow_cli.api.image import Model
    if (data.get("command") != "image " + mode or data.get("model") != Model.from_cli(model).value
            or not data.get("project_id") or data.get("ref_count", 0) != len(refs)
            or not 0 < len(data["images"]) == data["count"] <= count):
        return {"error": "receipt"}
    images = []
    for i, item in enumerate(data["images"], 1):
        media = item["media_name"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", media):
            return {"error": "receipt"}
        # gflow adjusts the requested PNG suffix to the actual encoded format.
        # Build the path ourselves and verify both the receipt and decoded bytes.
        suffix = Path(item["local_path"]).suffix
        expected = {".png": "PNG", ".jpg": "JPEG", ".webp": "WEBP"}.get(suffix)
        if not expected:
            return {"error": "receipt"}
        file = output / f"{media}_{i}{suffix}"
        if (file != Path(item["local_path"]) or file.is_symlink() or not file.is_file()
                or file.stat().st_nlink != 1 or not 0 < file.stat().st_size <= 16 * 1024**2):
            return {"error": "receipt"}
        with Image.open(file) as image:
            w, h = image.size
            if image.format != expected or w*h > 40000000:
                return {"error": "receipt"}
            image.load()
        images.append({"width": w, "height": h, "digest": hashlib.sha256(file.read_bytes()).hexdigest()})
        file.rename(output / f"result-{i}")
    return {"images": images}


def run():
    work = Path.cwd()
    os.environ.update(GFLOW_CLI_DB_PATH=str(work / "catalog.db"), GFLOW_CLI_OUTPUT_DIR=str(work),
                      GFLOW_CLI_STORAGE_URI="", GFLOW_CLI_INCIDENT_CAPTURE="0", GFLOW_CLI_HAR_PATH="",
                      GFLOW_CLI_HISTORY_PROMPTS="redacted", GFLOW_CLI_UPDATE_CHECK="0",
                      GFLOW_CLI_WIRE_WRITES="1", GFLOW_CLI_LEASE_WAIT_SECONDS="120")
    bind = sys.argv[1:] == ["--bind"]
    profile = account(bind)
    if not profile:
        return {"error": "auth"}
    if bind or sys.argv[1:] == ["--check"]:
        return {"ready": True}
    from gflow_cli.profile_lease import ProfileLease
    from gflow_cli.api.image import Model, reference_cap_for
    from gflow_cli.errors import ProfileLockedError
    # Wait outside the submission phase. Other gflow jobs have priority.
    if not wait_for_other_cli():
        return {"error": "busy"}
    try:
        with ProfileLease(profile["profile_dir"]):
            pass
    except ProfileLockedError:
        return {"error": "busy"}
    print(json.dumps({"ready": True}), flush=True)
    job = json.loads(sys.stdin.buffer.readline())
    transport = job.get("mode","chrome")
    if transport not in ("chrome","auto"):
        return {"error": "input"}
    model, count, prompt = job["model"], job["count"], job["prompt"]
    refs = [work / f"ref-{i}.{ext}" for i, ext in enumerate(job["refs"])
            if ext in ("png","jpg","webp","gif")]
    if (model not in MODELS or not 1 <= count <= 4 or not 0 < len(prompt) <= 24000
            or len(refs) != len(job["refs"]) or len(refs) > min(8, reference_cap_for(Model.from_cli(model)))):
        return {"error": "input"}
    aspect = job["aspect"]
    if aspect == "auto" and refs:
        from PIL import Image
        with Image.open(refs[0]) as im:
            w, h = im.size
            if im.getexif().get(274) in (5, 6, 7, 8):
                w, h = h, w
        aspect = min(RATIOS, key=lambda a: abs(float(a.split(":")[0])/float(a.split(":")[1])-w/h))
    if aspect not in RATIOS:
        return {"error": "input"}
    mode = "i2i" if refs else "t2i"
    output = work / "output"
    output.mkdir()
    project_id, error = client_project(profile, job.get("clientKey"))
    if error:
        return {"error": error}
    # Project provisioning is separate from generation. Set the image transport
    # only in this single-job process, before gflow resolves its image client.
    if transport == "chrome":
        from gflow_cli.config import reset_settings, get_settings
        os.environ.update(GFLOW_CLI_TRANSPORT="ui_automation", GFLOW_CLI_WIRE_WRITES="0")
        reset_settings()
        if get_settings().transport != "ui_automation":
            return {"error": "browser"}
    if not wait_for_other_cli():
        return {"error": "busy"}
    # Project setup can take a while. Recheck the originating device before
    # allowing any prompt or reference upload to leave the machine.
    print(json.dumps({"prepared": True}), flush=True)
    if sys.stdin.buffer.readline() != b"go\n":
        return {"error": "cancelled"}
    args = ["image", mode, "--provider", "flow", "--model", model, "--aspect", aspect,
            "--count", str(count), "--out", str(output), "--profile", profile["name"],
            "--project", project_id, "--json"]
    for ref in refs:
        args.extend(["--ref", str(ref)])
    # gflow treats @Name as a stored entity. Send literal text only.
    data, detail = call([*args, "--", prompt.replace("@","@@")])
    if not isinstance(data, dict) or data.get("status") != "ok":
        return {"error": category(detail)}
    if data.get("project_id") != project_id:
        return {"error": "receipt"}
    return deliver(data, output, mode, model, count, refs)


if __name__ == "__main__":
    try:
        result = run()
    except Exception as exc:
        result = {"error": category(str(exc))}
    print(json.dumps(result), flush=True)
