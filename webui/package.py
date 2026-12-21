"""Package the local daemon and UI builds as an optional BMC overlay, with SSH launchers."""
import gzip
import hashlib
from io import BytesIO
from pathlib import Path
import sys
import tarfile

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "dist" / "TP2-WebUI"
NAME = "TP2-WebUI.tar.gz"
HOST = "192.168.0.30"
OPTIONS = (r'-o "UserKnownHostsFile=%known%" -o StrictHostKeyChecking=yes '
           r'-o HostKeyAlgorithms=ssh-ed25519 -o NumberOfPasswordPrompts=1 '
           r'-o ConnectTimeout=10 -o ServerAliveInterval=10')
LOGIN = "turing@" + HOST
SSH = f"ssh.exe -tt {OPTIONS} {LOGIN}"
SUDO = "sudo -p 'BMC-Passwort fuer turing (sudo): '"
KNOWN = r"%LOCALAPPDATA%\TuringPi\BMC-192.168.0.30\2026-12-19_03-31-06\known_hosts"
# This must run even when the board still has the first, unguarded control.sh.
SLOTS_OFF = (
    "blocked=0; for n in 1 2 3 4; do "
    "s=$(cat /sys/bus/platform/devices/node$n-power/state 2>/dev/null) || s=unknown; "
    "case $s in "
    "disabled) echo Slot $n - AUS;; "
    "enabled) echo Slot $n - EIN; blocked=1;; "
    "*) echo Slot $n - Zustand nicht lesbar oder unbekannt; blocked=1;; esac; done; "
    "if test $blocked = 1; then echo Abbruch. Kein Dienstneustart. Alle vier Slots muessen AUS sein.; exit 42; fi; "
)


def launcher(name, message, command, upload=False, live=False):
    # Keep the archive off the terminal. Only scp handles the binary transfer.
    # ssh allocates a terminal so sudo reads the password on the BMC's tty.
    transfer = ""
    confirm = ""
    if live:
        confirm = """echo Der BMC-Dienst wird bei laufenden Nodes ersetzt. Alle Nodes koennen ausfallen.
echo Offene Schreibvorgaenge vorher abschliessen. SSH zum BMC bereithalten.
echo Bei Fehlern kann die WebUI ausfallen. Kein automatischer Start des alten Dienstes.
choice /C NJ /N /M "Live-Test starten? [N] Nein  [J] Ja "
if not "%errorlevel%"=="2" exit /b 1
"""
    if upload:
        transfer = f'''if not exist "%~dp0{NAME}" (
  echo Das Paket {NAME} fehlt neben dem Starter.
  pause
  exit /b 1
)
set "stage=/tmp/tp2-web-%RANDOM%-%RANDOM%-%RANDOM%.tgz"
echo 1/3  Dateiuebertragung. Bitte das SSH-Passwort von turing eingeben.
scp.exe {OPTIONS} "%~dp0{NAME}" "{LOGIN}:%stage%"
if errorlevel 1 (
  echo Die Uebertragung ist fehlgeschlagen. Der Webdienst wurde nicht geaendert.
  pause
  exit /b 1
)
echo 2/3  Neue SSH-Sitzung. Bitte dasselbe Passwort erneut eingeben.
echo 3/3  Danach fragt sudo nochmals nach dem Passwort von turing.
'''
    else:
        transfer = "echo Zuerst SSH, danach sudo. Beide verwenden das aktuelle Passwort von turing.\n"
    blocked = ""
    if SLOTS_OFF in command:
        blocked = '''if "%errorlevel%"=="42" (
  echo Anmeldung erfolgreich. Die Schutzpruefung hat den Wechsel gestoppt.
  echo Im Wartungsfenster zuerst die Betriebssysteme sauber herunterfahren.
  echo Erst nach bestaetigtem Shutdown die Slots im BMC ausschalten.
  echo Den BMC selbst eingeschaltet lassen. Danach den Starter erneut ausfuehren.
  pause
  exit /b 42
)
'''
    cmd = f"""@echo off
setlocal DisableDelayedExpansion
set "known={KNOWN}"
if not exist "%known%" (
  echo Der gesicherte Hostschluessel fehlt. Bitte nicht ungeprueft fortfahren.
  pause
  exit /b 1
)
echo {message}
echo BMC {HOST} - Benutzer turing. Bei der Eingabe erscheinen keine Zeichen.
{confirm}{transfer}{SSH} "{command}"
{blocked}if errorlevel 1 (
  echo Vorgang nicht bestaetigt. Meldung oben pruefen.
  pause
  exit /b 1
)
pause
"""
    (OUT / name).write_bytes(cmd.replace("\n", "\r\n").encode("ascii"))


