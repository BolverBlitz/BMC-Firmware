# OTA-Firmware bauen

## 2.4.1 per OTA auf 2.4.0 installieren

Das [SD-Installationsimage 2.4.0](releases/2.4.0-linux7.3.11-br2026.11-91f69a72f9/README.md)
bleibt die Basis für Neuinstallationen. Nach dem NAND-Start mit U-Boot 2026.10
folgt das [OTA-Update auf 2.4.1](releases/2.4.1-linux7.3.11-br2026.11/README.md).
Wer bereits dieses NAND-System nutzt, kann direkt das OTA einspielen.
Die neuen Node-Rechte erst nach **Dauerhaft übernehmen** speichern. Die alte
Version kann Berechtigungsdateien mit dem neuen Feld `nodes` nicht lesen.

## Linux 7.3.11 mit Buildroot 2026.11 auf Board 2.5.2

Der SD-Test mit U-Boot 2026.10 und Linux 7.3.11 lief zunächst mit
Buildroot 2026.08. Der Wechsel auf 2026.11 erneuert auch die Programme und
Bibliotheken. Das neue SD-Testimage zuerst im Wartungsfenster prüfen.
Beim Wechsel vom SD-System zum NAND bleiben die beiden beschreibbaren
Overlays getrennt. Geänderte Konten, Netzwerkeinstellungen und Schlüssel
von der SD werden nicht automatisch in den NAND übernommen.

| Datei | Wirkung |
| --- | --- |
| `01-SD-Test/*SD-TEST.img` | Start von SD mit U-Boot 2026.10, ohne Installer. |
| `02-OTA-Trial/*Uboot2024-TRIAL.tpu` | Einmaliger NAND-Test mit dem vorhandenen U-Boot 2024.01. Das Skript wählt die Boardversion über `tpi_info` aus und setzt `tp2trial`. |
| `03-NAND-Erase/*INSTALL-ERASE.img` | Separate SD-Neuinstallation einschließlich U-Boot 2026.10. **Formatiert den UBI-Bereich und löscht Einstellungen, Konten und Rückfallfirmware.** |

### Test-OTA nach der NAND-Installation mit U-Boot 2026.10

Für ein Board mit **bereits installiertem U-Boot 2026.10** ist die Datei
`TP2-v2.4.1-Linux7.3.11-BR2026.11-Uboot2026.10-TRIAL.tpu` vorgesehen. Sie aktualisiert die
Systempartition mit Kernel, bmcd und WebUI. SPL und U-Boot bleiben erhalten.
Der Installer `*INSTALL-ERASE.img` ist für eine vollständige Neuinstallation
mit Datenverlust vorgesehen.

1. Konfiguration sichern, Nodes herunterfahren und im NAND-System mit
   `cat /proc/cmdline` die Angaben `ubi.block=0,rootfs` und `normalboot`
   prüfen. Mit `sudo fw_printenv nextboot` prüfen, ob ein Startauftrag
   aussteht. Ein fehlender Eintrag bei lesbarer Umgebung ist normal.
   Bei einem Lesefehler zuerst die Ursache klären. `df -k /tmp` muss Platz
   für die ganze Datei plus Reserve zeigen. `sudo ubinfo -a` muss 370 freie
   oder ersetzbare LEBs ergeben. Das Update löscht inaktive Firmware-Volumes.
2. Die zugehörige `.tpu.sha256` mit `sha256sum -c *.tpu.sha256` prüfen.
   Als Administrator die `.tpu` in der WebUI als BMC-Update hochladen.
   Der erste Start soll `ubi.block=0,rootfs_new` und `tp2trial` melden.
3. Die Firmware-Version unter **Einstellungen** mit dem Dateinamen vergleichen. Unter **Info**
   RAM-Belegung und nach rund drei Sekunden die CPU-Auslastung prüfen.
   Unter **Einstellungen** Kernel und U-Boot mit der Konsole abgleichen.
   WebUI, SSH und Netzwerk testen. Erst dann **Dauerhaft übernehmen** wählen.
   Ein Neustart ohne Übernahme lädt wieder das bisherige System. Änderungen
   am gemeinsamen Overlay bleiben bestehen.

