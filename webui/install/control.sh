#!/bin/sh
# TP2 WebUI • native BMC overlay. Runs as root, never flashes or reboots.
set -eu
PATH=/sbin:/usr/sbin:/bin:/usr/bin
umask 077
ram=/run/tp2-web
disk=/opt/tp2-web
hook=/etc/init.d/S93tp2web
daemon=/etc/init.d/S94bmcd
bin=/usr/bin/bmcd
site=/srv/bmcd/www
fail() { echo "$*" >&2; exit 1; }
busy() { [ ! -e /run/tp2-web-switch ] || fail "Zuerst den Switch-Test abschliessen."; }
slots_off() {
    for slot in 1 2 3 4; do
        grep -qx disabled "/sys/bus/platform/devices/node$slot-power/state" || {
            echo "Abbruch. Slot $slot ist aktiv oder unbekannt. Kein Dienstneustart." >&2
            return 1
        }
    done
}
live_snapshot() {
    # carrier_changes also catches a link which went down and came back
    # between observations. Never write to the node or switch controls.
    seen=0
    for slot in 1 2 3 4; do
        state=$(cat "/sys/bus/platform/devices/node$slot-power/state") || return 1
        net=/sys/class/net/node$slot
        link=$(cat "$net/carrier") || return 1
        changes=$(cat "$net/carrier_changes") || return 1
        case "$changes" in ''|*[!0-9]*) return 1;; esac
        echo "Slot $slot - $state, Link $link, Linkwechsel $changes"
        case "$state/$link" in
            enabled/1) seen=1;;
            disabled/0) ;;
            *) echo "Slot $slot hat keinen eindeutigen Betriebszustand." >&2; return 1;;
        esac
    done
    [ "$seen" = 1 ] || { echo "Alle Slots aus. Bitte Starter 1 verwenden." >&2; return 1; }
}
check_links() {
    if ! live_snapshot > "$ram/live-now" || ! cmp -s "$ram/live-before" "$ram/live-now"; then
        echo "Slotstatus oder Link hat sich geaendert. Aktuelle Werte:"
        cat "$ram/live-now"
        return 1
    fi
}
checksum() { sha256sum "$1" | awk '{print $1}'; }
base_ok() {
    [ "$(checksum "$bin")" = 9d6c534a6f8139cb3e261bc166d9dd095a0ef09d3fad61bd53dd1436cb46ffa2 ] &&
    [ "$(checksum "$site/index.html")" = e025c8820d1a9e533e9ae37f9cb4448a09906e62be70bac49c5071a6e29289f0 ] &&
    [ "$(checksum /etc/network/tp2-net-config.sh)" = ea0c773b8fe99401dfdcb016c1113c28f8e106331d832b042ab19186e426e0ee ] &&
    grep -Eq '^www:[[:space:]]*/srv/bmcd/www/?[[:space:]]*$' /etc/bmcd/config.yaml
}
verify() {
    [ -s SHA256SUMS ] && sha256sum -c SHA256SUMS >/dev/null &&
    [ -x ./bmcd ] && ./bmcd --version | grep -q '^bmcd 2.4.0$'
}
mounted() { awk -v file="$1" '$2==file {found=1} END {exit !found}' /proc/mounts; }
attach() {
    mount -o bind "$PWD/www" "$site" || return 1
    mount -o bind "$PWD/bmcd" "$bin" || { umount "$site"; return 1; }
}
detach() {
    if mounted "$bin"; then umount "$bin" || return 1; fi
    if mounted "$site"; then umount "$site" || return 1; fi
}
running() {
    [ -s /run/bmcd.pid ] || return 1
    pid=$(cat /run/bmcd.pid)
    case "$pid" in ''|*[!0-9]*) return 1;; esac
    [ "$(cat "/proc/$pid/comm" 2>/dev/null)" = bmcd ]
}
stop() {
    if running; then
        "$daemon" stop || return 1
        n=0
        while kill -0 "$pid" 2>/dev/null; do
            n=$((n+1)); [ "$n" -lt 20 ] || return 1
            sleep 1
        done
    fi
}
healthy() {
    n=0
    while [ "$n" -lt 18 ]; do
        if running && curl --noproxy '*' -ksSf --max-time 2 https://127.0.0.1/ -o /run/tp2-web-check.html 2>/dev/null &&
            cmp -s /run/tp2-web-check.html "$site/index.html"; then
            rm -f /run/tp2-web-check.html
            return 0
        fi
        n=$((n+1)); sleep 1
    done
    return 1
}
recover() {
    trap - EXIT INT TERM HUP
    slots_off || return 1
    echo "Originalen BMC-Dienst wiederherstellen ..."
    stop || return 1
    detach || return 1
    # S94bmcd uses --no-close. Do not retain the SSH client's file descriptors.
    (cd / && "$daemon" start) </dev/null >/dev/null 2>&1 || return 1
    healthy || return 1
}
case "${1:-}" in
test|test-live)
    cd "$ram"
    busy
    action=activate
    if [ "$1" = test-live ]; then action=activate-live; else slots_off; fi
    [ ! -e "$disk" ] && [ ! -e "$hook" ] || fail "Es ist bereits eine dauerhafte Version vorhanden."
    base_ok || fail "Firmware, BMC-Dienst oder Web-Pfad weichen von der getesteten Basis ab."
    if mounted "$site" || mounted "$bin"; then fail "Bereits eingebunden."; fi
    verify || fail "Pruefung des Pakets fehlgeschlagen."
    running || fail "bmcd laeuft nicht wie erwartet."
    [ "$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)" -ge 12000 ] || fail "Zu wenig freier Arbeitsspeicher."
    if [ "$action" = activate-live ]; then
        if ! live_snapshot > live-before; then
            cat live-before
            # Only the verified, unmounted preview exists at this point.
            rm -rf "$ram/www"
            rm -f bmcd control.sh S93tp2web SHA256SUMS live-before
            cd /
            rmdir "$ram"
            fail "Vorpruefung fehlgeschlagen. Kein Dienstneustart."
        fi
        cat live-before
        echo "Live-Test startet. Linkpruefung dauert nach dem Dienstwechsel 30 Sekunden."
    fi
    # Apply under a detached local process so closing the Windows terminal does
    # not strand a stopped BMC service. Status goes only to this private folder.
    setsid sh "$ram/control.sh" "$action" > "$ram/start.log" 2>&1 < /dev/null &
    count=0
    while [ "$count" -lt 100 ] && [ ! -e "$ram/active" ] && [ ! -e "$ram/error" ]; do
        sleep 1; count=$((count+1))
    done
    cat "$ram/start.log"
    [ -e "$ram/active" ] || fail "Teststart fehlgeschlagen oder noch nicht abgeschlossen. Zustand per SSH pruefen."
    echo "Test aktiv. https://192.168.0.30/ mit Strg+F5 neu laden und neu anmelden."
    ;;
