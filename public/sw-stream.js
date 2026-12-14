// Dedicated virtual HTTP Range streaming adapter for encrypted P2P/WS media playback
// Scoped to /pockethost-stream/ so it never exposes unencrypted media externally.

const STREAM_PREFIX = '/pockethost-stream/';
const MAX_RANGE_CHUNK = 1024 * 1024; // 1 MiB per HTTP 206 slice

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function parseRangeHeader(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) {
    return null;
  }
  const spec = rangeHeader.replace('bytes=', '').split(',')[0].trim();
  const [startStr, endStr] = spec.split('-');
  let start = startStr ? Number(startStr) : 0;
  let end = endStr ? Number(endStr) : Math.min(totalSize - 1, start + MAX_RANGE_CHUNK - 1);

  if (!startStr && endStr) {
    // Suffix byte range e.g. bytes=-500
    const suffix = Number(endStr);
    if (Number.isFinite(suffix) && suffix > 0) {
      start = Math.max(0, totalSize - suffix);
      end = totalSize - 1;
    }
  }

  if (Number.isNaN(start) || start < 0) start = 0;
  if (Number.isNaN(end) || end >= totalSize) end = totalSize - 1;
  if (end - start + 1 > MAX_RANGE_CHUNK) {
    end = start + MAX_RANGE_CHUNK - 1;
  }
  if (end < start) end = start;
  return { start, end };
}

function askClient(client, payload, timeoutMs) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), timeoutMs);
    channel.port1.onmessage = (msgEv) => {
      clearTimeout(timer);
      resolve(msgEv.data);
    };
    client.postMessage(payload, [channel.port2]);
  });
}

async function resolveOwnerClientAndMeta(eventClientId, streamToken, fileId) {
  const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (clientList.length === 0) return null;

  const ordered = eventClientId
    ? [...clientList.filter((c) => c.id === eventClientId), ...clientList.filter((c) => c.id !== eventClientId)]
    : clientList;

  for (const client of ordered) {
    const meta = await askClient(client, { type: 'pockethost-stream-meta', streamToken, fileId }, 3500);
    if (meta && meta.ok) {
      return { client, meta };
    }
  }
  return null;
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith(STREAM_PREFIX)) {
    return;
  }

  const tail = url.pathname.slice(STREAM_PREFIX.length);
  if (tail === '__ping__') {
    event.respondWith(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      })
    );
    return;
  }

  const parts = tail.split('/');
  if (parts.length < 2) {
    event.respondWith(new Response('Invalid stream path', { status: 400 }));
    return;
  }

  const streamToken = decodeURIComponent(parts[0]);
  const fileId = decodeURIComponent(parts[1]);
  const rangeHeader = event.request.headers.get('Range');

  event.respondWith(
    (async () => {
      const owner = await resolveOwnerClientAndMeta(event.clientId, streamToken, fileId);
      if (!owner) {
        return new Response('Unauthorized or unavailable stream', { status: 403 });
      }

      const { client: targetClient, meta } = owner;
      const totalSize = Number(meta.size || 0);
      const mimeType = String(meta.mimeType || 'application/octet-stream');

      if (totalSize <= 0) {
        return new Response(new Uint8Array(0), {
          status: 200,
          headers: { 'Content-Type': mimeType, 'Content-Length': '0' },
        });
      }

      const parsedRange = parseRangeHeader(rangeHeader, totalSize);

      if (parsedRange) {
        const { start, end } = parsedRange;
        const chunkResult = await askClient(
          targetClient,
          { type: 'pockethost-stream-range', streamToken, fileId, start, end },
          25000
        );

        if (!chunkResult || !chunkResult.ok || !chunkResult.buffer) {
          return new Response('Stream range interrupted', { status: 502 });
        }

        const body = new Uint8Array(chunkResult.buffer);
        const actualEnd = start + body.byteLength - 1;

        return new Response(body, {
          status: 206,
          headers: {
            'Content-Type': mimeType,
            'Content-Length': String(body.byteLength),
            'Content-Range': `bytes ${start}-${actualEnd}/${totalSize}`,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store',
          },
        });
      }

      // Full progressive stream when browser omits Range header
      let offset = 0;
      let cancelled = false;
      const stream = new ReadableStream({
        async pull(controller) {
          if (cancelled || offset >= totalSize) {
            controller.close();
            return;
          }
          const end = Math.min(totalSize - 1, offset + 512 * 1024 - 1);
          const chunkResult = await askClient(
            targetClient,
            { type: 'pockethost-stream-range', streamToken, fileId, start: offset, end },
            25000
          );
          if (!chunkResult || !chunkResult.ok || !chunkResult.buffer) {
            controller.error(new Error('Stream range interrupted'));
            return;
          }
          const bytes = new Uint8Array(chunkResult.buffer);
          if (bytes.byteLength === 0) {
            controller.close();
            return;
          }
          offset += bytes.byteLength;
          controller.enqueue(bytes);
          if (offset >= totalSize) controller.close();
        },
        cancel() {
          cancelled = true;
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(totalSize),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
      });
    })()
  );
});