Für den lokalen Nachbau benötigt das Skript das entpackte, auf dem Board
geprüfte 2026.11-Installationsimage, das U-Boot-Buildverzeichnis wie unten
beschrieben und das zum Checkout passende, gestripte ARM-Binary von bmcd.
Es prüft die Basis per SHA-256. Für 2.4.1 überspringt `--ota-only` das
Installationsdateisystem und den SD-Build. Der Zielordner muss neu sein.

```bash
(cd bmc-ui && VITE_FIRMWARE_COMMIT="$(git rev-parse HEAD)" npm run build)
bash scripts/package-nand-update.sh --ota-only "$OUTPUT" "$INSTALLER" "$BMCD" \
    bmc-ui/dist dist/ota-2.4.1
```

### Vorbereitung für U-Boot 2024.01

1. Konfiguration und wichtige Daten extern sichern. Rettungskarte und
   BMC-UART bereithalten. Nodes vor jedem BMC-Neustart sauber herunterfahren.
2. Nach dem SD-Test ausschalten, Testkarte entfernen und vom NAND starten.
   In der Konsole U-Boot 2024.01 und unter Linux `cat /proc/cmdline` prüfen.
   Nur bei `ubi.block=0,rootfs` und `normalboot` fortfahren. Bei `tp2sd`,
   `tp2trial`, `rootfs_new`, `safemode` oder ungeklärtem Zustand abbrechen.
3. Mit `ubinfo -a` und `fw_printenv nextboot` prüfen, ob ein Update aussteht.
   Ein fehlender Eintrag ist bei lesbarer Umgebung normal. Bei Lesefehlern,
   CRC-Fehlern oder einem offenen Startauftrag zuerst die Ursache klären.
   Der Updater kann ältere inaktive `rootfs*`-Volumes löschen. Das aktuelle
   Test-OTA benötigt 46.837.760 Byte. Mit `df -k /tmp` mindestens 45.740 KiB
   freien Platz plus Arbeitsreserve prüfen. Das neue Volume braucht 370 LEBs
   zu je 126.976 Byte, frei oder aus ersetzbaren inaktiven Volumes.
   Auch prüfen, ob alte Dateien im Overlay die neue Firmware verdecken,
   insbesondere eigene Startskripte, `/opt/tp2-web` und `/usr/bin/bmcd`.
4. Im Verzeichnis `02-OTA-Trial` mit `sha256sum -c *.sha256` prüfen und nur
   die dortige `.tpu` in der WebUI hochladen. UART beim Neustart mitlesen.
   Erwartet werden `ubi.block=0,rootfs_new`, `tp2trial`, `uname -r` mit
   `7.3.11` und `VERSION_ID=2026.11` in `/etc/os-release`. Die BMC-Version
   bleibt `v2.4.0` und reicht allein zur Identifikation nicht aus.
5. SSH, HTTPS, Temperatur, Konsole, Switch und Node-Status kontrollieren.
   Bei Problemen ohne Bestätigung regulär neu starten. Vorherigen Stand
   prüfen. Erst nach erfolgreichem Test **Dauerhaft übernehmen** wählen.
   Änderungen im gemeinsamen NAND-Overlay bleiben auch beim Rückfall bestehen.

### Getrennte Testpakete bauen

Im Linux-Checkout mit einem frischen Buildroot 2026.11 und einem
Cortex-A7-SoftFP-SDK mit GCC 15, glibc und 6.18-Headern ausführen.
`OUTPUT` bezeichnet den geprüften Buildroot-Output mit U-Boot 2026.10,
Hostwerkzeugen und `installer.cpio.gz`. `REFERENCE` ist die über SHA-256
festgelegte `TP2-OTA-TRIAL-Uboot2024-Linux7.3.11-BR2026.08.tpu` mit dem
getesteten FIT, den fünf Modulen und dem U-Boot-2024-Startskript.

```bash
bash scripts/build-trial-userspace.sh "$BR" "$SDK"
bash scripts/package-nand-trial.sh "$OUTPUT" "$BR/output/images/rootfs.erofs" \
    "$REFERENCE" dist/TP2-NAND-7.3.11/Buildroot-2026.11
```

