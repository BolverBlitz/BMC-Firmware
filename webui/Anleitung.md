# Turing Pi 2 · Switch und serielle Konsole

Für die Community-Firmware v2.3.0 auf dem BMC **192.168.0.30**. Die Starter sind auf den lokalen Rechner und den bei der Sicherung erfassten SSH-Schlüssel zugeschnitten. Das Archiv bleibt neben den Startdateien. Es ist kein OTA-Image.

## Vor dem Wechsel

**Verwende nur die Starter aus diesem Ordner zusammen mit dem zugehörigen Archiv.** Der erste RAM-Test hat beim Neustart von `bmcd` die vier Enable-Leitungen auf „aus“ gesetzt, obwohl die Slotversorgung aktiv blieb. Die RK1 verloren daraufhin den Link. Auch der ursprüngliche Dienst der Community-Firmware enthält diesen Startcode. Starte ihn deshalb bei laufenden Nodes nicht neu.

Wähle für den RAM-Test **entweder 1b mit laufenden Nodes oder 1 mit ausgeschalteten Slots**. Beide ersetzen `bmcd` vorübergehend. Während des Wechsels keine Slots schalten, keine Firmware installieren und USB- und VLAN-Einstellungen unverändert lassen. Der Rückweg über Starter 3 bleibt auf ausgeschaltete Slots beschränkt, weil er den alten Dienst startet.

Ein offener OTA-Test (`tp2trial`) ist unabhängig vom WebUI-Test. Ein Neustart des BMC kann den OTA-Rückweg auslösen. Für den Wechsel der WebUI ist kein BMC-Neustart nötig.

## Anmeldung und Kennwort

Der SSH-Benutzer der Community-Firmware heißt **turing**. Der direkte SSH-Zugang für root ist deaktiviert. Die Starter verwenden für die Administration `sudo` mit dem Passwort von **turing**. Die Eingabe erscheint nicht auf dem Bildschirm. Kein Starter speichert das Passwort.

Das Werkskennwort kannst du mit [4-Passwort-aendern.cmd](4-Passwort-aendern.cmd) ersetzen. Gib für SSH und sudo jeweils das aktuelle Passwort von turing ein. Anschließend fragt `passwd` zweimal nach dem neuen Passwort. Das ändert das BMC-Konto turing für SSH und WebUI. Das separate root-Konto und die Benutzer auf den Nodes bleiben unverändert. Alternativ per SSH mit `ssh turing@192.168.0.30` anmelden und `sudo passwd turing` ausführen. Lass die Sitzung offen, bis du das neue Passwort in einer zweiten Sitzung geprüft hast.

## 1b. Experimenteller Live-Test mit laufenden Nodes

**Ein Ausfall aller vier Nodes und Datenverlust sind möglich.** Die GPIO-Korrektur ist im Simulator geprüft. Der elektrische Übergang beim Freigeben und erneuten Anfordern der Leitungen ist auf dem Board noch ungetestet. Schließe Schreibvorgänge ab und halte eine SSH-Sitzung zum BMC offen. Der Test betrifft alle aktiven Slots gemeinsam.

