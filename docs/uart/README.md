# Web-Konsole verbunden, aber keine Ausgabe

Auf dem Turing Pi 2 v2.5.2 mit Linux 6.18.50 blieben alle vier RK1-Konsolen stumm. Linux meldete 115200 Baud und 8N1, aber an allen UARTs war das DLAB-Bit gesetzt (`LCR = 0x80`). Dadurch griff der Treiber beim Senden und Empfangen auf den Baudratenteiler zu.

Nach erneuter Konfiguration funktionierte der interne Loopback an Port 1, und alle vier RK1 antworteten ohne Neustart.

Beim erneuten Auftreten am 26.12.2026 hielt `bmcd` alle vier Ports offen. Zwei Messungen im Abstand von einer Sekunde zeigten jeweils `LCR = 0x80` und `rx:0`. Der laufende Dienst und die FIT-Datei auf dem Board stimmten mit dem OTA-Build `20261226-122429` überein. Nach der Soforthilfe zeigten alle vier Ports `LCR = 0x13` und `IER = 0x05`. Pro Slot stieg der RX-Zähler nach Enter von 1 auf 22. Das bestätigt die Wiederherstellung am laufenden System mit dem bisherigen Kernel.

## Ursache und Kernelkorrektur

Der [T113 kann Änderungen am LCR während einer Übertragung ignorieren](https://dl.linux-sunxi.org/T113-S3/T113-S3_User_manual_v1.1_20210830.pdf#page=929). Bei ausgeschaltetem Modul kann RX auf Low liegen und der UART beim Öffnen noch beschäftigt sein. Bleibt DLAB gesetzt, trifft auch das Schreiben der Interruptmaske das falsche Register. Beim Wechsel von 9600 auf 115200 Baud kann der Treiber außerdem zu kurz auf das Ende des alten Frames warten. Linux kann dabei bereits die gewünschte Baudrate anzeigen. Der genaue Zeitpunkt des fehlgeschlagenen Schreibzugriffs lässt sich im Nachhinein nicht ablesen.

Die [beiden Treiberpatches](../../tp2bmc/patches/linux/tp2/uart/) aus Commit `7dae871d` prüfen das LCR nach dem Schreiben, wiederholen ignorierte Zugriffe begrenzt und schützen die Interruptmaske bei gesetztem DLAB. Beim Baudratenwechsel wartet der Treiber anhand der längeren der beiden Framezeiten. Buildroot und der vollständige [Testbuild](../../OTA.md#separater-test-mit-neu-gebautem-kernel) wenden die Patches auf Linux 6.18.50 an. Die Varianten `--thermal` und `--users-only` behalten den Kernel der Basis und liefern die Korrektur daher nicht nach.

## Automatische Initialisierung

Beim Start öffnet [bmcd](../../bmcd/bmcd/src/serial_service/serial_handler.rs) alle vier Node-UARTs mit der jeweils gespeicherten Baudrate. Direkt nach dem Öffnen wechselt der Dienst das Eingabeprüfbit `INPCK` kurz und stellt die ursprünglichen Einstellungen wieder her. So programmiert Linux die Leitung erneut, auch wenn die gemeldeten Einstellungen schon stimmen. Der Dienst sendet dabei keine Zeichen an die Nodes. `ttyS0` bleibt unberührt.

Der Ablauf wiederholt sich beim Öffnen nach einem Baudratenwechsel. Eine neue WebSocket-Verbindung und ein Node-Neustart nutzen den bereits geöffneten Port. Fehler der Systemaufrufe protokolliert `bmcd` mit Slot und Gerätepfad. Ein vom UART ignorierter Schreibzugriff kann dabei unbemerkt bleiben.

## Nach einem Firmwarewechsel prüfen

1. Pro belegtem Slot an einer leeren Eingabezeile Enter senden und die Antwort prüfen. „Verbunden“ bestätigt nur den WebSocket.
2. Bleibt die Konsole leer, auf dem BMC `sudo cat /proc/tty/driver/serial` vor und nach Enter vergleichen. Steigt `tx` und bleibt `rx` bei null, den UART prüfen. `stty` allein erkennt den Fehler nicht.
3. Im Wartungsfenster auch den kritischen Startfall prüfen. Einen belegten Testslot beim Start von `bmcd` ausgeschaltet lassen, danach einschalten und Bootausgabe sowie steigendes `rx` prüfen. Den Node erneut starten und den Empfang ohne Baudratenwechsel oder Neustart des Dienstes kontrollieren.

Der vollständige OTA-Build führt [den Registertest](../../webui/tests/uart.sh) mit Funktionen aus dem gepatchten Treiber aus. Er simuliert verworfene LCR-Schreibzugriffe, dauerhaft gesetztes DLAB und einen laufenden 9600-Baud-Frame. Die Prüfung am Board bleibt erforderlich.

## Soforthilfe für ältere Images

Bei diesem Fehlerbild auf dem BMC nur den betroffenen Port wählen. `ttyS1` bis `ttyS4` entsprechen hier den Slots 1 bis 4. `ttyS0` gehört dem BMC. Während der Umstellung können einzelne Zeichen verloren gehen.

```sh
(
    port=/dev/ttyS1
    saved=$(sudo stty -F "$port" -g) || exit 1
    trap 'sudo stty -F "$port" "$saved"' EXIT
    sudo stty -F "$port" inpck && sudo stty -F "$port" -inpck
)
```

Danach erneut die Antwort und den RX-Zähler prüfen. Keine direkten Registerschreibzugriffe und keinen zweiten seriellen Leser parallel zu `bmcd` verwenden.
