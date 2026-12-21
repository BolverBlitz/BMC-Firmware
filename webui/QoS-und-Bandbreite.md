# QoS und Bandbreitenlimits auf dem Turing Pi 2

Die neue [Testfirmware](kernel/TEST.md) erweitert den Switch-Treiber, die API und die Seite **Switch → QoS & Limits**. Die folgenden Befunde beziehen sich auf die bisherige Firmware v2.3.0. Die neuen Hardwarefunktionen sind noch am Board zu prüfen.

## Welche Richtung ist gemeint?

| Gewünschte Wirkung | Stelle im Switch | Beleg |
| --- | --- | --- |
| Node 2 darf insgesamt höchstens 100 Mbit/s senden | Eingang von `node2` (Port 1) | Eingangsgrenze je Port im Datenblatt |
| Node 2 darf insgesamt höchstens 250 Mbit/s empfangen | Ausgang von `node2` | Ratensteuerung je Warteschlange dokumentiert. Ein gemeinsames Portlimit ist im Realtek-Referenzcode vorgesehen und am Board noch zu verifizieren. |
| Bei vollem GE0 soll interaktiver Verkehr vor Backups zum Zug kommen | Daten am Eingang klassifizieren und die Warteschlangen am Ausgang von GE0 gewichten | Prioritätsklassen und Auswahlverfahren im Datenblatt |
| Aus dem LAN dürfen insgesamt höchstens 500 Mbit/s über GE0 zum Cluster gelangen | Eingang von `ge0` (Port 5) | Gilt für den gesamten Eingang einschließlich BMC-Verkehr. Kein getrenntes Budget pro Node. |

Die Zahlen sind Beispiele. Für ein Limit bleibt der Ethernet-Link bei 1 Gbit/s. Ein Portlimit umfasst alle VLANs und Dienste, die den Port in dieser Richtung nutzen. Ein auf 100 Mbit/s begrenzter Node teilt diese 100 Mbit/s also auch zwischen lokalem Backup und Internet-Upload.

## Was der Chip kann

