# Turing Pi 2 · QoS und Live-Messung

**Experimentelles OTA für das hier geprüfte Board mit U-Boot 2024.01 und der lokalen PR-258-Testbasis.** Der neue Kernel ist noch nicht auf diesem Board gestartet. Keine allgemeine Firmwarefreigabe. Die Bedienung benötigt keinen speziellen Router.

## Vor einem Hardwaretest

Die Änderungen am Kernel erfordern einen BMC-Neustart. Vor dem Einspielen den aktuellen OTA- und Overlay-Zustand prüfen. Ein früherer Teststart mit `tp2trial` und `rootfs_new` kann noch offen sein. Ein weiterer Upload kann über die Aufräumroutine des Updaters eine vorherige Firmware entfernen. Die WebUI-Erweiterung unter `/opt/tp2-web` und ihr Startskript dürfen die im Image eingebauten Dateien nicht überdecken. Erst den bisherigen Testzustand klären, eine Sicherung und einen zugänglichen Rettungsweg vorbereiten und die Nodes im Wartungsfenster sauber herunterfahren. Bei ungeklärtem Zustand kein OTA starten. Die 120 Sekunden Rücknahme betreffen ausschließlich die Portregeln.

## Bedienung

Unter **Switch → QoS & Limits** entsprechen die Werte der Sicht des angeschlossenen Geräts. An Node 2 bedeutet „Senden“ Daten von Node 2 in den Switch. „Empfangen“ begrenzt Daten vom Switch zu Node 2. An GE0 bezieht sich „Senden“ auf die externe Gegenstelle, also den Verkehr *in* den Turing Pi. Ein Portlimit umfasst alle VLANs und alle Verbindungen der Richtung. Limits geben keine Ethernet-Linkgeschwindigkeit vor.

- Leer oder 0 stellt für die jeweilige Rate den beim Treiberstart vorgefundenen Wert wieder her. Sonst gelten 0,008 bis 1.000 Mbit/s in Schritten von 0,008.
- Priorität 0 bis 7 klassifiziert den an diesem Port **ankommenden** Verkehr. Bei Konkurrenz um denselben Ausgang wird die höhere Klasse zuerst bedient. Dauerlast in Klasse 7 kann niedrigere Klassen verdrängen. Sind alle Prioritäten 0, stellt der Treiber die ursprüngliche Zuordnung wieder her. Das ist eine Portpriorität ohne Unterscheidung nach Anwendung oder IP.
- **Änderungen testen** prüft die Register per Rücklesen. **Zurücksetzen** verwirft den Test. Ohne Bestätigung versucht der Kernel nach 120 Sekunden die vorherigen Werte wiederherzustellen. Ein SMI-Ausfall kann die Rücknahme verzögern. **Einstellungen behalten** bestätigt den Test und speichert das Profil in `/etc/tp2/qos.conf`. Scheitert das Umbenennen der Datei nach erfolgreicher Bestätigung, ist die Einstellung nur laufzeitaktiv und die API meldet einen Fehler.
- Ohne bestätigtes Profil nimmt der Treiber beim Start keine QoS-Änderungen vor. Ältere Kernel zeigen die fehlende Unterstützung an.

## Messung und Abnahme

`bmcd` fragt die zwölf Oktettzähler über einen gemeinsamen Aufruf im Zielabstand von 500 ms ab. Die Live-Rate nutzt die tatsächliche Zeitdifferenz pro Port. Die Rohwerte enthalten die Ethernet-Prüfsumme. Die Linux-Summen rechnen diese heraus. Die normalen Paket-, Fehler- und Dropzähler behalten die bisherige Aktualisierung von ungefähr drei Sekunden. Die Kurve zeigt weiterhin eine Minute mit einem Punkt pro Sekunde. Alle offenen Browser teilen sich den Sampler. Bei fehlender Schnittstelle greift die bisherige Durchschnittsberechnung.

1. Alle sechs Ports und vier Node-Links vor und nach dem Test prüfen. Erste Kontrolle per BMC-SSH mit `sudo cat /sys/bus/platform/devices/switch@smi/tp2_qos` und `sudo cat /sys/bus/platform/devices/switch@smi/tp2_octets`. Das zweite Ergebnis enthält je Port Name, monotone Nanosekunden und beide Oktettzähler. Die API meldet im schnellen Modus `sample_ms=500`. Den realen Takt und die SMI-Last unter Verkehr messen.
2. Zuerst GE0 und GE1 unverändert lassen. Zwischen zwei RK1 in beiden Richtungen einen Basiswert messen. Dann an Node 2 beispielsweise 100 Mbit/s Senden und 250 Mbit/s Empfangen testen. Mehrere parallele Verbindungen müssen sich das jeweilige Limit teilen. Protokoll-Overhead reduziert den Nutzdurchsatz. Ein zweites Node-Paar dient als Kontrolle.
3. Den ersten Test ohne Bestätigung ablaufen lassen und beide Richtungen erneut messen. Anschließend die Priorisierung separat mit zwei Sendern und einem ausgelasteten gemeinsamen Ausgang prüfen. Auch den Fall ohne Konkurrenz testen.
4. Erst nach plausiblen Messungen dauerhaft bestätigen. Keine Portlimits oder Prioritäten wurden für den Benutzer voreingestellt.