def launchers(digest):
    if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
        raise ValueError("Invalid archive digest")
    with tarfile.open(OUT / NAME, "r:gz") as archive:
        control = archive.extractfile("control.sh").read()
        if b"slots_off() {" not in control or b"activate-live)" not in control:
            raise ValueError("Rebuild the package with the current installer before creating launchers")
        manifest = hashlib.sha256(archive.extractfile("SHA256SUMS").read()).hexdigest()
    # The unprivileged SSH shell removes the temporary SFTP upload on exit.
    # The root shell operates only on its private, checksum-verified copy.
    prefix = f"trap 'rm -f %stage%' EXIT; {SUDO} /bin/sh -ec 'umask 077; "
    upload = (
        "test -f %stage% && test ! -L %stage% || exit 1; "
        "set -- $(df -k /run | tail -1); test $4 -gt 26000 || "
        "{ echo Zu wenig freier Speicher in /run.; exit 1; }; "
        "mkdir /run/tp2-web || { echo Testordner existiert bereits. Bitte Status pruefen.; exit 1; }; "
        "cd /run/tp2-web; "
        f"if ! cp %stage% bundle.tgz || ! sha256sum bundle.tgz | grep -qF {digest}; then "
        "echo Paketpruefung fehlgeschlagen.; rm -f bundle.tgz; cd /; rmdir /run/tp2-web; exit 1; fi; "
        "gzip -dc bundle.tgz | tar xf -; rm bundle.tgz; sh control.sh "
    )
    launcher("1-WebUI-testen.cmd", "Wartungsfenster mit allen Slots aus erforderlich. Startet den BMC-Dienst neu.",
             prefix + SLOTS_OFF + upload + "test'", upload=True)
    launcher("1b-WebUI-Livetest.cmd", "Experimenteller Live-Test mit laufenden Nodes.",
             prefix + upload + "test-live'", upload=True, live=True)
    launcher("2-WebUI-behalten.cmd", "Speichert die getestete Erweiterung im BMC-Overlay.",
             f"{SUDO} /bin/sh -ec 'cd /run/tp2-web; "
             f"sha256sum SHA256SUMS | grep -qF {manifest} && sha256sum -c SHA256SUMS >/dev/null || "
             "{ echo Abbruch. Falsche oder alte Testversion. Nichts gespeichert.; exit 1; }; sh control.sh keep'")
    launcher("3-Original-WebUI.cmd", "Original wiederherstellen. Alle Slots muessen AUS sein. VLAN-Einstellungen bleiben erhalten.",
             f"{SUDO} /bin/sh -ec '{SLOTS_OFF}if test -f /run/tp2-web/control.sh; then cd /run/tp2-web; else cd /opt/tp2-web; fi; sh control.sh restore'")
    launcher("4-Passwort-aendern.cmd", "Aendert nur das BMC-Passwort des Benutzers turing. Neues Passwort zweimal eingeben.",
             f"{SUDO} /usr/bin/passwd turing")


def package(daemon, dist):
    OUT.mkdir(parents=True, exist_ok=True)
    data = {"bmcd": daemon.read_bytes()}
    if data["bmcd"][:5] != b"\x7fELF\x01" or data["bmcd"][18:20] != b"\x28\x00":
        raise ValueError("An ARM32 ELF is required")
    for f in sorted(dist.rglob("*")):
        if f.is_symlink():
            raise ValueError("No symlinks in the UI release")
        if f.is_file():
            data["www/" + f.relative_to(dist).as_posix()] = f.read_bytes()
    if "www/index.html" not in data or sum(len(v) for k,v in data.items() if k.startswith("www/")) > 4_000_000:
        raise ValueError("Missing or oversized UI")
    for f in ["control.sh", "S93tp2web"]:
        data[f] = (HERE / "install" / f).read_bytes().replace(b"\r\n", b"\n")
    data["SHA256SUMS"] = "".join(hashlib.sha256(v).hexdigest()+"  "+k+"\n" for k,v in data.items()).encode()
    archive = OUT / NAME
    with archive.open("wb") as stream, gzip.GzipFile(fileobj=stream,mode="wb",mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w|", format=tarfile.USTAR_FORMAT) as tar:
            for name, content in data.items():
                entry = tarfile.TarInfo(name)
                entry.mode = 0o755 if name in ("bmcd","control.sh","S93tp2web") else 0o644
                entry.size = len(content)
                tar.addfile(entry, BytesIO(content))
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    (OUT/"SHA256SUMS.txt").write_text(f"{digest}  {NAME}\n",encoding="ascii")
    launchers(digest)
    print(digest,archive,archive.stat().st_size,"bytes")


if __name__ == "__main__":
    if sys.argv[1:] == ["--launchers"]:
        digest = hashlib.sha256((OUT / NAME).read_bytes()).hexdigest()
        if (OUT / "SHA256SUMS.txt").read_text().split() != [digest, NAME]:
            sys.exit("Archive does not match SHA256SUMS.txt")
        launchers(digest)
        sys.exit(0)
    if len(sys.argv)!=3:
        sys.exit("package.py ARM_BMCD UI_DIST")
    package(Path(sys.argv[1]), Path(sys.argv[2]))
