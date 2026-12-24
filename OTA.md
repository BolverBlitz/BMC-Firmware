# OTA-Firmware bauen

## Für unser Testboard mit U-Boot 2024.01

### Benutzerverwaltung auf dem Stand vom 22.12.2026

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

Das Skript baut WebUI, bmcd und den Linux-Kernel mit Switch-QoS neu.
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

**Für den Benutzertest auf U-Boot 2024.01 die Option `--users-only` verwenden.**
Der reguläre Build erwartet eine andere Boot-Konfiguration und enthält keine experimentelle Switch-QoS-Erweiterung.
