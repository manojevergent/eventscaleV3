import { createConnection, Socket } from "net";
import { connect as tlsConnect, TLSSocket } from "tls";

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
}

export interface EmailAttachment {
  filename: string;
  contentType: string;
  data: Buffer;
}

export interface EmailMessage {
  to: string;
  subject: string;
  body: string;
  attachments?: EmailAttachment[];
}

function readSmtpConfig(): SmtpConfig {
  return {
    host: process.env.SMTP_HOST || "",
    port: Number(process.env.SMTP_PORT || 587),
    user: process.env.SMTP_USER || "",
    pass: process.env.SMTP_PASS || "",
    from: process.env.SMTP_FROM || "",
  };
}

export async function readSmtpConfigFromStore(): Promise<SmtpConfig> {
  try {
    const { readAppConfig } = await import("@/lib/app-config");
    const map = await readAppConfig();
    const env = readSmtpConfig();
    return {
      host: map.smtp_host || env.host,
      port: Number(map.smtp_port || env.port || 587),
      user: map.smtp_user || env.user,
      pass: map.smtp_pass || env.pass,
      from: map.smtp_from || env.from,
    };
  } catch {
    return readSmtpConfig();
  }
}

function encodeHeader(s: string): string {
  return s.replace(/(\r|\n)/g, " ").replace(/[^\x20-\x7E]/g, "?");
}

/**
 * Send an email over real SMTP using Node's built-in net/tls (no deps).
 * Supports STARTTLS and optional implicit TLS (port 465).
 * Returns { sent: true } on success, or { sent: false, reason } when the
 * transport is not configured or the server rejected the message.
 */
