# Phase 1 – read-only queries (confirmed 2026-12-05)

Transport: **WebHID in Chrome, directly to the dongle** (PID 0x00AB, Mouse collection `0x01:0x02`, feature
report ID 0, 90 bytes). No bridge needed. Synapse's main app was quit. Razer's DriverKit driver was still loaded and did not interfere.

Packet: `[status][txn 0x1f][0 0][proto 0][size][class][id][args ×80][crc = XOR bytes 2..87][0]`.
Each reply came back as `status 02` (success) on the first poll, about 20 ms after the send.

| Query | class/id | size | args | Reply args | Result |
|---|---|---|---|---|---|
| Firmware | 00/81 | 02 | – | `02 01` | v2.1 |
| Battery | 07/80 | 02 | – | `00 ff` | 255/255 = 100 % |
| Charging | 07/84 | 02 | – | `00 00` | not charging |
| DPI | 04/85 | 07 | `01` (VARSTORE) | `01 0f a0 0f a0` | 4000 × 4000 |
| Polling | 00/85 | 01 | – | `01` | 1000 Hz |
