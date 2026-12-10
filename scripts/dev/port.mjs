// Свободный TCP-порт на 127.0.0.1, начиная с start.
import net from 'node:net';

function tryPort(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host }, () => srv.close(() => resolve(true)));
  });
}

export async function findFreePort(start = 8080, { host = '127.0.0.1', tries = 100 } = {}) {
  for (let p = Number(start); p < Number(start) + tries; p += 1) {
    if (await tryPort(p, host)) return p;
  }
  throw new Error(`нет свободного порта в диапазоне ${start}–${Number(start) + tries - 1}`);
}
