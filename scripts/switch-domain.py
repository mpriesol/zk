"""Preview or perform the one-way /zk -> priprava.zimnykurz.sk cutover on Hub."""
import argparse
import difflib
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
OLD = "https://hub.biketrek.sk/zk"
NEW = "https://priprava.zimnykurz.sk"
CADDY = os.getenv("ZK_CADDY_CONTAINER", "inventory-hub-caddy-1")
COMPOSE = ["docker", "compose", "--env-file", "zk.env", "-p", "cestou-zimy"]
ENV = ROOT / "zk.env"


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def candidate(source):
    """Recognize the shipped block only. Never infer where a custom handle ends."""
    def normalize(line):
        return " ".join(line.split("#", 1)[0].split())

    def fragment(name):
        return (ROOT / "deploy" / ("Caddyfile.zk" + name)).read_text()

    check(not re.search(r"(?:app|priprava|cesta)\.zimnykurz\.sk", source),
          "Doména už je v Caddyfile. Skontroluj ju ručne.")
    lines = source.splitlines(keepends=True)
    actual = [(i, normalize(line)) for i, line in enumerate(lines) if normalize(line)]
    expected = [normalize(line) for line in fragment("").splitlines() if normalize(line)]
    hits = [n for n, (_, line) in enumerate(actual) if line == expected[0]]
    check(len(hits) == 1, "Nenašiel sa práve jeden pôvodný blok /zk.")
    start = hits[0]
    block = actual[start:start + len(expected)]
    check([line for _, line in block] == expected,
          "Lokálny handler /zk sa líši od šablóny. Použi ručný postup v docs/DEPLOYMENT.md.")
    outside = actual[:start] + actual[start + len(expected):]
    check(not any(re.search(r"(?:^|\s)/zk(?:[/\s*]|$)|zk-app:3000|@cestouZimy", line)
                  for _, line in outside), "Ďalšia ZK trasa mimo pôvodného bloku. Skontroluj ju ručne.")
    # Top-level Hub only. A similarly named handler on another site must never change.
    stack = []
    for _, line in actual[:start]:
        if line.endswith(" {"):
            stack.append(line)
        elif line == "}" and stack:
            stack.pop()
    check(stack in (["hub.biketrek.sk {"], ["https://hub.biketrek.sk {"]),
          "ZK handler nie je priamo v očakávanom Hub bloku.")
    first, last = block[0][0], block[-1][0]
    indent = re.match(r"^\s*", lines[first])[0]
    replacement = "".join(indent + line for line in fragment(".redirect").splitlines(True))
    return ("".join(lines[:first]) + replacement + "".join(lines[last + 1:]) +
            "\n" + fragment(".subdomain"))


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def run(*args, data=None):
    subprocess.run(args, input=data, text=True, check=True)


def reload_caddy():
    run("docker", "exec", CADDY, "caddy", "reload", "--config",
        "/etc/caddy/Caddyfile", "--adapter", "caddyfile")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Záloha a prepnutie")
    args = parser.parse_args()
    os.chdir(ROOT)
    os.umask(0o077)
    os.environ.pop("APP_URL", None)
    check(ENV.is_file() and not ENV.is_symlink(), "Chýba samostatný zk.env.")
    old_env = ENV.read_text()
    check(re.findall(r"^APP_URL=(.*)$", old_env, re.M) in ([OLD], [OLD + "/"]),
          "Očakávam práve jednu pôvodnú APP_URL v zk.env.")
    new_env = re.sub(r"^APP_URL=.*$", "APP_URL=" + NEW, old_env, flags=re.M)
    mounts = json.loads(output("docker", "inspect", "--format", "{{json .Mounts}}", CADDY))
    paths = [Path(m["Source"]) for m in mounts if m["Type"] == "bind"
             and m["Destination"] == "/etc/caddy/Caddyfile"]
    check(len(paths) == 1 and paths[0].is_file(), "Skontroluj pripojenie Caddyfile.")
    live = paths[0]
    before = live.read_text()
    after = candidate(before)
    print("Caddyfile", live)
    print("".join(difflib.unified_diff(before.splitlines(True), after.splitlines(True),
                                      "pôvodný", "nový", n=0)))
    run("docker", "exec", "-i", CADDY, "caddy", "validate", "--config", "-",
        "--adapter", "caddyfile", data=after)
    container = output(*COMPOSE, "ps", "-q", "zk-app")
    check(container and "\n" not in container, "Chýba bežiaci kontajner zk-app.")
    image = output("docker", "inspect", "--format", "{{.Image}}", container)
    def addresses(host):
        return {item[4][0] for item in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
    hub = addresses("hub.biketrek.sk")
    for label in ["priprava", "app", "cesta"]:
        host = label + ".zimnykurz.sk"
        check(addresses(host) == hub, "Over DNS pre " + host)
    if not args.apply:
        print("Náhľad prešiel. Na serveri sa nič nezmenilo.")
        return
    folder = Path(tempfile.mkdtemp(prefix="zk-domain-", dir=ROOT.parent))
    print("Zálohy", folder, flush=True)
    (folder / "Caddyfile").write_text(before)
    (folder / "zk.env").write_text(old_env)
    tag = "cestou-zimy:" + folder.name
    run("docker", "image", "tag", image, tag)
    (folder / "image").write_text(tag + "\n")
    run(*COMPOSE, "exec", "-T", "zk-app", "node", "scripts/backup.mjs")
    # Build while the old container is still serving users.
    check(ENV.read_text() == old_env, "Počas prípravy sa zmenil zk.env.")
    reload_needed = restarting = False
    up = [*COMPOSE, "up", "-d", "--no-deps", "--no-build", "--wait",
          "--wait-timeout", "120", "zk-app"]
    try:
        ENV.write_text(new_env)
        run(*COMPOSE, "build", "zk-app")
        check(ENV.read_text() == new_env, "zk.env sa medzičasom zmenil.")
        check(live.read_text() == before, "Caddyfile sa medzičasom zmenil.")
        restarting = True
        run(*up)
        check(ENV.read_text() == new_env, "zk.env sa medzičasom zmenil.")
        check(live.read_text() == before, "Caddyfile sa medzičasom zmenil.")
        reload_needed = True
        live.write_text(after)  # Preserve the single-file bind mount inode.
        reload_caddy()
    except BaseException:
        if ENV.read_text() == new_env:
            ENV.write_text(old_env)
        else:
            print("zk.env bol zmenený iným procesom. Skontroluj APP_URL a zálohu.", folder)
        if reload_needed:
            live.write_text(before)
        run("docker", "image", "tag", tag, "cestou-zimy:local")
        if restarting:
            run(*up)
        if reload_needed:
            reload_caddy()
        raise
    print("Caddy načítal zmenu. Over vydanie TLS certifikátov a prihlásenie na", NEW)


if __name__ == "__main__":
    main()
