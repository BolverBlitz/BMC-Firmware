# OTA-Firmware bauen

## Für unser Testboard mit U-Boot 2024.01

In PowerShell im Projektordner starten. Für den ersten Build ist Internetzugang nötig.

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

**Für das Testboard mit U-Boot 2024.01 den ersten Weg verwenden.**
Der reguläre Build erwartet eine andere Boot-Konfiguration und enthält keine experimentelle Switch-QoS-Erweiterung.
