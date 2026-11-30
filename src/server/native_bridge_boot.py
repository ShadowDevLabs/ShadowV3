# Starts RubiksHead's quic_bridge.py (vendor/rubikshead/, unmodified) the way Shadow runs it.
#
# - Imports the heavy modules first, then waits for its settings on stdin: native-bridge.mjs keeps
#   one of these started ahead of time, so a join doesn't wait for Python to start.
# - uvloop when it's installed (pip install uvloop): a faster event loop for every packet.
# - stdin read on the event loop itself instead of a worker thread per read.
# - Its log off unless SHADOW_NATIVE_DEBUG=1 (it formats a line for many packets).
import asyncio
import json
import os
import struct
import sys

try:
    import uvloop  # optional

    uvloop.install()
except Exception:
    pass

import aioquic.quic.connection  # noqa: F401  (warm: the slow imports)
import aioquic.h3.connection  # noqa: F401

def _read_exact(n):
    # Straight from the descriptor: a buffered read could take game frames meant for the loop below.
    out = bytearray()
    while len(out) < n:
        chunk = os.read(0, n - len(out))
        if not chunk:
            sys.exit(0)  # never used: Shadow stopped or didn't need it
        out += chunk
    return bytes(out)


(size,) = struct.unpack("<I", _read_exact(4))
os.environ.update({k: str(v) for k, v in json.loads(_read_exact(size)).items()})

sys.path.insert(0, os.environ["SHADOW_BRIDGE_DIR"])
import quic_bridge as qb  # noqa: E402  (reads JOIN_SCRIPT etc. from the environment on import)

if os.environ.get("SHADOW_NATIVE_DEBUG") != "1":
    qb.LOG = lambda *parts: None

_thread_reader = qb.Bridge._reader_loop


async def _reader_loop(self):
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=1 << 24)
    try:
        await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    except Exception:
        return await _thread_reader(self)  # platforms without pipe support in the loop
    buf = qb.READBUF
    while True:
        data = await reader.read(1 << 16)
        if not data:
            self.done.set()
            return
        buf.extend(data)
        while len(buf) >= 4:
            n = struct.unpack_from("<I", buf, 0)[0]
            if len(buf) < 4 + n:
                break
            frame = bytes(buf[4 : 4 + n])
            del buf[: 4 + n]
            self._frame(frame)
        self.proto.flush()


qb.Bridge._reader_loop = _reader_loop
asyncio.run(qb.Bridge().run())