export async function sendEmail(msg: EmailMessage, config?: SmtpConfig): Promise<{ sent: boolean; reason?: string }> {
  const cfg = config || (await readSmtpConfigFromStore());
  if (!cfg.host) {
    return { sent: false, reason: "SMTP not configured" };
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(msg.to)) {
    return { sent: false, reason: "invalid recipient: " + msg.to };
  }

  const impl = new SmtpClient(cfg);
  try {
    await impl.connect();
    await impl.ehlo();
    if (impl.isSecure || impl.caps.has("STARTTLS")) {
      await impl.startTls();
      await impl.ehlo();
    }
    if (cfg.user) await impl.auth(cfg.user, cfg.pass);
    const ok = await impl.sendMessage(cfg.from, msg.to, msg.subject, msg.body, msg.attachments || []);
    await impl.quit();
    if (!ok) return { sent: false, reason: "SMTP rejected the message" };
    return { sent: true };
  } catch (err) {
    try {
      impl.destroy();
    } catch {
      /* ignore */
    }
    return { sent: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

class SmtpClient {
  isSecure = false;
  caps = new Set<string>();
  private sock: Socket | TLSSocket | null = null;
  private buffer = "";
  private pending: Array<{ resolve: (code: number) => void; reject: (err: Error) => void }> = [];
  private partial: string[] = [];

  constructor(private cfg: SmtpConfig) {}

  connect(): Promise<void> {
    const tlsMode = this.cfg.port === 465;
    return new Promise((resolve, reject) => {
      const establish = (s: Socket | TLSSocket) => {
        this.sock = s;
        s.setEncoding("latin1");
        s.on("data", (d) => this.onData(String(d)));
        s.on("close", () => {
          this.failAll(new Error("connection closed"));
        });
        this.nextReply().then(() => resolve(), reject);
      };
      const wire = (s: Socket | TLSSocket) => {
        s.setEncoding("latin1");
        s.on("data", (d) => this.onData(String(d)));
        s.on("error", (e) => {
          this.failAll(e);
          reject(e);
        });
        s.on("close", () => {
          this.failAll(new Error("connection closed"));
        });
      };
      if (tlsMode) {
        this.isSecure = true;
        const sock = tlsConnect({ host: this.cfg.host, port: this.cfg.port }, () => establish(sock));
        wire(sock);
      } else {
        const sock = createConnection({ host: this.cfg.host, port: this.cfg.port }, () => establish(sock));
        wire(sock);
      }
    });
  }

  private failAll(err: Error) {
    const all = this.pending.splice(0);
    this.partial = [];
    all.forEach((p) => p.reject(err));
  }

  private nextReply(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
    });
  }

  private onData(chunk: string) {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf("\r\n")) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      const code = parseInt(line.slice(0, 3), 10);
      const isLast = line.length < 4 || line[3] !== "-";
      this.partial.push(line.slice(4));
      if (isLast) {
        const p = this.pending.shift();
        this.partial = [];
        if (p) p.resolve(code);
      }
    }
  }

  private write(line: string): Promise<number> {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      if (this.sock) this.sock.write(line + "\r\n");
    });
  }

  ehlo(): Promise<void> {
    this.caps.clear();
    return this.write("EHLO eventscale.local").then((code) => {
      if (code >= 500) throw new Error("EHLO rejected (" + code + ")");
    });
  }

  startTls(): Promise<void> {
    if (this.isSecure || !this.sock) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.write("STARTTLS").then((code) => {
        if (code >= 500) {
          resolve();
          return;
        }
        const raw = this.sock as Socket;
        raw.removeAllListeners("data");
        const tls = tlsConnect({ socket: raw, servername: this.cfg.host }, () => {
          this.isSecure = true;
          this.sock = tls;
          tls.setEncoding("latin1");
          tls.on("data", (d) => this.onData(String(d)));
          resolve();
        });
        tls.on("error", reject);
      });
    });
  }

  auth(user: string, pass: string): Promise<void> {
    return this.write("AUTH LOGIN").then((code) => {
      if (code >= 400) return Promise.resolve();
      return this.write(Buffer.from(user).toString("base64")).then((c2) => {
        if (c2 >= 400) throw new Error("SMTP auth failed");
        return this.write(Buffer.from(pass).toString("base64")).then((c3) => {
          if (c3 >= 400) throw new Error("SMTP auth rejected");
        });
      });
    });
  }

  async sendMessage(from: string, to: string, subject: string, body: string, attachments: EmailAttachment[] = []): Promise<boolean> {
    const mailFrom = await this.write("MAIL FROM:<" + encodeHeader(from) + ">");
    if (mailFrom >= 500) return false;
    const rcpt = await this.write("RCPT TO:<" + encodeHeader(to) + ">");
    if (rcpt >= 500) return false;
    const data = await this.write("DATA");
    if (data >= 500) return false;

    const headers = [
      "From: " + encodeHeader(from),
      "To: " + encodeHeader(to),
      "Subject: " + encodeHeader(subject),
      "MIME-Version: 1.0",
    ];
    let payload: string;
    if (attachments.length) {
      const boundary = "eventscale_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
      const parts: string[] = [
        `--${boundary}`,
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        body.replace(/\r?\n/g, "\r\n"),
      ];
      for (const att of attachments) {
        const b64 = att.data.toString("base64").replace(/(.{76})/g, "$1\r\n");
        parts.push(
          `--${boundary}`,
          `Content-Type: ${att.contentType}; name="${encodeHeader(att.filename)}"`,
          "Content-Transfer-Encoding: base64",
          `Content-Disposition: attachment; filename="${encodeHeader(att.filename)}"`,
          "",
          b64
        );
      }
      parts.push(`--${boundary}--`);
      payload =
        [
          ...headers,
          `Content-Type: multipart/mixed; boundary="${boundary}"`,
          "",
          ...parts,
        ].join("\r\n") + "\r\n.";
    } else {
      payload =
        [
          ...headers,
          "Content-Type: text/plain; charset=utf-8",
          "",
          body,
        ].join("\r\n") + "\r\n.";
    }
    const done = await this.write(payload);
    return done < 500;
  }

  quit(): Promise<void> {
    return this.write("QUIT").then(() => undefined).catch(() => undefined);
  }

  destroy() {
    try {
      this.sock?.end();
    } catch {
      /* ignore */
    }
  }
}
