import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { once } from "node:events";
import { rootCertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import { Curl } from "../src/core/easy.js";
import { CurlMulti } from "../src/core/multi.js";
import { CurlOpt } from "../src/ffi/constants.js";
import { Session } from "../src/http/session.js";
import { CertificateVerifyError } from "../src/utils/errors.js";

// Public test-only credentials, shared by the local server and mTLS client.
const certPath = fileURLToPath(new URL("./fixtures/tls/localhost-cert.pem", import.meta.url));
const cert = readFileSync(certPath);
const key = readFileSync(new URL("./fixtures/tls/localhost-key.pem", import.meta.url));

describe("certificate blob options", () => {
  let server: Server;
  let mtlsServer: Server;
  let url: string;
  let mtlsUrl: string;
  let curl: Curl;
  let multi: CurlMulti;

  beforeAll(async () => {
    server = createServer({ cert, key }, (_request, response) => response.end("verified"));
    mtlsServer = createServer(
      { cert, key, ca: cert, requestCert: true, rejectUnauthorized: true },
      (_request, response) => response.end("authenticated")
    );
    for (const listener of [server, mtlsServer]) {
      listener.listen(0, "127.0.0.1");
      await once(listener, "listening");
    }
    const address = server.address();
    const mtlsAddress = mtlsServer.address();
    if (!address || typeof address === "string" || !mtlsAddress || typeof mtlsAddress === "string") {
      throw new Error("Missing TLS server port");
    }
    url = `https://127.0.0.1:${address.port}`;
    mtlsUrl = `https://127.0.0.1:${mtlsAddress.port}`;
  });

  afterAll(async () => {
    await Promise.all([server, mtlsServer].map((listener) =>
      new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()))
    ));
  });

  beforeEach(() => {
    curl = new Curl();
    multi = new CurlMulti();
    curl.setOpt(CurlOpt.URL, url);
    curl.setOpt(CurlOpt.PROXY, "");
    curl.setOpt(CurlOpt.TIMEOUT, 5);
    curl.setOpt(CurlOpt.SSL_VERIFYPEER, 1);
    curl.setOpt(CurlOpt.SSL_VERIFYHOST, 2);
  });

  afterEach(async () => {
    await multi.close();
    curl.cleanup();
  });

  async function body(): Promise<string> {
    const chunks: Buffer[] = [];
    curl.setWriteFunction((chunk) => { chunks.push(Buffer.from(chunk)); });
    await multi.perform(curl);
    expect(curl.getResponseCode()).toBe(200);
    return Buffer.concat(chunks).toString();
  }

  it.each(["Buffer", "string", "Uint8Array"])("verifies a server using a %s CA blob", async (type) => {
    // Include junk outside the view to verify that byteOffset/byteLength are honored.
    const padded = Buffer.concat([Buffer.from("junk"), cert, Buffer.from("junk")]);
    const view = new Uint8Array(padded.buffer, padded.byteOffset + 4, cert.length);
    const value = type === "string" ? cert.toString() : type === "Buffer" ? cert : view;
    curl.setOpt(CurlOpt.CAINFO_BLOB, value);
    expect(await body()).toBe("verified");
  });

  it("copies the blob before the caller modifies its buffer", async () => {
    const input = Buffer.from(cert);
    curl.setOpt(CurlOpt.CAINFO_BLOB, input);
    input.fill(0);
    expect(await body()).toBe("verified");
  });

  it("rejects a server whose certificate is not trusted by the blob", async () => {
    curl.setOpt(CurlOpt.CAINFO_BLOB, rootCertificates[0]);
    await expect(body()).rejects.toBeInstanceOf(CertificateVerifyError);
  });

  it("clears a CA blob with null and falls back to the configured CA file", async () => {
    curl.setOpt(CurlOpt.CAINFO, certPath);
    curl.setOpt(CurlOpt.CAINFO_BLOB, rootCertificates[0]);
    curl.setOpt(CurlOpt.CAINFO_BLOB, null);
    expect(await body()).toBe("verified");
  });

  it("leaves a blob unchanged when given undefined", async () => {
    curl.setOpt(CurlOpt.CAINFO_BLOB, cert);
    curl.setOpt(CurlOpt.CAINFO_BLOB, undefined);
    expect(await body()).toBe("verified");
  });

  it("authenticates with certificate and private key blobs", async () => {
    curl.setOpt(CurlOpt.URL, mtlsUrl);
    curl.setOpt(CurlOpt.CAINFO_BLOB, cert);
    curl.setOpt(CurlOpt.SSLCERT_BLOB, cert.toString());
    curl.setOpt(CurlOpt.SSLKEY_BLOB, key);
    expect(await body()).toBe("authenticated");
  });

  it("rejects mTLS requests without a client certificate", async () => {
    curl.setOpt(CurlOpt.URL, mtlsUrl);
    curl.setOpt(CurlOpt.CAINFO_BLOB, cert);
    await expect(body()).rejects.toThrow();
  });

  it("accepts blobs through Session curlOptions", async () => {
    const session = new Session({ maxConnections: 1, timeout: 5 });
    try {
      const response = await session.get(mtlsUrl, {
        proxy: "",
        curlOptions: {
          [CurlOpt.CAINFO_BLOB]: cert,
          [CurlOpt.SSLCERT_BLOB]: cert,
          [CurlOpt.SSLKEY_BLOB]: key,
        },
      });
      expect(response.status).toBe(200);
      expect(response.text).toBe("authenticated");
    } finally {
      await session.close();
    }
  });

  it.each([42, true, {}, [1, 2, 3]])("rejects invalid blob input %p before calling libcurl", (value) => {
    expect(() => curl.setOpt(CurlOpt.CAINFO_BLOB, value)).toThrow(TypeError);
  });
});
