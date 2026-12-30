import { createServer, type Server } from "node:net";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import { resetMailTransportForTests, sendMail } from "../transport";

// Rigtig nodemailer mod en lokal mailserver, der ikke tilbyder TLS.
const payload = {
  from: "TimeTrack <noreply@firma.dk>",
  to: "kunde@firma.dk",
  subject: "Hej",
  html: "<p>Hej</p>",
};

let server: Server;
let commands: string[];
let env: NodeJS.ProcessEnv;
let warn: MockInstance<typeof console.warn>;

beforeEach(async () => {
  resetMailTransportForTests();
  vi.spyOn(console, "error").mockImplementation(() => {});
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  commands = [];
  server = createServer((socket) => {
    let data = false;
    let rest = "";
    socket.on("error", () => {});
    socket.write("220 mail.firma.dk\r\n");
    socket.on("data", (chunk) => {
      rest += chunk.toString("latin1");
      const lines = rest.split("\r\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (data) {
          if (line === ".") {
            data = false;
            socket.write("250 OK\r\n");
          }
          continue;
        }
        const verb = line.split(" ")[0].toUpperCase();
        commands.push(verb);
        if (verb === "EHLO") {
          socket.write("250-mail.firma.dk\r\n250 AUTH PLAIN LOGIN\r\n");
        } else if (verb === "STARTTLS") {
          socket.write("502 Command not implemented\r\n");
        } else if (verb === "AUTH") {
          socket.write("235 OK\r\n");
        } else if (verb === "DATA") {
          data = true;
          socket.write("354 Go ahead\r\n");
        } else if (verb === "QUIT") {
          socket.end("221 Bye\r\n");
        } else {
          socket.write("250 OK\r\n");
        }
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  env = {
    NODE_ENV: "test",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(typeof address === "object" ? address?.port : ""),
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((done) => server.close(done));
});

describe("Resend", () => {
  it("er uændret, også når der står et SMTP-login i indstillingerne", async () => {
    const answer = { data: { id: "r1" }, error: null, headers: null };
    const deliver = vi.fn().mockResolvedValue(answer);

    const result = await sendMail({ ...payload, text: "Hej" }, deliver, {
      ...env,
      RESEND_API_KEY: "re_test",
      SMTP_USER: "bruger",
      SMTP_PASSWORD: "kode",
    });

    expect(result).toBe(answer);
    expect(deliver.mock.calls).toEqual([[{ ...payload, text: "Hej" }]]);
    expect(commands).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("SMTP uden TLS", () => {
  const login = { SMTP_USER: "bruger", SMTP_PASSWORD: "kode" };

  it.each([
    ["som standard", undefined],
    ["med en tom indstilling", ""],
    ["med andet end true", "1"],
  ])(
    "med login, %s: stopper, før login og indhold sendes",
    async (_n, allow) => {
      const result = await sendMail(payload, undefined, {
        ...env,
        ...login,
        SMTP_ALLOW_INSECURE_LOGIN: allow,
      });

      expect(result.data).toBeNull();
      expect(result.error?.message).toContain("TLS");
      expect(result.error?.message).toContain("ikke sendt");
      expect(commands).toEqual(["EHLO", "STARTTLS"]);
    },
  );

  it("med kun en adgangskode: stopper også", async () => {
    const result = await sendMail(payload, undefined, {
      ...env,
      SMTP_PASSWORD: "kode",
    });
    expect(result.error?.message).toContain("TLS");
    expect(commands).toEqual(["EHLO", "STARTTLS"]);
  });

  it("med SMTP_SECURE=false og login: stopper også", async () => {
    const result = await sendMail(payload, undefined, {
      ...env,
      ...login,
      SMTP_SECURE: "false",
    });
    expect(result.error?.message).toContain("TLS");
    expect(commands).toEqual(["EHLO", "STARTTLS"]);
  });

  it("med tomme felter er der intet login", async () => {
    const result = await sendMail(payload, undefined, {
      ...env,
      SMTP_USER: "  ",
      SMTP_PASSWORD: "",
    });
    expect(result.error).toBeNull();
    expect(commands).not.toContain("STARTTLS");
    expect(commands).not.toContain("AUTH");
  });

  it("uden login: sender som før og advarer én gang", async () => {
    const first = await sendMail(payload, undefined, env);
    await sendMail(payload, undefined, env);

    expect(first.error).toBeNull();
    expect(commands.filter((c) => c === "DATA")).toHaveLength(2);
    expect(commands).not.toContain("AUTH");
    expect(warn.mock.calls).toEqual([[expect.stringContaining("TLS")]]);
  });

  it("med login: sender kun, når det er valgt med vilje, og advarer", async () => {
    const result = await sendMail(payload, undefined, {
      ...env,
      ...login,
      SMTP_ALLOW_INSECURE_LOGIN: "true",
    });

    expect(result.error).toBeNull();
    expect(commands).toContain("AUTH");
    expect(commands).toContain("DATA");
    expect(warn.mock.calls).toEqual([
      [expect.stringContaining("SMTP_ALLOW_INSECURE_LOGIN")],
    ]);
  });
});