activate-live)
    cd "$ram"
    trap 'echo "Live-Test gescheitert. Kein automatischer Rueckwechsel. Per SSH /run/tp2-web/start.log pruefen."; touch "$ram/error"' EXIT
    trap 'exit 1' INT TERM HUP
    busy
    check_links
    # Bind first so a mount error leaves the original daemon running.
    # Its stop script identifies the old process by PID. Never restart it here.
    attach
    stop
    (cd / && "$daemon" start) </dev/null
    healthy
    check_links
    sleep 30
    check_links
    healthy
    check_links
    echo "Webdienst erreichbar. Alle Slotzustaende und Linkzaehler unveraendert."
    trap - EXIT INT TERM HUP
    touch "$ram/active"
    ;;
activate)
    cd "$ram"
    slots_off || { touch "$ram/error"; exit 1; }
    trap 'recover || echo "Wiederherstellung pruefen!"; touch "$ram/error"' EXIT
    trap 'exit 1' INT TERM HUP
    stop
    attach
    (cd / && "$daemon" start) </dev/null
    healthy
    trap - EXIT INT TERM HUP
    touch "$ram/active"
    ;;
keep)
    cd "$ram"
    busy
    [ -f active ] && mounted "$site" && mounted "$bin" && verify && healthy || fail "Kein erfolgreicher Test aktiv."
    [ "$ram/bmcd" -ef "$bin" ] && [ "$ram/www" -ef "$site" ] || fail "RAM-Test nicht eingebunden."
    mounted /mnt/overlay || fail "Kein persistentes Overlay gefunden."
    [ "$(df -k /mnt/overlay | awk 'END{print $4}')" -ge 24576 ] || fail "Zu wenig Platz im Overlay."
    mkdir -p /opt
    if [ -e "$disk" ] || [ -e "$hook" ]; then
        # Only upgrade the previously verified console release with the same boot hook.
        [ ! -L "$disk" ] && [ ! -L "$hook" ] && cmp -s S93tp2web "$hook" &&
        [ "$(checksum "$disk/SHA256SUMS")" = aaab663169e1b6ced609914ba881b0ca871d50dc3d9a03aebee1140231ecb8a8 ] &&
        (cd "$disk" && verify) || fail "Unbekannte oder bereits aktualisierte Installation."
        old=/opt/.tp2-web-previous
        next=/opt/.tp2-web-next
        [ ! -e "$old" ] && [ ! -L "$old" ] && mkdir "$next" || fail "Vorherige Aktualisierung pruefen."
        cp -R bmcd www control.sh S93tp2web SHA256SUMS "$next/"
        (cd "$next" && verify) || fail "Kopie unvollstaendig. Bestehende Installation unveraendert."
        sync
        mv "$disk" "$old"
        mv "$next" "$disk" || { mv "$old" "$disk"; fail "Installation nicht ersetzt."; }
        sync
        # Only remove files present in the pinned manifest. Leave other files untouched.
        (cd "$old" && while read -r hash file; do rm -f "./$file"; done < SHA256SUMS &&
            rm -f SHA256SUMS && rmdir www/assets www) && rmdir "$old" ||
            echo "Zusatzdateien der vorherigen Version bleiben in $old."
        echo "Gepruefte WebUI gespeichert. Kein Dienstneustart."
        exit 0
    fi
    mkdir "$disk"
    cp -R bmcd www control.sh S93tp2web SHA256SUMS "$disk/"
    (cd "$disk" && verify) || fail "Kopie unvollstaendig. Startdatei wurde nicht installiert."
    cp S93tp2web /etc/init.d/.S93tp2web-new
    chmod 755 /etc/init.d/.S93tp2web-new
    mv /etc/init.d/.S93tp2web-new "$hook"
    sync
    echo "WebUI fuer kuenftige BMC-Starts gespeichert. Die aktuelle Sitzung bleibt aktiv."
    ;;
