# @edgerelay/core

Core protocol definitions (`ERWP/1.0` + `ERWP-GROUP/0.1`), wire framing, WebCrypto Double Ratchet encryption, and 60-digit safety fingerprints for [EdgeRelay](https://github.com/preamruthish/EdgeRelay).

## Install

```bash
npm install @edgerelay/core
```

## Usage

```js
import { DoubleRatchet, generateKeyPair, serializePacket, parsePacket } from "@edgerelay/core";

const packet = parsePacket(
  serializePacket({ t: "HELLO", v: "1.0", client_id: "alice", device_id: "web-1" })
);
```

## Documentation

See the main repository: https://github.com/preamruthish/EdgeRelay

## License

MIT
