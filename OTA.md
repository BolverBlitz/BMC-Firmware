# OTA-Firmware bauen

## Für unser Testboard mit U-Boot 2024.01

### Firmware v2.4.0 mit BMC-Temperatursensor

```powershell
wsl.exe -d Ubuntu-22.04 -- bash -lc "bash scripts/build-trial-ota.sh --thermal"
```

Der Testbuild nutzt die geprüfte Basis vom 22.12.2026 und die vorbereitete
WSL-Umgebung unter `~/rkweb`. Er baut die WebUI, bmcd mit `password-only` und
die vier Board-Device-Trees für Linux 6.18.50. Kernel, Module, Startskript,
Schreibschutz-Overlay, SSH- und Netzwerkkonfiguration bleiben erhalten.
Das Ergebnis liegt unter `dist/TP2-Monorepo/TP2-v2.4.0-Uboot2024-Thermal-TEST-*.tpu`.
Die Firmware-Version stammt aus [tp2bmc/VERSION](tp2bmc/VERSION).

Vor dem Upload den [Teststart und die Rückfallversion prüfen](webui/kernel/TEST.md).
Nach dem Start die [serielle Konsole jedes belegten Slots prüfen](docs/uart/README.md#nach-einem-firmwarewechsel-prüfen).
Der neue `bmcd` konfiguriert die Node-UARTs beim Öffnen automatisch erneut.
Nach dem Booten lässt sich die CPU-Temperatur des BMC per SSH auslesen.
Die Nummer der Thermal-Zone kann sich ändern.

```sh
for zone in /sys/class/thermal/thermal_zone*; do
    [ "$(cat "$zone/type" 2>/dev/null)" = cpu-thermal ] || continue
    awk '{printf "BMC %.1f °C\n", $1 / 1000}' "$zone/temp"
done
```

Unter **Info → Lüftersteuerung** aktualisiert die WebUI die BMC-Temperatur
alle drei Sekunden. Ab 85 °C erscheint „Hoch“, ab 100 °C „Kritisch“.
Ohne Lüfter bleibt die Temperatur als eigene Zeile sichtbar. Bei „Nicht verfügbar“
die Messung per SSH und die Kernelmeldungen mit
`dmesg | grep -Ei 'thermal|ths|calibrat'` prüfen.

### Benutzerverwaltung auf dem Stand vom 22.12.2026

Der ältere Modus `--users-only` behält die Device Trees und die Versionsangabe
der Basis bei. Für den Temperatursensor ist `--thermal` erforderlich.

Im Projektordner in PowerShell ausführen. Für den ersten Build ist Internetzugang nötig.

```powershell
wsl.exe -d Ubuntu-22.04 -- bash -lc "bash scripts/build-trial-ota.sh --users-only"
```

Diese Variante verwendet die auf dem Board geprüfte Datei
`dist/TP2-Monorepo/TP2-Monorepo-Uboot2024-QoS-TEST.tpu` als Basis.
Der Paketierer prüft ihre fest hinterlegte SHA-256-Summe. Er ersetzt ausschließlich
`/usr/bin/bmcd` und die Dateien in `/srv/bmcd/www/`. Nach dem Packen vergleicht
er das entpackte Ergebnis mit der Basis und bricht bei weiteren Änderungen ab.
Kernel, Module, Startskript, Netzwerk, QoS und SSH-Konfiguration bleiben erhalten.
Das Ergebnis heißt `dist/TP2-Monorepo/TP2-Users-TEST-Base20261222-*.tpu`.

Die Option `password-only` für bmcd deaktiviert die Verwaltung öffentlicher
SSH-Schlüssel und verlangt ein Passwort für neue Konten. Die bestehenden
SSH-Anmeldeverfahren bleiben verfügbar. Neue Nutzer sind Linux-Konten mit
Web- und SSH-Zugang. Beim ersten Anlegen verlangt auch der lokale API-Zugriff
über `tpi` anschließend eine Anmeldung. Dieser Zustand bleibt nach dem Löschen
des Kontos bestehen. Das beschreibbare Overlay teilen sich beide Firmwarestände.
Ein Neustart in die vorherige Firmware setzt Benutzeränderungen daher nicht zurück.

Unter **Einstellungen → Nutzer → Berechtigungen** vergeben `root` und `turing`
die Rechte für Weboberfläche und BMC-API. Beide behalten vollen Zugriff.
Beim ersten Start dieser Version übernimmt bmcd die bisherigen Konten mit allen
vier Funktionsrechten. Neue Konten starten ohne diese Rechte.

| Recht | Erlaubte Aktionen |
| --- | --- |
| Node Firmware | Node-Images schreiben, USB umschalten, USB-Boot und Massenspeichermodus nutzen. Flashen kann den Node neu starten. BMC-Updates bleiben `root` und `turing` vorbehalten. |
| Node Power | Nodes ein- und ausschalten oder zurücksetzen. Auch der BMC-Neustart gehört dazu, weil er die Versorgung der Nodes unterbrechen kann. |
| Node Terminal | Serielle Konsole lesen und bedienen, Baudrate ändern. Beim Entzug schließen offene Konsolen. |
| Netzwerk | Switch, VLANs, Bonding und QoS ändern, Tests bestätigen oder verwerfen und das Netzwerk zurücksetzen. Messwerte und Konfiguration bleiben lesbar. |

**Nutzer verwalten** bleibt separat. Verwalter dürfen gewöhnliche Konten anlegen,
bearbeiten und löschen, solange sie alle Rechte des Zielkontos selbst besitzen.
Sie können keine Rechte vergeben und keine anderen Verwalter bearbeiten.
Die Linux-Rechte für SSH und `sudo` bleiben unverändert. Die ältere Firmware
wertet die vier neuen Rechte bei einem Rückstart nicht aus.

Unter **Einstellungen → System → Über** steht der Startmodus. **Temporärer
Teststart** bezeichnet das noch nicht übernommene `rootfs_new`.
**Produktivbetrieb** bezeichnet das aktive `rootfs`, unabhängig vom Dateinamen
des installierten Images. Ein vorhandenes inaktives `rootfs_new` allein ist
kein Teststart. Der alte Link `/about` führt zu den Systemeinstellungen.

### Laufende Test-Firmware dauerhaft übernehmen

Nach einem erfolgreichen Test als `turing` oder `root` unter **Einstellungen →
System → Über → Startmodus** auf **Dauerhaft übernehmen** klicken.
Der gleiche Button steht unter **Einstellungen → Firmware-Upgrade**.
Im Dialog die Version prüfen und die Übernahme bestätigen. Der BMC wechselt
ohne Neustart auf **Produktivbetrieb**. Die Nodes laufen weiter.

Der BMC benennt das aktive `rootfs_new` in `rootfs` und die bisherige
Firmware in `rootfs_prev` um. Der automatische Rückfall beim nächsten
Neustart entfällt. Ein späterer Upload kann `rootfs_prev` löschen.
Bei unklarer Rückmeldung zuerst den Startmodus neu laden und prüfen.
Ältere Images ohne diese Funktion erhalten den Button erst mit einem Update.
Um eine bereits laufende ältere Testversion zu behalten, vor einem neuen
Upload die Übernahme nach ihrer eigenen Testanleitung abschließen.

### Wenn der Upload mit „No space left on device“ abbricht

Der BMC speichert die vollständige Firmware vor dem Flashen in `/tmp`. Mit
`df -k /tmp` per SSH prüfen, ob der Platz für die entpackte Datei reicht.
Ältere Versionen lassen nach einem Abbruch unter Umständen Teilkopien in
`/tmp/os_upgrade/` zurück. Mit `ls -ln /tmp/os_upgrade/` die Größen mit den
Originaldateien vergleichen. Nur bestätigte, nicht mehr geöffnete Teilkopien
entfernen, wenn kein Update läuft. Der korrigierte Dienst verwendet pro
Upload ein eigenes temporäres Verzeichnis und räumt es auch bei Fehlern auf.

Vor einem erneuten Upload den Startmodus prüfen. Bei `tp2trial` auf
`rootfs_new` kann der nächste Upload die bisherige Rückfallversion entfernen.
Um sie zu behalten, im Wartungsfenster zum bisherigen `rootfs` zurückkehren
und den aktiven Startmodus vor dem Upload erneut prüfen.

### Separater Test mit neu gebautem Kernel

```powershell
wsl.exe -d Ubuntu-22.04 -- bash -lc "bash scripts/build-trial-ota.sh"
```

Das Skript baut WebUI, bmcd, die Device Trees mit Temperatursensor und den Linux-Kernel mit Switch-QoS neu.
Es verwendet die vorbereitete Umgebung `~/rkweb` in WSL und das lokale
PR-258-Testimage unter `dist/TP2-PR258/OTA-Test/`.
Beides liegt außerhalb von Git. Die übrigen Programme kommen aus dem Testimage.

Die neue **`.tpu`** und ihre geprüfte **`.sha256`** liegen in
`dist/TP2-Monorepo/`. Der Build lädt nichts aufs Board. Vor einem Hardwaretest
die [Hinweise zum Testimage](webui/kernel/TEST.md) lesen.

## Reguläre Firmware komplett aus den Quellen bauen

Im Linux-Devcontainer oder unter [Linux mit Build-Abhängigkeiten](README.md#native)
im Projektordner starten. Unter WSL das Repo im Linux-Dateisystem ablegen
und Windows-Pfade mit Leerzeichen aus `PATH` entfernen.

```bash
bash scripts/configure.sh   # einmalig, ersetzt ein vorhandenes buildroot/
bash scripts/build.sh
```

Die OTA-Datei heißt `dist/tp2-bmc-firmware-ota-*.tpu`. Die `.img` ist für die SD-Karte.
Nach Änderungen an den drei Anwendungen vor dem nächsten Build einmal
`make -C buildroot bmc-ui-dirclean bmcd-dirclean tpi-dirclean` ausführen.
Bei einem bestehenden Kernel-Build nach Änderungen an den Linux-Patches
vorher `make -C buildroot linux-dirclean` ausführen.

**Für den Benutzertest auf U-Boot 2024.01 die Option `--users-only` verwenden.**
Der reguläre Build erwartet eine andere Boot-Konfiguration und enthält keine experimentelle Switch-QoS-Erweiterung.