boot)
    cd "$disk"
    base_ok && verify || { echo "TP2-WebUI nicht kompatibel. Original bleibt aktiv."; exit 0; }
    attach
    ;;
restore)
    busy
    slots_off
    if [ -e "$hook" ]; then
        cmp -s "$hook" "$disk/S93tp2web" || fail "Fremde Startdatei bleibt unveraendert."
        rm "$hook"
    fi
    if mounted "$bin" || mounted "$site"; then
        [ -f "$ram/active" ] || [ -f "$disk/S93tp2web" ] ||
            { [ -f "$ram/live-before" ] && [ -f "$ram/error" ]; } || fail "Unbekannte Mounts."
        [ "$(checksum "$bin")" = "$(checksum ./bmcd)" ] || fail "Abweichender Dienst. Bitte SSH pruefen."
        [ "$(checksum "$site/index.html")" = "$(checksum ./www/index.html)" ] || fail "Abweichende WebUI."
        recover || fail "Dienststatus per SSH pruefen."
    fi
    cd /
    for d in "$ram" "$disk"; do
        [ ! -e "$d" ] && continue
        [ ! -L "$d" ] && [ -f "$d/S93tp2web" ] && [ -f "$d/control.sh" ] || fail "Unbekannter Ordner."
        rm -rf "$d/www"
        rm -f "$d/live-before" "$d/live-now"
        rm -f "$d/bmcd" "$d/control.sh" "$d/S93tp2web" "$d/SHA256SUMS" "$d/start.log" "$d/active" "$d/error"
        rmdir "$d"
    done
    echo "Original-WebUI aktiv. Bestaetigte Switch-Konfigurationen bleiben bestehen."
    ;;
*) fail "Aufruf: control.sh test | test-live | keep | restore";;
esac
