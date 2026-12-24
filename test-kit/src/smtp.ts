import { createServer, Socket } from "node:net";

export const TEST_EMERGENCY_EMAIL = "kebba@number.web.za";

export interface CapturedEmail {
  from: string;
  to: string[];
  raw: string;
  receivedAt: string;
}

/**
 * Minimal local SMTP capture server. Messages stay in memory only.
 */
export function startSmtpCapture(port: number, host = "127.0.0.1") {
  const messages: CapturedEmail[] = [];
  const server = createServer((socket) => handleClient(socket, messages));
  server.listen(port, host);
  return { server, messages };
}

function handleClient(socket: Socket, messages: CapturedEmail[]): void {
  let buffer = "";
  let from = "";
  const to: string[] = [];
  let dataMode = false;
  let data = "";

  socket.write("220 number-aml mock smtp\r\n");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    if (dataMode) {
      const end = buffer.indexOf("\r\n.\r\n");
      if (end < 0) return;
      data += buffer.slice(0, end);
      buffer = buffer.slice(end + 5);
      dataMode = false;
      messages.push({
        from,
        to: [...to],
        raw: data.replace(/^\.\./gm, "."),
        receivedAt: new Date().toISOString(),
      });
      data = "";
      socket.write("250 captured\r\n");
      return;
    }
    let index = buffer.indexOf("\r\n");
    while (index >= 0 && !dataMode) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const upper = line.toUpperCase();
      if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
        socket.write("250-mock\r\n250 AUTH LOGIN\r\n");
      } else if (upper.startsWith("MAIL FROM:")) {
        from = line.slice(line.indexOf(":") + 1).trim();
        socket.write("250 ok\r\n");
      } else if (upper.startsWith("RCPT TO:")) {
        to.push(line.slice(line.indexOf(":") + 1).replace(/[<>]/g, "").trim());
        socket.write("250 ok\r\n");
      } else if (upper === "DATA") {
        dataMode = true;
        data = "";
        socket.write("354 end with .\r\n");
        if (buffer.includes("\r\n.\r\n")) {
          const end = buffer.indexOf("\r\n.\r\n");
          data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          dataMode = false;
          messages.push({ from, to: [...to], raw: data, receivedAt: new Date().toISOString() });
          socket.write("250 captured\r\n");
        }
      } else if (upper === "QUIT") {
        socket.write("221 bye\r\n");
        socket.end();
      } else if (upper === "RSET") {
        from = "";
        to.length = 0;
        socket.write("250 ok\r\n");
      } else {
        socket.write("250 ok\r\n");
      }
      index = buffer.indexOf("\r\n");
    }
  });
}
