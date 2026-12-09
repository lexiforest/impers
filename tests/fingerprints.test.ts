import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Curl } from "../src/core/easy.js";
import { CurlHttpVersion, CurlOpt } from "../src/ffi/constants.js";
import {
  Fingerprint,
  FingerprintManager,
  resolveNativeImpersonateTarget,
} from "../src/fingerprints.js";
import { applyFingerprintOptions } from "../src/utils/fingerprint.js";

function createEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    IMPERSONATE_CONFIG_DIR: mkdtempSync(join(tmpdir(), "impers-fingerprints-")),
  };
}

class FakeCurl {
  options = new Map<number, unknown>();
  stringLists = new Map<number, string[]>();

  setOpt(option: number, value: unknown): void {
    this.options.set(option, value);
  }

  setStringList(option: number, values: string[]): void {
    this.stringLists.set(option, values);
  }
}

describe("Fingerprint", () => {
  it("uses the same defaults as curl_cffi", () => {
    const fingerprint = new Fingerprint();

    expect(fingerprint.http_version).toBe("v2");
    expect(fingerprint.tls_version).toBe("1.2");
    expect(fingerprint.tls_key_shares_limit).toBe(2);
    expect(fingerprint.tls_trust_anchors).toBeNull();
    expect(fingerprint.tls_grease_sigalgs).toBeNull();
    expect(fingerprint.http3_headers).toEqual({});
    expect(fingerprint.ws_tls_cert_compression).toBeNull();
  });

  it("does not select the request HTTP version from fingerprint metadata", () => {
    const curl = new FakeCurl();
    const fingerprint = new Fingerprint({ http_version: "v2" });

    applyFingerprintOptions(curl as unknown as Curl, fingerprint, false);

    expect(curl.options.has(CurlOpt.HTTP_VERSION)).toBe(false);
  });

  it("does not override an explicitly selected request HTTP version", () => {
    const curl = new FakeCurl();
    const fingerprint = new Fingerprint({ http_version: "v2" });
    curl.setOpt(CurlOpt.HTTP_VERSION, CurlHttpVersion.CURL_HTTP_VERSION_3);

    applyFingerprintOptions(curl as unknown as Curl, fingerprint, false);

    expect(curl.options.get(CurlOpt.HTTP_VERSION))
      .toBe(CurlHttpVersion.CURL_HTTP_VERSION_3);
  });

  it("loads current HTTP/3 and WebSocket fields and returns an editable copy", () => {
    const env = createEnv();
    writeFileSync(
      FingerprintManager.getFingerprintPath(env),
      JSON.stringify({
        custom: {
          headers: { "User-Agent": "fingerprint-agent" },
          tls_trust_anchors: ["2.5.4.3", "2.5.4.10"],
          http3_headers: { "User-Agent": "h3-agent" },
          http3_header_order: "User-Agent",
          http3_tls_supported_groups: ["X25519", "P-256"],
          quic_initial_packet_number: -1,
          tls_grease_sigalgs: true,
          ws_headers: { "User-Agent": "ws-agent" },
          ws_header_order: "User-Agent",
          ws_disable_session_ticket: true,
          ws_tls_cert_compression: [],
          ignored_future_field: "ignored",
        },
      })
    );

    const fingerprint = FingerprintManager.getFingerprint("custom", env);

    expect(fingerprint).toBeInstanceOf(Fingerprint);
    expect(fingerprint.tls_trust_anchors).toEqual(["2.5.4.3", "2.5.4.10"]);
    expect(fingerprint.http3_headers).toEqual({ "User-Agent": "h3-agent" });
    expect(fingerprint.http3_tls_supported_groups).toEqual(["X25519", "P-256"]);
    expect(fingerprint.quic_initial_packet_number).toBe(-1);
    expect(fingerprint.tls_grease_sigalgs).toBe(true);
    expect(fingerprint.ws_headers).toEqual({ "User-Agent": "ws-agent" });
    expect(fingerprint.ws_disable_session_ticket).toBe(true);
    expect(fingerprint.ws_tls_cert_compression).toEqual([]);
    expect(fingerprint).not.toHaveProperty("ignored_future_field");

    fingerprint.headers["User-Agent"] = "edited-agent";
    expect(FingerprintManager.getFingerprint("custom", env).headers["User-Agent"])
      .toBe("fingerprint-agent");
  });

  it("contains the current native targets and resolves aliases", () => {
    const env = createEnv();
    const rows = FingerprintManager.listFingerprints(env);

    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "chrome150", h3_fingerprints: true }),
      expect.objectContaining({ name: "chrome154", os: "macOS", h3_fingerprints: true }),
      expect.objectContaining({ name: "firefox147", h3_fingerprints: true }),
      ...["chrome151", "chrome151_macos", "chrome152", "chrome152_macos", "safari270", "safari270_ios"]
        .map((name) => expect.objectContaining({ name, h3_fingerprints: true })),
      ...["firefox153", "firefox154", "firefox155", "firefox160"]
        .map((name) => expect.objectContaining({ name, os: "Windows", h3_fingerprints: false })),
      expect.objectContaining({ name: "tor145" }),
    ]));
    expect(resolveNativeImpersonateTarget("chrome")).toBe("chrome154");
    expect(resolveNativeImpersonateTarget("firefox")).toBe("firefox160");
    expect(resolveNativeImpersonateTarget("safari")).toBe("safari270");
    expect(resolveNativeImpersonateTarget("safari_ios")).toBe("safari270_ios");
    expect(resolveNativeImpersonateTarget("safari18_4_ios")).toBe("safari184_ios");
    expect(resolveNativeImpersonateTarget("custom")).toBeNull();
  });

  it.each([true, false])("applies the GREASE signature algorithm toggle: %s", (enabled) => {
    const curl = new FakeCurl();
    applyFingerprintOptions(curl as unknown as Curl, new Fingerprint({
      tls_grease_sigalgs: enabled,
    }));
    expect(curl.options.get(CurlOpt.TLS_GREASE_SIGALGS)).toBe(Number(enabled));
  });

  it("applies TLS, HTTP/2, HTTP/3, and WebSocket fields", () => {
    const curl = new FakeCurl();
    const fingerprint = new Fingerprint({
      tls_extension_order: "0-21-11",
      tls_supported_groups: ["X25519Kyber768", "P-256"],
      tls_cert_compression: ["zlib"],
      tls_trust_anchors: ["2.5.4.3", "2.5.4.10"],
      http2_settings: "1:65536;3:1000",
      header_order: "User-Agent,Host",
      http3_headers: { "User-Agent": "h3-agent" },
      http3_header_order: "User-Agent",
      http3_tls_supported_groups: ["X25519Kyber768", "P-256"],
      ws_headers: { "User-Agent": "ws-agent" },
      ws_header_order: "User-Agent",
      ws_disable_session_ticket: true,
      ws_tls_cert_compression: [],
    });

    applyFingerprintOptions(curl as unknown as Curl, fingerprint);

    expect(curl.options.get(CurlOpt.TLS_EXTENSION_ORDER)).toBe("0-11");
    expect(curl.options.get(CurlOpt.SSL_EC_CURVES))
      .toBe("X25519Kyber768Draft00:P-256");
    expect(curl.options.get(CurlOpt.SSL_CERT_COMPRESSION)).toBe("zlib");
    expect(curl.options.get(CurlOpt.TLS_STATUS_REQUEST)).toBe(1);
    expect(curl.options.get(CurlOpt.TLS_SIGNED_CERT_TIMESTAMPS)).toBe(1);
    expect(curl.options.get(CurlOpt.TLS_TRUST_ANCHORS)).toBe("2.5.4.3,2.5.4.10");
    expect(curl.options.get(CurlOpt.HTTP2_SETTINGS)).toBe("1:65536;3:1000");
    expect(curl.options.get(CurlOpt.HTTPHEADER_ORDER)).toBe("User-Agent,Host");
    expect(curl.options.get(CurlOpt.HTTP3_HTTPHEADER_ORDER)).toBe("User-Agent");
    expect(curl.options.get(CurlOpt.HTTP3_SSL_EC_CURVES))
      .toBe("X25519Kyber768Draft00:P-256");
    expect(curl.stringLists.get(CurlOpt.HTTP3_HTTPHEADER)).toEqual([
      "User-Agent: h3-agent",
    ]);
    expect(curl.stringLists.get(CurlOpt.WS_HTTPHEADER)).toEqual([
      "User-Agent: ws-agent",
    ]);
    expect(curl.options.get(CurlOpt.WS_SSL_DISABLE_TICKET)).toBe(1);
    expect(curl.options.get(CurlOpt.WS_SSL_CERT_COMPRESSION)).toBe("");
  });

  it("does not apply unspecified TLS trust anchors", () => {
    const curl = new FakeCurl();

    applyFingerprintOptions(curl as unknown as Curl, new Fingerprint(), false);

    expect(curl.options.has(CurlOpt.TLS_TRUST_ANCHORS)).toBe(false);
    expect(curl.options.has(CurlOpt.TLS_GREASE_SIGALGS)).toBe(false);
    expect(curl.options.has(CurlOpt.QUIC_INITIAL_PACKET_NUMBER)).toBe(false);
  });

  it.each([-1, 0, 1, 2147483647])("applies QUIC initial packet number %i", (value) => {
    const curl = new FakeCurl();
    applyFingerprintOptions(curl as unknown as Curl, new Fingerprint({
      quic_initial_packet_number: value,
    }));
    expect(curl.options.get(CurlOpt.QUIC_INITIAL_PACKET_NUMBER)).toBe(value);
  });

  it("keeps the TLS extension allowlist when permuting extensions", () => {
    const curl = new FakeCurl();
    applyFingerprintOptions(curl as unknown as Curl, new Fingerprint({
      tls_extension_order: "0-21-11",
      tls_permute_extensions: true,
    }));
    expect(curl.options.get(CurlOpt.TLS_EXTENSION_ORDER)).toBe("0-11");
    expect(curl.options.get(CurlOpt.SSL_PERMUTE_EXTENSIONS)).toBe(1);
  });

  it("does not apply protocol-specific default headers when disabled", () => {
    const curl = new FakeCurl();
    const fingerprint = new Fingerprint({
      http3_headers: { "User-Agent": "h3-agent" },
      ws_headers: { "User-Agent": "ws-agent" },
    });

    applyFingerprintOptions(curl as unknown as Curl, fingerprint, false);

    expect(curl.stringLists.has(CurlOpt.HTTP3_HTTPHEADER)).toBe(false);
    expect(curl.stringLists.has(CurlOpt.WS_HTTPHEADER)).toBe(false);
  });

  it("updates all pages from the fingerprint API", async () => {
    const env = createEnv();
    env.IMPERSONATE_API_ROOT = `${globalThis.TEST_SERVER_URL}/paginated`;

    const updated = await FingerprintManager.updateFingerprints(env);

    expect(updated).toBe(102);
    const cache = JSON.parse(
      readFileSync(FingerprintManager.getFingerprintPath(env), "utf8")
    ) as Record<string, unknown>;
    expect(cache).toHaveProperty("testing0");
    expect(cache).toHaveProperty("testing101");
  });
});