Das [RTL8370MB-Datenblatt, Entwurf, Abschnitt 8.13](https://atta.szlcsc.com/upload/public/pdf/source/20240305/8970135653ABDEBC5F3E14B98028028C.pdf#page=43) beschreibt acht Warteschlangen je Port. Die Auswahl der Priorität kann vom Eingangsport, dem VLAN-Prioritätsfeld PCP, IPv4/IPv6-DSCP oder einer ACL abhängen. Bei Konkurrenz kann der Chip Klassen strikt bevorzugen oder gewichtet bedienen (WFQ). Strikte Priorität kann eine niedrige Klasse bei Dauerlast ganz verdrängen. Für Backups parallel zu Diensten ist eine Gewichtung ein sinnvoller Ausgangspunkt.

Am Eingang sind 8 kbit/s bis 1 Gbit/s in 8-kbit/s-Schritten dokumentiert. Bei Überschreitung kann der Switch Frames verwerfen oder dem Sender per PAUSE signalisieren, dass er anhalten soll. PAUSE kann auch andere Datenströme auf demselben Link ausbremsen. Für den Ausgang nennt Realtek eine mittlere Rate je Warteschlange. Die [Funktionsübersicht](https://atta.szlcsc.com/upload/public/pdf/source/20240305/8970135653ABDEBC5F3E14B98028028C.pdf#page=12) nennt außerdem 64 gemeinsam genutzte Ratenmesser.

Für ein gemeinsames Downloadlimit ist die Beweislage gut, aber noch unvollständig. Der [Firmware-Patch für den RTL8370MB-CG](https://github.com/danste22/Turing-pi-BMC-Firmware/blob/v2.3.0/tp2bmc/patches/linux/net-dsa/0002-net-dsa-rtl8365mb-add-RTL8370MB-CG-support.patch) verwendet die Kennung `0x6368` mit Version `0x0010`. Die [Realtek-Referenz](https://github.com/shiroichiheisen/Realtek-Unmanaged-Switch-Arduino-Library/blob/main/rtk_switch.c#L918-L922) ordnet diese Kennung der RTL8370B-Familie zu und bietet [separate Raten pro Eingang und Ausgang](https://github.com/shiroichiheisen/Realtek-Unmanaged-Switch-Arduino-Library/blob/main/rate.c#L138-L248). Die Referenz dient als Hinweis. Sie wurde weder ins Projekt kopiert noch auf dem Switch ausgeführt.

## Was auf dem BMC geprüft wurde

- Das Bootprotokoll identifiziert den RTL8370MB-CG über `rtl8365mb-smi`. Die Linux-Portnamen lauten `node1` bis `node4` für p0 bis p3, `ge0` für p5 und `ge1` für p6. Die vier Nodes und GE0 melden je 1 Gbit/s, GE1 hat keinen Link. Der BMC-Anschluss `eth0` läuft mit 100 Mbit/s Vollduplex.
- Der laufende Kernel hat `CONFIG_NET_SCHED` und `CONFIG_DCB` deaktiviert. `tc -s qdisc show dev node2` liefert `Operation not supported`. Alle sechs Ports zeigen `tx_maxrate=0`. Für Änderungen verlangt [Linux 6.18.50](https://github.com/gregkh/linux/blob/v6.18.50/net/core/net-sysfs.c#L1397-L1426) die Funktion `ndo_set_tx_maxrate`, die im [DSA-Porttreiber](https://github.com/gregkh/linux/blob/v6.18.50/net/dsa/user.c) fehlt.
- Die [sechs DSA-Patches der Firmware](https://github.com/danste22/Turing-pi-BMC-Firmware/tree/v2.3.0/tp2bmc/patches/linux/net-dsa) enthalten keine Anbindung für `port_policer_add` oder `port_setup_tc`. Die generischen DSA-Funktionen im Kernel reichen dafür allein nicht. Die [Prioritätszuordnung per DCB](https://lists.openwall.net/linux-kernel/2026/11/16/3332) und der [Vorschlag für ETS](https://patchew.org/linux/20261130-rtl8365mb-ets-strict-v2-0-9639f6f40499@pengutronix.de/) beschreiben Tests am RTL8365MB-VC. Beide sind mögliche Vorlagen für Priorisierung. Sie belegen kein fertiges Portlimit auf dem RTL8370MB-CG.
- Bei [Hardware-Weiterleitung über die Linux-Bridge](https://docs.kernel.org/networking/switchdev.html) kann Verkehr zwischen zwei Nodes direkt im Switch bleiben. Eine reine Software-Warteschlange auf `br0` sieht diesen Verkehr nicht zuverlässig. Alles zum BMC umzuleiten würde den 100-Mbit/s-Anschluss zum Engpass machen.

## Praktischer Weg

1. Für gerouteten Verkehr können [MikroTik Simple Queues](https://manual.mikrotik.com/docs/firewall-and-quality-of-service/queues/simple-queue/) je reservierter Adresse von `192.168.0.31/32` bis `192.168.0.34/32` Upload und Download separat begrenzen. Die betroffenen Verbindungen müssen von FastTrack ausgenommen sein. Verkehr im gleichen VLAN zwischen zwei Nodes durchläuft diesen Router normalerweise nicht.
2. Für sofortige lokale Sendelimits kommt [Linux Traffic Control auf dem sendenden RK1](https://man7.org/linux/man-pages/man8/tc-tbf.8.html) an `end1` infrage. Vorher die verfügbaren Scheduler und die bestehende Konfiguration unter Armbian prüfen. Ein Empfangslimit erst im Node spart auf der bereits durchlaufenen Leitung keine Bandbreite.
3. Für die WebUI zuerst ein Eingangsportlimit im Realtek-Treiber anbinden. Den vorhandenen gesperrten Registerzugriff mit dem [I²C/SMI-Arbiter](https://github.com/danste22/Turing-pi-BMC-Firmware/blob/v2.3.0/tp2bmc/patches/linux/tp2/tpi-smi-mux/README) nutzen. Bei einer Umsetzung über Linux Traffic Control zusätzlich die Kerneloptionen für Scheduler, Ingress, Klassifizierung und Policing aktivieren. PCP/DSCP-Klassifizierung und die Ausgangsplanung separat prüfen.
4. Erster Hardwaretest nach Freigabe an einem einzelnen Node mit automatischer Rücknahme. Vorher und nachher in beiden Richtungen zwischen zwei RK1 messen und die Switch-Zähler vergleichen. Bei 100 Mbit/s am Eingang von Node 2 muss dessen Senderichtung begrenzt bleiben, auch bei mehreren parallelen Verbindungen. Die Gegenrichtung und ein unabhängiges Node-Paar dienen als Kontrolle. GE0, BMC-Zugang, VLANs und Bonding bleiben dabei unverändert. Erst nach dieser Prüfung das Downloadlimit und anschließend die Priorisierung unter konkurrierender Last untersuchen.

Es wurden keine QoS-Register geschrieben, keine Limits gesetzt und keine Lasttests auf den Nodes gestartet.
