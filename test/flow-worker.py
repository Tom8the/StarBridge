"""Offline tests using the installed gflow serializer, no account or network."""
import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image
from gflow_cli.json_output import image_result
from gflow_cli.api.image import Model
from gflow_cli.config import Settings
from gflow_cli.paths import adjust_key_extension

module = runpy.run_path(str(Path(__file__).resolve().parents[1]/"scripts"/"flow-image.py"))
worker = module["run"]
base = Path.cwd()
worker.__globals__["PROJECTS"] = base / "flow-projects.sqlite"
prompt = "--project elsewhere @stored"


def scenario(case, refs, count=1, *, client="a", create=False, account_id="first", expected="fresh"):
    work = base / case
    work.mkdir()
    os.chdir(work)
    calls = []
    for i in range(refs):
        Image.new("RGB", (16,9), "red").save(f"ref-{i}.png")

    def call(args):
        calls.append(args[:2])
        if args[:2] == ["project", "create"]:
            assert create
            assert args[args.index("--name")+1].startswith("StarBridge ")
            if case=="unknown":
                return {}, "timeout"
            return {"status":"ok", "project_id":expected, "profile":"test"}, ""
        mode = "i2i" if refs else "t2i"
        assert args[:2] == ["image",mode]
        assert args[-2:] == ["--","--project elsewhere @@stored"]
        assert args[args.index("--project")+1] == expected and args.count("--project") == 1
        assert args[args.index("--aspect")+1] == ("16:9" if refs else "1:1")
        assert args.count("--ref") == refs
        assert os.environ["GFLOW_CLI_DB_PATH"] == str(work/"catalog.db")
        settings = Settings()
        if case=="after_cancel":
            assert settings.transport=="direct_http" and settings.wire_writes
        else:
            assert settings.transport=="ui_automation" and not settings.wire_writes
        assert settings.resolved_db_path() == work/"catalog.db" and settings.output_dir == work
        assert settings.storage_uri is None and settings.har_path is None
        assert not settings.incident_capture and settings.history_prompts == "redacted"
        assert settings.lease_wait_seconds == 120
        if case == "pause":
            return {"status":"fail"}, "WafRejectionError PRIVATE"
        paths, items = [], []
        for i in range(count):
            name = f"media-{i}"
            file = work / "output" / f"{name}_{i+1}.png"
            buf = io.BytesIO()
            Image.new("RGB",(32,18),(i*50,0,0)).save(buf,["JPEG","PNG","WEBP","JPEG"][i])
            if case != "wrong_suffix":
                file = adjust_key_extension(file,buf.getvalue())
            file.write_bytes(buf.getvalue())
            items.append(SimpleNamespace(media_name=name, dimensions=(32,18), workflow_id="private",
                         seed=1,prompt=prompt,model_name_type="",aspect_ratio="",fife_url="private",
                         is_signed_url=True,route="direct",visibility="headless",retried=False))
            paths.append(file)
        data = image_result(command="image "+mode,project_id=expected,model=Model.from_cli("nano3").value,
                            images=items,saved_paths=paths,ref_count=refs or None,requested=count)
        if case == "wrong": data["project_id"]="other"
        if case == "file": data["images"][0]["local_path"]=str(base/"other.png")
        if case == "model": data["model"]="wrong"
        return data,""

    job = dict(model="nano3",aspect="auto" if refs else "1:1",count=count,prompt=prompt,refs=["png"]*refs,
               clientKey=client*64,mode="auto" if case=="after_cancel" else "chrome")
    request = json.dumps(job).encode()+b"\n"+(b"" if case=="cancel" else b"go\n")
    busy = iter([True, False, True, False] if case == "i2i" else [False, False])
    with patch.dict(os.environ,GFLOW_CLI_TRANSPORT="direct_http"), \
            patch.dict(worker.__globals__,call=call,other_cli_busy=lambda:next(busy),
                    account=lambda _:dict(name="test",profile_dir="test",google_account=account_id)), \
            patch("time.sleep") as sleep, \
            patch("gflow_cli.profile_lease.ProfileLease",return_value=contextlib.nullcontext()), \
            patch.object(sys,"stdin",io.TextIOWrapper(io.BytesIO(request))), contextlib.redirect_stdout(io.StringIO()):
        result = worker()
        assert sleep.call_count == (2 if case == "i2i" else 0)
    no_image = case in ("cancel","unknown","unresolved","duplicate","invalid")
    assert len(calls)==int(create)+int(not no_image)
    if case in ("t2i","i2i","second","after_cancel","rebound","after_pause"):
        assert len(result["images"])==count
        assert "private" not in json.dumps(result)
        for i in range(count):
            assert (work/"output"/f"result-{i+1}").is_file()
    else:
        assert result=={"error":{"cancel":"cancelled","pause":"pause","unknown":"timeout",
                                 "unresolved":"binding","duplicate":"binding","invalid":"binding"}.get(case,"receipt")}


scenario("t2i",0,4,create=True)
scenario("i2i",2)
scenario("second",0,client="b",create=True,expected="project-b")
scenario("cancel",1,client="c",create=True,expected="project-c")
scenario("after_cancel",1,client="c",expected="project-c")
scenario("rebound",1,account_id="other",create=True,expected="project-other")
scenario("duplicate",0,client="d",create=True)
scenario("unknown",0,client="e",create=True)
scenario("unresolved",0,client="e")
scenario("invalid",0,client="/")
for failure in ["wrong","model","file","wrong_suffix","pause"]:
    scenario(failure,1)
scenario("after_pause",0)
with patch.dict(worker.__globals__,other_cli_busy=lambda:True), \
        patch("time.monotonic",side_effect=[0,120]):
    assert not module["wait_for_other_cli"]()
print("OK")
