#!/usr/bin/env bash
# Cestou Zimy 7ad3b00, Ubuntu x86_64. Použije existujúci projekt a zk.env.
# Bez argumentov stiahne vydanie. Voliteľný argument je cesta k overovanému tar.gz.
set -euo pipefail
umask 077
fail() { printf 'Zastavujem. %s\n' "$*" >&2; exit 1; }
trap 'echo "Operácia sa nedokončila na riadku $LINENO. Pozri chybu vyššie." >&2' ERR
[[ $EUID == 0 ]] || fail 'Spusti skript ako root.'
[[ $(uname -m) == x86_64 ]] || fail 'Tento obraz je určený pre Linux x86_64.'
archive=
if [[ -n ${1:-} ]]; then archive=$(realpath -- "$1"); fi
cd /opt/cestou-zimy
unset APP_URL
exec 9>/run/lock/zk-update-7ad3b00.lock
flock -n 9 || fail 'Aktualizácia už beží.'
zk_compose() { docker compose --env-file zk.env -p cestou-zimy -f docker-compose.yml "$@"; }
zk_start() { zk_compose up -d --no-deps --no-build --pull never --wait --wait-timeout 150 zk-app; }
zk_free() {
  local available
  available=$(df -Pk "$1" | awk 'END {print $4}')
  [[ $available =~ ^[0-9]+$ ]] && (( available >= $2 )) || fail "Málo miesta pre $1. Potrebujem aspoň $(( ($2 + 1023) / 1024 )) MiB. Skontroluj df -h."
}
rev=7ad3b0042c3d33f9455e2772b9b9c1c5990e7110
tag=cestou-zimy:7ad3b00
sha=09c1ceb771440e22661dd4bb95b599d74d5a0387d27187d065953040271e946c
url=https://github.com/mpriesol/zk/releases/download/zk-7ad3b00/cestou-zimy-7ad3b00-amd64.tar.gz
echo 'Kontrolujem aktuálny kontajner a miesto na disku.'
zk_compose config --quiet
cid=$(zk_compose ps -q zk-app)
[[ -n $cid ]] || fail 'Kontajner ZK nebeží. Skontroluj stav služby zk-app.'
[[ $(docker inspect -f '{{.State.Health.Status}}' "$cid") == healthy ]] || fail 'ZK nemá stav healthy. Najprv skontroluj logy.'
old=$(docker inspect -f '{{.Image}}' "$cid")
live=$(docker image inspect -f '{{.Id}}' cestou-zimy:local)
[[ $old == "$live" ]] || fail 'Spustený obraz sa líši od značky cestou-zimy:local.'
data=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$cid")
[[ $data == cestou-zimy_zk_data ]] || fail 'Kontajner nepoužíva očakávaný dátový zväzok.'
backups=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/backups"}}{{.Source}}{{end}}{{end}}' "$cid")
[[ -n "$backups" ]] || fail 'Chýba pripojenie záloh.'
zk_compose config --format json | python3 -c '
import json,sys
c=json.load(sys.stdin)
s=c["services"]["zk-app"]
mounts={v["target"]:v["source"] for v in s["volumes"]}
if (s["image"]!="cestou-zimy:local" or s["environment"]["APP_URL"].rstrip("/")!="https://priprava.zimnykurz.sk"
    or c["volumes"][mounts["/data"]]["name"]!=sys.argv[1] or mounts["/backups"]!=sys.argv[2]):
    sys.exit("Zmena domény, obrazu alebo úložiska. Aktualizáciu zastavujem.")
' "$data" "$backups"
if [[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$old" 2>/dev/null || true) == "$rev" ]]; then
  echo 'Táto verzia ZK už beží.'
  zk_compose ps
  exit 0
fi
rootdir=$(docker info --format '{{.DockerRootDir}}')
zk_free "$rootdir" 2097152
if [[ -d /var/lib/containerd ]]; then zk_free /var/lib/containerd 2097152; fi
if [[ -z $archive ]]; then
  zk_free /var/tmp 524288
  archive=$(mktemp /var/tmp/zk-7ad3b00.XXXXXXXX)
  trap 'rm -f -- "$archive"' EXIT
  echo 'Sťahujem obraz ZK 7ad3b00 z GitHubu.'
  curl --proto '=https' --proto-redir '=https' -fLSs --retry 3 --connect-timeout 20 --max-time 900 -o "$archive" "$url"
fi
[[ -f $archive ]] || fail 'Chýba archív s obrazom.'
echo 'Overujem SHA-256 a načítavam obraz.'
[[ $(sha256sum < "$archive" | cut -d" " -f1) == "$sha" ]] || fail 'Kontrolný súčet nesedí. Obraz sa nenačítal.'
docker image load -i "$archive"
[[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$tag") == "$rev" ]] || fail 'Obraz má inú verziu.'
new=$(docker image inspect -f '{{.Id}}' "$tag")
zk_free "$rootdir" 524288
size=$(docker exec "$cid" du -sk /data | awk 'END {print $1}')
[[ $size =~ ^[0-9]+$ ]] || fail 'Neviem určiť veľkosť dát.'
zk_free "$backups" "$((size + 524288))"
echo 'Vytváram zálohu databázy a médií ZK.'
zk_compose exec -T zk-app node scripts/backup.mjs
zk_free "$rootdir" 524288
zk_free "$backups" 262144
[[ $(zk_compose ps -q zk-app) == "$cid" ]] || fail 'Počas prípravy sa zmenil kontajner.'
saved="cestou-zimy:pred-7ad3b00-$(date -u +%Y%m%d%H%M%S)"
docker image tag "$old" "$saved"
echo "Pôvodný obraz je uložený ako $saved"
docker image tag "$new" cestou-zimy:local
if ! zk_start || [[ $(docker inspect -f '{{.Image}}' cestou-zimy-zk-app-1) != "$new" ]]; then
  echo 'Nová verzia nenabehla. Spúšťam naposledy funkčný obraz bez zmeny Gitu a obnovy databázy.' >&2
  docker image tag "$old" cestou-zimy:local
  zk_start
  exit 1
fi
echo 'ZK 7ad3b00 je spustená.'
zk_compose ps
df -h "$rootdir"
