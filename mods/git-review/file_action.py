import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

def git(*args):
    return subprocess.check_output(["git", "--literal-pathspecs", "--no-optional-locks", *args])

def require(ok):
    if not ok:
        sys.exit(2)

action, name, *expected = sys.argv[1:]
path = Path(name)
require(not path.is_absolute() and ".." not in path.parts and ".git" not in path.parts)
require(path.resolve() == Path.cwd() / path and (not path.exists() or path.is_file()))
require(git("rev-parse", "--show-prefix") == b"\n")
if action == "edit":
    require(path.is_file())
    sys.exit()

def snapshot():
    head = subprocess.run(["git","rev-parse","--verify","-q","HEAD"], stdout=subprocess.PIPE).stdout.strip()
    if not head:
        require(subprocess.run(["git","symbolic-ref","-q","HEAD"], stdout=subprocess.PIPE).returncode == 0)
    entries = git("ls-files","--stage","-z","--",name).split(b"\0")[:-1]
    require(len(entries) <= 1)
    index = entries[0].split(b"\t",1)[0].split() if entries else []
    if index:
        require(index[2] == b"0" and index[0].startswith(b"100") and entries[0].split(b"\t",1)[1] == os.fsencode(name))
    tree = git("ls-tree","-z",head,"--",name) if head else b""
    require(not tree or tree.startswith(b"100"))
    digest = hashlib.sha256(head + bytes(str(entries),"utf8"))
    if path.exists():
        digest.update(str(path.stat().st_mode).encode())
        with path.open("rb") as src:
            for chunk in iter(lambda: src.read(65536), b""):
                digest.update(chunk)
    return digest.hexdigest(), bool(tree), head, index

token, tracked, head, index = snapshot()
if action == "prepare":
    print(json.dumps(dict(token=token, tracked=tracked)))
    sys.exit()
require(action == "restore" and expected == [token])
backup = Path(tempfile.mkdtemp(prefix="herdr-review-", dir=os.fsdecode(git("rev-parse","--absolute-git-dir").rstrip(b"\n"))))
(backup/"path.txt").write_text(name)
if path.exists():
    shutil.copy2(path, backup/"working")
if index:
    (backup/"index").write_bytes(git("cat-file","blob",index[1]))
require(snapshot()[0] == token)
if tracked:
    git("restore","--source="+head.decode(),"--staged","--worktree","--",name)
else:
    if index:
        git("rm","--cached","-f","--",name)
    if path.exists():
        path.unlink()
print(backup)
