// Proves the live relay can open a TCP stream and carry a real TLS request. A
// 426 from /wisp/ only says the route exists: the deployed Worker once answered
// 426 while every connect() failed, which no route check can see.
// Speaks the Worker's Wisp v1 binary frames: [type u8][streamId u32 LE][payload]
// with OPEN = [streamType 0x01][port u16 LE][host]. Node 22 has a global
// WebSocket and tls, so this needs no packages.
import tls from "node:tls";
import { Duplex } from "node:stream";

const target = process.argv[2] || "wss://seuss-arcade-relay.damonrosshutchins.workers.dev/wisp/";
const host = process.argv[3] || "example.com";
const port = Number(process.argv[4] || 443);

const OPEN = 1, DATA = 2, CONTINUE = 3, CLOSE = 4;
const REASONS = {
  0x01: "unspecified", 0x02: "voluntary", 0x03: "network",
  0x41: "invalid", 0x42: "unreachable", 0x43: "timeout",
  0x44: "refused", 0x48: "blocked", 0x49: "throttled"
};

if (typeof WebSocket === "undefined") {
  console.error("check-relay: this Node has no global WebSocket; use Node 22 or newer.");
  process.exit(1);
}

function frame(type, id, payload = Buffer.alloc(0)) {
  const out = Buffer.alloc(5 + payload.length);
  out[0] = type;
  out.writeUInt32LE(id, 1);
  payload.copy(out, 5);
  return out;
}

// The Wisp websocket carries framed bytes, not a byte stream; this Duplex turns
// it into the socket tls.connect expects.
class WispStream extends Duplex {
  constructor(socket, id) {
    super();
    this.socket = socket;
    this.id = id;
  }
  _read() {}
  _write(chunk, encoding, callback) {
    try {
      this.socket.send(frame(DATA, this.id, Buffer.from(chunk)));
      callback();
    } catch (error) {
      callback(error);
    }
  }
  _final(callback) {
    try {
      this.socket.send(frame(CLOSE, this.id, Buffer.from([0x02])));
    } catch {
      // The websocket is already gone.
    }
    callback();
  }
  receive(chunk) {
    if (!this.destroyed) this.push(chunk);
  }
  setTimeout() { return this; }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  ref() { return this; }
  unref() { return this; }
  address() { return {}; }
}

const socket = new WebSocket(target);
// Binary Wisp frames arrive as Blobs otherwise, which Buffer.from rejects.
socket.binaryType = "arraybuffer";
let settled = false;
let stream = null;
let secure = null;
const finish = (ok, message) => {
  if (settled) return;
  settled = true;
  clearTimeout(timer);
  console.log(message);
  try {
    secure?.destroy();
    stream?.destroy();
    socket.close();
  } catch {
    // Already closed.
  }
  process.exit(ok ? 0 : 1);
};
const timer = setTimeout(() => finish(false, `wisp tunnel to ${host}:${port} timed out`), 20000);

socket.addEventListener("open", () => {
  const open = Buffer.alloc(3 + host.length);
  open[0] = 0x01;
  open.writeUInt16LE(port, 1);
  open.write(host, 3);
  socket.send(frame(OPEN, 1, open));
});

socket.addEventListener("message", event => {
  const bytes = Buffer.from(event.data);
  if (bytes.length < 5) return;
  const type = bytes[0];
  const id = bytes.readUInt32LE(1);
  const payload = bytes.subarray(5);
  if (id !== 1) return; // stream 0 only announces the flow-control window
  if (type === CONTINUE) {
    if (stream) return;
    stream = new WispStream(socket, 1);
    secure = tls.connect({ socket: stream, servername: host }, () => {
      secure.write(`GET / HTTP/1.0\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    });
    secure.on("data", chunk => {
      if (/^HTTP\/1\.[01] \d{3}/.test(chunk.toString("latin1"))) {
        finish(true, `wisp tunnel to ${host}:${port} carried an HTTPS response`);
      }
    });
    secure.on("error", error => finish(false, `wisp TLS to ${host} failed: ${error.message}`));
  } else if (type === DATA) {
    stream?.receive(payload);
  } else if (type === CLOSE) {
    finish(false, `wisp tunnel to ${host}:${port} closed: ${REASONS[payload[0]] || payload[0] || "unknown"}`);
  }
});

socket.addEventListener("error", () => finish(false, `wisp tunnel to ${target} could not connect`));
socket.addEventListener("close", () => finish(false, "wisp tunnel closed before a response"));
