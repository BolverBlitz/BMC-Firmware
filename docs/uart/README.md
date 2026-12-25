# Web-Konsole verbunden, aber keine Ausgabe

Auf dem Turing Pi 2 v2.5.2 mit Linux 6.18.50 blieben alle vier RK1-Konsolen stumm. Linux meldete 115200 Baud und 8N1, aber an allen UARTs war das DLAB-Bit gesetzt (`LCR = 0x80`). Dadurch griff der Treiber beim Senden und Empfangen auf den Baudratenteiler zu.

Nach erneuter Konfiguration funktionierte der interne Loopback an Port 1, und alle vier RK1 antworteten ohne Neustart. Warum DLAB gesetzt blieb, ist offen. Der [T113 kann Änderungen am LCR während einer Übertragung ignorieren](https://dl.linux-sunxi.org/T113-S3/T113-S3_User_manual_v1.1_20210830.pdf#page=929).

## Automatische Initialisierung

Beim Start öffnet [bmcd](../../bmcd/bmcd/src/serial_service/serial_handler.rs) alle vier Node-UARTs mit der jeweils gespeicherten Baudrate. Direkt nach dem Öffnen wechselt der Dienst das Eingabeprüfbit `INPCK` kurz und stellt die ursprünglichen Einstellungen wieder her. So programmiert Linux die Leitung erneut, auch wenn die gemeldeten Einstellungen schon stimmen. Der Dienst sendet dabei keine Zeichen an die Nodes. `ttyS0` bleibt unberührt.

Der Ablauf wiederholt sich beim Öffnen nach einem Baudratenwechsel. Eine neue WebSocket-Verbindung nutzt den bereits geöffneten Port. Bleibt die Initialisierung erfolglos, meldet `bmcd` den betroffenen Slot und Gerätepfad im Log.

## Nach einem Firmwarewechsel prüfen

1. Pro belegtem Slot an einer leeren Eingabezeile Enter senden und die Antwort prüfen. „Verbunden“ bestätigt nur den WebSocket.
2. Bleibt die Konsole leer, auf dem BMC `sudo cat /proc/tty/driver/serial` vor und nach Enter vergleichen. Steigt `tx` und bleibt `rx` bei null, den UART prüfen. `stty` allein erkennt den Fehler nicht.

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
