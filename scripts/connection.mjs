// Affect only the disposable Chrome page. Closing an established WebSocket
// matters here: toggling HTTP emulation alone can leave the daemon connected.
export async function connection(page, url) {
  const sockets = new Set();
  let offline = false;
  await page.routeWebSocket(
    (socket) =>
      socket.port === new URL(url).port && ["127.0.0.1", "localhost"].includes(socket.hostname),
    (ws) => {
      if (offline) {
        void ws.close({ code: 1001 });
        return;
      }
      const server = ws.connectToServer();
      sockets.add({ ws, server });
    },
  );
  return async (connected) => {
    offline = !connected;
    if (!offline) return;
    for (const { ws, server } of sockets) {
      await ws.close({ code: 1001 });
      await server.close({ code: 1001 });
    }
    sockets.clear();
  };
}
