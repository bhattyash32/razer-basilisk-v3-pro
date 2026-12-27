# Mouse Control (web UI)

A WebHID control panel for the Razer Basilisk V3 Pro. It is tested on the HyperSpeed dongle, PID `0x00AB`; the USB cable,
PID `0x00AA`, is tested through the Mouse Control app only. It talks to the
mouse's 90-byte control report directly from Chrome; no bridge is needed.

```bash
cd web
npm install
npm run dev      # http://127.0.0.1:5173. Open it in Chrome or Edge (WebHID required)
npm test         # golden tests: packets must match the bytes confirmed on the device
npm run build    # typecheck + production build in dist/
```

Quit Synapse before use.

## Layout
- `src/protocol.ts` builds packets and parses replies. **It contains only commands confirmed on the device**
  (see `../probe/PHASE1.md` and `../probe/PHASE2.md`). Values are range-checked before a packet is built.
- `src/device.ts` is the WebHID transport. It serializes transactions, polls while the device reports busy, and checks the reply's class/id.
- `src/main.ts` is the UI. Every write is followed by a read-back. A card shows ✓ only when the read-back matches.

New commands are tried first on `../probe/webhid.html`, with approved exact bytes. Only after that are they added to `protocol.ts`, with
a golden test.

## Demo mode

Open http://127.0.0.1:5173/?demo to try the UI without a mouse. It talks to a simulator (`src/sim.ts`)
that answers like the real Basilisk V3 Pro, and nothing is sent to hardware.
