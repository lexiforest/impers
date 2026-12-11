import { CurlCode } from "../src/ffi/constants.js";
import {
  CurlError,
  DNSError,
  ProxyError,
  mapCurlError,
} from "../src/utils/errors.js";

describe("mapCurlError", () => {
  it("keeps the raw curl code on mapped error types", () => {
    const dns = mapCurlError(CurlCode.CURLE_COULDNT_RESOLVE_HOST, "dns");
    expect(dns).toBeInstanceOf(DNSError);
    expect(dns.curlCode).toBe(CurlCode.CURLE_COULDNT_RESOLVE_HOST);

    const proxy = mapCurlError(CurlCode.CURLE_PROXY, "proxy");
    expect(proxy).toBeInstanceOf(ProxyError);
    expect(proxy.curlCode).toBe(CurlCode.CURLE_PROXY);

    const unmapped = mapCurlError(CurlCode.CURLE_HTTP2, "h2");
    expect(unmapped).toBeInstanceOf(CurlError);
    expect(unmapped.curlCode).toBe(CurlCode.CURLE_HTTP2);
  });
});