Diese Skripte erstellen lokale Dateien. Die Prüfung mit
`scripts/check-nand-trial.sh` simuliert die Startauswahl und die manuelle
Übernahme mit nachgebildeten UBI-Volumes. Ein echter NAND-Kaltstart bleibt
ein eigener Hardwaretest.

## U-Boot 2026.10 von SD testen

Ein OTA-Update tauscht das Root-Dateisystem aus. Der Bootloader im NAND
bleibt dabei erhalten. Für das Testboard mit U-Boot 2024.01 lässt sich die
vorhandene v2.4.0 als `.tpu` mit dem neuen Bootloader auf einer SD-Karte
kombinieren. Das Testimage enthält weder `install.txt` noch `install.img`.
**Das reguläre SD-Image aus dem vollständigen Build startet den NAND-Installer.**

Nach einem [regulären Build](#reguläre-firmware-komplett-aus-den-quellen-bauen)
unter Linux im Projektordner ausführen. Für einen vorhandenen Buildroot-Baum
mit fertig gebauten Host-Werkzeugen genügt es, zuerst den Bootloader mit
`bash scripts/build.sh --package uboot` zu aktualisieren.

```bash
firmware=dist/TP2-Monorepo/TP2-v2.4.0-Uboot2024-QoS-TEST-20261226-125702.tpu
bash scripts/build-uboot-sd.sh buildroot/output "$firmware" dist/TP2-SD-TEST-2026.10.img
(cd dist && sha256sum -c TP2-SD-TEST-2026.10.img.sha256)
```

Das Skript übernimmt Kernel und Device Trees aus der angegebenen Firmware.
Das Startskript auf der FAT-Partition wählt die Board-Version aus dem EEPROM,
aktiviert das `locked`-Overlay und startet das unveränderte EROFS auf Partition 2.
Einstellungen aus dem NAND-Overlay werden beim SD-Start nicht übernommen.

1. Nodes sauber herunterfahren und die Stromversorgung trennen. Nur die
   **SD-TEST**-Datei als komplettes Abbild auf eine entbehrliche microSD
   schreiben. Dabei gehen vorhandene Daten auf der Karte verloren.
2. Karte einsetzen, Konsole am BMC mit 115200 Baud, 8N1 öffnen und einschalten.
   Auf `U-Boot SPL 2026.10`, `U-Boot 2026.10` und auf dem Board 2.5.2 auf
   `SD test: config-v2.5.2 root=PARTUUID=…` achten.
3. Unter Linux mit `cat /proc/cmdline` die Angaben `tp2sd` und
   `root=PARTUUID=…` prüfen. Netzwerk, WebUI und Node-UARTs testen.
   Während des SD-Tests kein OTA starten.
4. Zum Rückwechsel sauber herunterfahren, stromlos machen, Karte entfernen
   und einschalten. Ein erfolgreicher SD-Start prüft noch keinen NAND-Kaltstart.

### Dauerhafte Neuinstallation auf dem BMC

Die [offizielle Anleitung zur SD-Neuinstallation](https://docs.turingpi.com/docs/turing-pi2-bmc-v1x-to-v2x)
erklärt die Bestätigung über UART oder KEY1 und die LED-Signale. Für Linux
7.3.11 mit Buildroot 2026.11 das [Release-Paket](releases/2.4.0-linux7.3.11-br2026.11/README.md)
verwenden. Nur das entpackte `INSTALL-ERASE.img` enthält den vollständigen
Installer mit dem für U-Boot 2026.10 vorgesehenen NAND-Startskript.

**Der Installer formatiert den UBI-Bereich im NAND. Dabei gehen BMC-Konten,
Einstellungen, SSH-Schlüssel und die vorige Firmware verloren.** Vorher die
aktuellen Daten extern sichern und eine funktionierende Rettungskarte bereithalten.
Erst nach einem erfolgreichen SD-Test fortfahren. Das Testimage lässt sich
durch Anlegen von `install.txt` allein nicht zum Installer machen.

Mit der gleichen Firmware und dem `installer.cpio.gz` aus dem Buildroot-Output
lässt sich das separate Installationsimage bauen.

```bash
bash scripts/build-uboot-sd.sh --installer buildroot/output "$firmware" dist/TP2-NAND-INSTALL-2026.10.img
(cd dist && sha256sum -c TP2-NAND-INSTALL-2026.10.img.sha256)
```

Das Installationsimage auf eine zweite Karte schreiben und den BMC davon
starten. Die Neuinstallation erst am seriellen Prompt mit `CONFIRM` freigeben.
Auch drei schnelle Tastendrücke können sie auslösen. Stromversorgung bis zur
`DONE`-Meldung stabil halten. Danach die Karte entnehmen und ohne SD starten.
Beide Versionsmeldungen müssen wieder 2026.10 zeigen. Unter Linux muss
`cat /proc/cmdline` jetzt `ubi.block=0,rootfs` enthalten.

## Für unser Testboard mit U-Boot 2024.01

### Node-Versorgung beim BMC-Upgrade auf Board 2.5.2

Für den Test das [vollständige Image mit neu gebautem Kernel](#separater-test-mit-neu-gebautem-kernel)
verwenden. Bei einem BMC-Warmstart übernimmt `bmcd` die vier Enable-Signale
aus dem GPIO-Latch, bevor es die Ausgänge anfordert. Linux 6.18 kann die
Regler zu diesem Zeitpunkt noch als `disabled` melden. Ist die ATX-Versorgung
aus, greift wie beim Kaltstart die gespeicherte Belegung.

Der Port basiert auf [bmcd #58](https://github.com/excavador-turing/bmcd/pull/58),
[bmcd #61](https://github.com/excavador-turing/bmcd/pull/61) und
[Firmware #104](https://github.com/excavador-turing/BMC-Firmware/pull/104).
Der neue Kernel stellt die Werte schreibgeschützt bereit. Bei älteren Kerneln
ohne diese Schnittstelle liest der Dienst den SRAM über `/dev/mem`.
Bei ungültiger Bootkennung oder unlesbarem Zustand bricht `bmcd` vor dem
Anfordern der Enable-Leitungen ab. In diesem Fall über SSH oder die serielle
Konsole die Meldung `reading node power latch` prüfen. Die WebUI bleibt dann
bis zum erfolgreichen Dienststart unerreichbar.

**Erster Test im Wartungsfenster** mit gesichertem Rückweg und unkritischen
Test-Nodes. Eine Rückkehr zur alten Firmware kann die Nodes erneut abschalten.

1. Einen Slot ausgeschaltet lassen. Auf jedem laufenden Linux-Node vor dem
   Upgrade `cat /proc/sys/kernel/random/boot_id /proc/uptime` ausführen.
2. Nach dem BMC-Teststart auf dem BMC `cat /sys/bus/platform/devices/gpio-latch/shadow_valid`
   (erwartet `1`) und `cat /sys/bus/platform/devices/gpio-latch/shadow` prüfen.
   Bei vier laufenden Nodes sind die unteren neun Bits normalerweise `0x01f`.
3. Der ausgeschaltete Slot muss aus bleiben. Für jeden laufenden Node müssen
   Boot-ID und fortlaufende Uptime den Betrieb bestätigen. Ein kurzzeitiger
   Netzwerkverlust beim Neustart des Switches allein belegt keinen Stromausfall.
   Für den Nachweis einer unterbrechungsfreien Spannung die Versorgung am
   jeweiligen Slot messen.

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

Das Skript baut WebUI, bmcd, die Device Trees mit Temperatursensor und den Linux-Kernel mit Switch-QoS und [UART-Korrektur](docs/uart/README.md#ursache-und-kernelkorrektur) neu.
Für die UART-Korrektur diesen vollständigen Build verwenden. `--thermal` und
`--users-only` behalten den bisherigen Kernel. Nach dem Teststart auch den
[Empfang bei zunächst ausgeschaltetem Node prüfen](docs/uart/README.md#nach-einem-firmwarewechsel-prüfen).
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

Der reguläre Build erwartet die Boot-Konfiguration des neuen U-Boot.
Für U-Boot 2024.01 das oben beschriebene separate Test-OTA verwenden.