1. Starte [1b-WebUI-Livetest.cmd](1b-WebUI-Livetest.cmd) direkt. Mit **N** brichst du vor der Übertragung ab. **J** startet den Test. Gib das Passwort von `turing` für SCP, SSH und sudo ein.
2. Der Starter prüft alle vier Versorgungen, Links und Linkwechselzähler. Mindestens ein Slot muss aktiv sein. Jeder aktive Slot braucht Link, jeder inaktive Slot muss ohne Link sein. Bei widersprüchlichen Werten endet der Test vor dem Dienstwechsel.
3. Nach dem Wechsel prüft der Starter die WebUI und vergleicht die Werte sofort und nach weiteren 30 Sekunden. Ein Linkverlust mit anschließender Wiederverbindung zählt ebenfalls als Fehler. Bei „Test aktiv“ [WebUI](https://192.168.0.30/) mit Strg+F5 neu laden. Prüfe zusätzlich deine SSH-Sitzungen auf den Nodes und deren Laufzeit mit `uptime`. Die Linkprüfung sagt nichts über deine Anwendungen aus.
4. Bei einem Fehler startet **kein automatischer Rückwechsel**. Die WebUI kann ausfallen. Per SSH am BMC mit `sudo cat /run/tp2-web/start.log` das Protokoll lesen, sofern der Dienstwechsel begonnen hat. Keinen weiteren Dienststart und keinen BMC-Neustart auslösen. Starter 2 erst nach einem erfolgreichen Test verwenden.

## 1. RAM-Test im Wartungsfenster

Für Starter 1 und 3 alle vier Betriebssysteme sauber herunterfahren, das Ende des Shutdowns prüfen und erst dann die vier Slots im BMC ausschalten. Fehlender Link allein beweist keinen abgeschlossenen Shutdown. Diese Starter brechen bei aktiver oder unklarer Slotversorgung ab und schalten die Slots nicht selbst aus.

1. Warte, bis keine Firmware- oder Node-Installation und keine USB-Umschaltung mehr läuft. Plane den kurzen Ausfall der BMC-Weboberfläche ein. Halte den SSH-Zugang zum BMC bereit.
2. Starte [1-WebUI-testen.cmd](1-WebUI-testen.cmd). Bei Passwortanmeldung gibt es **drei Abfragen** für die Dateiübertragung per SCP, die SSH-Sitzung und sudo. Verwende jedes Mal das aktuelle Passwort von **turing**. Der Starter prüft den hinterlegten Hostschlüssel, das Archiv und die installierte Basis. Bei einem abweichenden Schlüssel abbrechen und die Identität des Geräts klären.
3. Sobald die Meldung „Test aktiv“ erscheint, öffne [das BMC](https://192.168.0.30/), lade mit Strg+F5 neu und melde dich erneut an. Der BMC-Dienst wurde ausgetauscht, seine bisherigen Sitzungsschlüssel sind damit ungültig.
4. Öffne [Konsole](https://192.168.0.30/console) für Node 2 im Lesemodus. Wenn der Test aktiv ist, starte zuerst nur Node 2 und prüfe Bootausgaben, [Switch-Link](https://192.168.0.30/switch) und SSH auf `192.168.0.32`. Lasse VLANs dabei unverändert. Starte erst nach diesem Test die übrigen Nodes einzeln. Prüfe die reservierten Adressen `.33`, `.34` und `.31`. Bei Problemen den BMC-Dienst nicht mit aktiven Slots neu starten.

Der Test bindet die Dateien unter `/run/tp2-web` vor die reguläre WebUI und den BMC-Dienst ein. Der korrigierte Dienst liest alle vier Slotversorgungen, bevor er die Enable-Leitungen mit den zugehörigen Anfangswerten anfordert. Bei fehlenden oder unklaren Werten bricht er diesen Start ab. Die Power-Anzeige prüft Versorgung und Enable. Ob Armbian läuft, zeigen erst Konsole und Netzwerk. Wenn alle Versorgungen aus sind, kann die Firmware wie bisher beim Start gespeicherte Einschaltzustände wiederherstellen. Scheitert die HTTPS-Prüfung, versucht der Starter bei ausgeschalteten Slots, die Originalversion zurückzuholen.

## 2. Die serielle Konsole

Wähle Node 1 bis 4 und **Verbinden**. Die Verbindung beginnt schreibgeschützt. „Eingabe erlauben“ gibt Tastatur, Enter, Tab und Strg+C frei. „Nur lesen“ sperrt die Eingabe wieder.

Ein grüner Punkt kennzeichnet verbundene Nodes. Solange du auf der Konsolenseite bleibst, laufen verbundene Terminals im Hintergrund weiter. Beim Wechsel bleiben Verlauf und Eingabemodus je Node erhalten. Nur das sichtbare Terminal erhält Tastatureingaben. „Trennen“ schließt die ausgewählte Verbindung, „Anzeige leeren“ löscht nur die lokale Terminalansicht. Beim Verlassen oder Neuladen der Seite schließen alle Verbindungen. Das beendet keine Shell auf dem Node.

**„Noch keine Ausgabe“** bedeutet, dass die Verbindung steht und der Node bisher keinen sichtbaren Text geliefert hat. Eine bereits ausgegebene Anmeldeaufforderung kann im UART-Puffer fehlen. Wähle „Eingabe erlauben“ und dann „Enter senden“, um eine neue Zeile anzufordern. Das schickt auch bereits getippten Text ab. Beim Verbinden und beim Freigeben der Eingabe sendet die WebUI selbst keinen Tastendruck. Sobald Text eintrifft, verschwindet der Hinweis. Der Node kann auch an einer Shell, einer Passwortabfrage oder in einem laufenden Programm stehen.

Armbian muss eine Login-Konsole auf der verbundenen UART betreiben. Der BMC-Login meldet dich nicht automatisch am Node an. Melde dich vor dem Trennen am Node mit `exit` ab. Auch andere berechtigte BMC-Nutzer können die gemeinsame serielle Sitzung sehen oder bedienen. Verwende eigene Kennwörter für die BMC-Konten und beschränke den Netzwerkzugriff auf vertrauenswürdige Geräte.

Wenn nach „Eingabe erlauben“ und Enter nichts kommt, kannst du per SSH auf dem RK1 prüfen, welche serielle Konsole aktiv ist.

```sh
cat /proc/cmdline
cat /sys/class/tty/console/active
systemctl list-units 'serial-getty@*' --all
```

Der BMC nutzt standardmäßig 115200 Baud, 8N1. Der Baudwert des jeweiligen Nodes hat Vorrang. Unleserliche Zeichen können auf abweichende Einstellungen von Bootloader und Kernel hinweisen. Über UART gibt es keine HDMI-Bildausgabe oder Maus.

## 3. Switch und VLANs

Auf der Standard-Bridge br0 lassen sich Node 1–4 und GE0/GE1 verwalten. Fremde Profile und unbekannte Bonds bleiben geschützt. Die Tabelle zeigt den gespeicherten oder gerade getesteten Plan und fragt die physischen Linkdaten regelmäßig ab. Sie ist kein vollständiger Auszug aus der Hardware-VLAN-Tabelle.

- Unter **VLANs / GE → GE-Uplink-Modus** lassen sich Einzelports, Active-Backup und 802.3ad (LACP) auch ohne VLAN-Filterung testen. Active-Backup bevorzugt GE0 und schaltet bei Linkverlust auf GE1. Beide Anschlüsse benötigen dasselbe Netz. Für LACP müssen beide Kabel an einer passend konfigurierten LACP-Gruppe der Gegenstelle liegen. Die beiden GE-Ports benötigen identische VLAN-Profile.
- Vor der Rückkehr zu Einzelports das zweite Kabel trennen, falls sonst eine Schleife entsteht. Auch die automatische Rückkehr beim Test einplanen. Den Zugriff auf den BMC und die Nodes vor der Bestätigung prüfen. Das Speichern eines Moduswechsels aktualisiert auch das DHCP-Startprofil unter `/etc/network/interfaces.d`. Eigene Startprofile werden nicht überschrieben.
- Der BMC liest die Portzähler alle 500 ms und hält 60 Sekunden Verlauf im RAM. Die WebUI fragt jede Sekunde ab. Weil der Treiber Zähler in Abständen von etwa drei Sekunden aktualisiert, verwendet die Anzeige ein gleitendes Drei-Sekunden-Mittel. Nach Dienststart, Linkwechsel oder Zählerrücksetzung füllt sich der betroffene Verlauf neu. Beim Öffnen der Seite steht der vorhandene Verlauf sofort zur Verfügung.
- Die Datenflusskarte zeigt unter 64 kbit/s pro Port (Download plus Upload) eine graue Leitung. Die Summen und Messwerte berücksichtigen auch kleineren Verkehr.
- Im Modus Access läuft ein Port ungetaggt im eingetragenen VLAN. Im Modus Trunk kommen die durch Komma getrennten getaggten VLANs hinzu. Die native VLAN-ID darf nicht zusätzlich in der Tag-Liste stehen.
- Beide Uplinks behalten das native VLAN 1 für den bisherigen Managementzugang. Vor dem Verschieben eines Nodes müssen Uplink, MikroTik, Adressen und DHCP des Ziel-VLANs vorbereitet sein. Ein Node in einem neuen VLAN kann seine bisherige Erreichbarkeit verlieren.
- „Änderungen testen“ programmiert die Bridge. Der Zugriff auf Nodes und BMC kann dabei kurz ausfallen. Die Zeit bis zur Bestätigung beträgt 120 Sekunden nach erfolgreicher Anwendung. Prüfe sowohl den BMC-Zugang als auch die betroffenen Nodes. Bei Problemen „Zurücksetzen“ wählen oder den Timer ablaufen lassen. Der Rückweg wird auf dem BMC auch bei geschlossenem Browser ausgeführt. Eine Hardware- oder Treiberstörung kann diesen Versuch verhindern.
- **„Einstellungen behalten“ im Switch-Tab speichert den Netzwerkplan dauerhaft**, auch beim Test der WebUI aus dem RAM. Die Datei /etc/tp2/network.conf gehört zur Firmware. Zum Zurückkehren ins flache Netz Einzelports wählen und die VLAN-Filterung ausschalten, testen und bestätigen. Das verwirft die Port-VLANs. Im Zweifel zuerst über SSH mit `tp2-net-config show` und `bridge vlan show` prüfen.

## 4. WebUI behalten oder entfernen

- [2-WebUI-behalten.cmd](2-WebUI-behalten.cmd) prüft, ob der aktive Test genau zu diesem Paket gehört. Ältere Tests werden abgewiesen. Erst nach erfolgreichem Test auf allen Nodes ausführen. Der Starter kopiert die Dateien nach `/opt/tp2-web` und installiert `/etc/init.d/S93tp2web` im beschreibbaren Overlay. Der Dienst wird dabei nicht nochmals neu gestartet. Beim Start mit anderer Firmware-Basis bleibt die Erweiterung inaktiv. Vor einem späteren OTA die Erweiterung entfernen.
- [3-Original-WebUI.cmd](3-Original-WebUI.cmd) entfernt im Wartungsfenster bei ausgeschalteten Slots die Einbindungen und die Erweiterung und startet den ursprünglichen BMC-Dienst. Danach die Seite mit Strg+F5 laden. Bestätigte VLANs bleiben erhalten. Einen laufenden Switch-Test zuerst beenden.
- Beide Schritte betreffen nur die WebUI-Erweiterung. Ein eventuell noch offener OTA-Test mit `tp2trial` wird dadurch weder bestätigt noch verlängert. Vermeide einen BMC-Neustart als Rückweg, solange der Status des früheren OTA nicht feststeht.

Wenn das BMC-Webinterface ausfällt, lässt sich per `ssh turing@192.168.0.30` mit `ip -br link` der tatsächliche Linkstatus prüfen. Verwende für die Wiederherstellung den aktuellen dritten Starter. Ältere Kopien von `control.sh` auf dem BMC enthalten keine Schutzprüfung.

## Prüfumfang

Der Fehler der ersten Version ließ sich mit einem simulierten GPIO-Chip reproduzieren. Die Korrektur wurde für alle 16 Kombinationen von Slotzuständen und bei fehlerhafter Rückmeldung geprüft. Das ARM-Programm wurde unter QEMU mit den Bibliotheken aus dem OTA-Image für die Versionsabfrage gestartet. Weitere Tests nutzten virtuelle serielle Ports, eine isolierte Linux-Bridge, einen Browser mit Beispieldaten und eine isolierte Installation mit simuliertem Webdienst. Auf 192.168.0.30 wurde die RAM-Version mit vier laufenden Nodes und nur GE0 mit Link getestet. Active-Backup wurde mit GE0 als aktivem Port kurz eingeschaltet und anschließend auf Einzelports zurückgesetzt. Die vier Node-Linkzähler blieben gleich. Der Wechsel unterbrach die Erreichbarkeit kurzzeitig. Der tatsächliche Ausfall von GE0 mit Umschaltung auf GE1 sowie LACP mit zwei Partnerports wurden nur im isolierten Linux-Netz getestet. Der Neustart mit gespeichertem Bond-Profil und die Weiterleitung im Switch-Chip sind noch nicht am Board verifiziert.
